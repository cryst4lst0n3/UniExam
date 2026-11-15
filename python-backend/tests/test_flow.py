from datetime import timedelta
from uuid import uuid4
from uniexam.common import now_utc
from uniexam.db import one, run
from uniexam.config import settings
from uniexam.worker import process_one


def expect(response, status=200):
    assert response.status_code == status, response.text
    return response.json() if response.content else None


def create_exam(api, candidates=None, scheduled=False):
    public, _, db, _, tokens = api
    teacher = tokens["teacher"]
    q = expect(public.post("/teacher/questions", headers=teacher, json={
        "subject": "Toán", "difficulty": "easy", "type": "multiple_choice", "content": "1 + 1 = ?",
        "options": [{"id": "A", "text": "2"}, {"id": "B", "text": "3"}], "correctOptionIds": ["A"], "points": 1}), 201)
    blank = expect(public.post("/teacher/questions", headers=teacher, json={
        "subject": "Địa lý", "difficulty": "easy", "type": "fill_blank", "content": "Thủ đô Việt Nam là ___",
        "options": [], "correctOptionIds": ["Hà Nội"], "points": 2}), 201)
    paper = expect(public.post("/teacher/papers", headers=teacher, json={
        "title": "Đề kiểm thử", "subject": "Tổng hợp", "description": "", "questionIds": [q["id"], blank["id"]]}), 201)
    now = now_utc()
    exam = expect(public.post("/teacher/exams", headers=teacher, json={
        "title": "Kỳ thi Python", "subject": "Tổng hợp", "paperId": paper["paper"]["id"],
        "publishAt": (now + timedelta(minutes=5)).isoformat() if scheduled else None,
        "startTime": (now + timedelta(minutes=10)).isoformat(), "endTime": (now + timedelta(minutes=80)).isoformat(),
        "durationMinutes": 60, "questionCount": 2}), 201)
    exam_id = exam["id"]
    expect(public.put(f"/teacher/exams/{exam_id}/audience", headers=teacher, json={"usernames": candidates or ["sv001", "sv002"]}))
    assert expect(public.post(f"/teacher/exams/{exam_id}/validate", headers=teacher))["valid"]
    expect(public.post(f"/teacher/exams/{exam_id}/publish", headers=teacher))
    if not scheduled:
        run(db, "UPDATE exams SET start_time=now()-interval '1 minute', status='open' WHERE id=CAST(:id AS uuid)", id=exam_id)
        db.commit()
    return exam_id, paper, q, blank


def finish(api, exam_id, name, answer=True):
    _, exam, _, _, tokens = api
    session = expect(exam.post("/exam-sessions", headers=tokens[name], json={"examId": exam_id}), 201)["session"]["id"]
    payload = expect(exam.get(f"/exam-sessions/{session}", headers=tokens[name]))
    for forbidden in ["correctOptionIds", "acceptedAnswers", "correct_option_ids", "accepted_answers"]:
        assert forbidden not in str(payload["questions"])
    for question in payload["questions"]:
        selected = (["  HÀ   NỘI "] if question["type"] == "fill_blank" else ["A"]) if answer else []
        expect(exam.put(f"/exam-sessions/{session}/answers/{question['id']}", headers=tokens[name], json={"selectedOptionIds": selected, "flagged": True}))
    saved = expect(exam.get(f"/exam-sessions/{session}", headers=tokens[name]))
    assert len(saved["answers"]) == 2
    submitted = expect(exam.post(f"/exam-sessions/{session}/submit", headers=tokens[name]))
    duplicate = expect(exam.post(f"/exam-sessions/{session}/submit", headers=tokens[name]))
    assert duplicate["alreadySubmitted"] and duplicate["submissionId"] == submitted["submissionId"]
    assert exam.put(f"/exam-sessions/{session}/answers/{payload['questions'][0]['id']}", headers=tokens[name], json={"selectedOptionIds": []}).status_code == 409
    return submitted["submissionId"]


def grade_all(api):
    _, exam, _, _, _ = api
    original = dict(exam.headers)
    exam.headers["X-Internal-Api-Key"] = settings.internal_api_key
    try:
        for _ in range(10):
            if not process_one(exam):
                return
        raise AssertionError("queue did not drain")
    finally:
        exam.headers.clear()
        exam.headers.update(original)


def test_auth_and_admin(api):
    public, exam, _, ids, tokens = api
    for username in ["not-a-user", "sv001"]:
        bad = expect(public.post("/auth/login", json={"username": username, "password": "incorrect"}), 401)
        assert bad["error"]["message"] == "Sai tên đăng nhập hoặc mật khẩu"
    assert public.get("/teacher/questions", headers=tokens["sv001"]).status_code == 403
    assert public.get("/admin/users", headers=tokens["teacher"]).status_code == 403
    assert exam.post("/grading/claim", json={"workerId": "test"}).status_code == 401
    user = expect(public.post("/admin/users", headers=tokens["admin"], json={"username": "newuser", "fullName": "Mới", "role": "student", "password": "AnotherPass@123"}), 201)
    assert "passwordHash" not in user
    expect(public.post(f"/admin/users/{user['id']}/lock", headers=tokens["admin"]))
    assert public.post("/auth/login", json={"username": "newuser", "password": "AnotherPass@123"}).status_code == 403
    assert public.post(f"/admin/users/{ids['admin']}/lock", headers=tokens["admin"]).status_code == 409
    expect(public.post(f"/admin/users/{user['id']}/unlock", headers=tokens["admin"]))
    expect(public.get(f"/admin/users/{user['id']}", headers=tokens["admin"]))


def test_full_flow_and_manual_early_publication(api):
    public, _, _, _, tokens = api
    exam_id, paper, question, _ = create_exam(api)
    expect(public.put(f"/teacher/questions/{question['id']}", headers=tokens["teacher"], json={
        "subject": "Toán", "difficulty": "easy", "content": "Đã đổi", "type": "multiple_choice", "points": 3,
        "options": [{"id": "A", "text": "1"}, {"id": "B", "text": "2"}], "correctOptionIds": ["B"]}))
    detail = expect(public.get(f"/teacher/papers/{paper['paper']['id']}", headers=tokens["teacher"]))
    assert detail["questions"][0]["content"] == "1 + 1 = ?"
    assert public.delete(f"/teacher/papers/{paper['paper']['id']}", headers=tokens["teacher"]).status_code == 409
    finish(api, exam_id, "sv001")
    grade_all(api)
    absent = expect(public.get(f"/teacher/exam-results/{exam_id}", headers=tokens["teacher"]))
    assert not absent["publication"]["canPublish"]
    assert public.post(f"/teacher/exam-results/{exam_id}/publish", headers=tokens["teacher"], json={"confirm": True}).status_code == 409
    finish(api, exam_id, "sv002", answer=False)
    pending = expect(public.get(f"/teacher/exam-results/{exam_id}", headers=tokens["teacher"]))
    assert pending["publication"]["code"] == "GRADING_PENDING"
    grade_all(api)
    ready = expect(public.get(f"/teacher/exam-results/{exam_id}", headers=tokens["teacher"]))
    assert ready["publication"] == {"canPublish": True, "early": True}
    hidden = expect(public.get(f"/student/results/{exam_id}", headers=tokens["sv001"]))
    assert hidden["item"]["score"] is None and hidden["review"] is None
    assert public.post(f"/teacher/exam-results/{exam_id}/publish", headers=tokens["otherteacher"], json={"confirm": True}).status_code == 403
    assert public.post(f"/teacher/exam-results/{exam_id}/publish", headers=tokens["teacher"], json={}).status_code == 422
    expect(public.post(f"/teacher/exam-results/{exam_id}/publish", headers=tokens["teacher"], json={"confirm": True}))
    visible = expect(public.get(f"/student/results/{exam_id}", headers=tokens["sv001"]))
    assert visible["item"]["score"] == 3 and visible["review"]["result"]["maxScore"] == 3
    assert visible["review"]["questions"][1]["correct"] is True
    assert public.post(f"/teacher/exam-results/{exam_id}/publish", headers=tokens["teacher"], json={"confirm": True}).status_code == 409


def test_scheduled_visibility_and_automatic_timeout(api):
    public, exam, db, _, tokens = api
    exam_id, _, _, _ = create_exam(api, candidates=["sv001"], scheduled=True)
    assert expect(public.get("/student/exams", headers=tokens["sv001"]))["items"] == []
    assert public.get(f"/student/exams/{exam_id}", headers=tokens["sv001"]).status_code == 404
    assert exam.post("/exam-sessions", headers=tokens["sv001"], json={"examId": exam_id}).status_code == 404
    run(db, "UPDATE exams SET publish_at=now()-interval '2 minutes', start_time=now()-interval '1 minute' WHERE id=CAST(:id AS uuid)", id=exam_id)
    db.commit()
    session = expect(exam.post("/exam-sessions", headers=tokens["sv001"], json={"examId": exam_id}), 201)["session"]["id"]
    resumed = expect(exam.post("/exam-sessions", headers=tokens["sv001"], json={"examId": exam_id}))
    assert resumed["session"]["id"] == session and resumed["resumed"] is True
    assert exam.get(f"/exam-sessions/{session}", headers=tokens["sv002"]).status_code == 404
    run(db, "UPDATE exam_sessions SET started_at=now()-interval '2 minutes', expires_at=now()-interval '1 minute' WHERE id=CAST(:id AS uuid)", id=session)
    db.commit()
    payload = expect(exam.get(f"/exam-sessions/{session}", headers=tokens["sv001"]))
    assert payload["session"]["status"] == "submitted" and payload["questions"] == []
    assert one(db, "SELECT count(*) AS n FROM submissions WHERE session_id=CAST(:id AS uuid)", id=session)["n"] == 1


def test_stale_grading_claim_cannot_overwrite(api):
    _, exam, db, _, _ = api
    exam_id, _, _, _ = create_exam(api, candidates=["sv001"])
    submission = finish(api, exam_id, "sv001")
    headers = {"X-Internal-Api-Key": settings.internal_api_key}
    claim = expect(exam.post("/grading/claim", headers=headers, json={"workerId": "old"}))
    run(db, "UPDATE submissions SET claimed_at=now()-interval '6 minutes' WHERE id=CAST(:id AS uuid)", id=submission)
    db.commit()
    renewed = expect(exam.post("/grading/claim", headers=headers, json={"workerId": "new"}))
    assert renewed["attempt"] == claim["attempt"] + 1
    failure = exam.post(f"/grading/{submission}/fail", headers=headers, json={"workerId": "old", "attempt": claim["attempt"], "claimToken": claim["claimToken"], "reason": "late"})
    assert failure.status_code == 409
