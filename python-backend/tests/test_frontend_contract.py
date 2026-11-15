"""Browser-facing flows that cross account, authoring and exam API boundaries."""
from datetime import timedelta

from uniexam.common import now_utc
from uniexam.db import one, run
from uniexam.services.exam_lifecycle import tick
from test_flow import create_exam, expect, grade_all


def test_admin_password_reset_changes_the_stored_login(api):
    public, _, _, _, tokens = api
    created = expect(public.post("/admin/users", headers=tokens["admin"], json={
        "username": "reset_me", "fullName": "Đổi mật khẩu", "email": "reset@example.edu.vn",
        "role": "student", "password": "Original@123"}), 201)
    new_password = "NewPassword@456"
    updated = expect(public.put(f"/admin/users/{created['id']}", headers=tokens["admin"], json={
        "fullName": "Đã cập nhật", "email": "changed@example.edu.vn", "password": new_password}))
    assert updated["fullName"] == "Đã cập nhật" and "passwordHash" not in updated
    assert public.post("/auth/login", json={"username": "reset_me", "password": "Original@123"}).status_code == 401
    signed_in = expect(public.post("/auth/login", json={"username": "RESET_ME", "password": new_password}))
    own = expect(public.get("/auth/me", headers={"Authorization": "Bearer " + signed_in["token"]}))
    assert own["email"] == "changed@example.edu.vn" and "passwordHash" not in own
    matched = expect(public.get("/admin/users?q=changed@example.edu.vn&role=student&active=true&pageSize=1", headers=tokens["admin"]))
    assert matched["total"] == 1 and matched["items"][0]["id"] == created["id"]
    assert matched["pageSize"] == 1
    assert public.put(f"/admin/users/{created['id']}", headers=tokens["admin"], json={"password": "short"}).status_code == 422
    # An invalid update leaves the last valid password intact.
    expect(public.post("/auth/login", json={"username": "reset_me", "password": new_password}))


def test_roles_and_locks_apply_to_existing_tokens(api):
    public, _, _, ids, tokens = api
    expect(public.put(f"/admin/users/{ids['otherteacher']}", headers=tokens["admin"], json={"role": "student"}))
    assert public.get("/teacher/questions", headers=tokens["otherteacher"]).status_code == 403
    assert expect(public.get("/auth/me", headers=tokens["otherteacher"]))["role"] == "student"
    expect(public.post(f"/admin/users/{ids['sv001']}/lock", headers=tokens["admin"]))
    assert public.get("/student/exams", headers=tokens["sv001"]).status_code == 401
    expect(public.post(f"/admin/users/{ids['sv001']}/unlock", headers=tokens["admin"]))
    expect(public.get("/student/exams", headers=tokens["sv001"]))


def test_question_search_filters_and_paper_snapshots(api):
    public, _, _, _, tokens = api
    teacher = tokens["teacher"]
    created = []
    for content, chapter in [("Điền 100% vào chỗ trống", "Chương 1"), ("Điền 100 vào chỗ trống", "Chương 2")]:
        created.append(expect(public.post("/teacher/questions", headers=teacher, json={
            "subject": "Tích hợp", "chapter": chapter, "topic": "Ký tự đặc biệt", "difficulty": "easy",
            "type": "fill_blank", "content": content, "options": [], "correctOptionIds": ["Đáp án", "Trả lời"], "points": 1.25}), 201))
    assert isinstance(created[0]["points"], float) and created[0]["correctOptionIds"] == ["Đáp án", "Trả lời"]
    filtered = expect(public.get("/teacher/questions", headers=teacher, params={"q": "100%", "pageSize": 1}))
    assert filtered["total"] == 1 and filtered["items"][0]["id"] == created[0]["id"]
    assert expect(public.get("/teacher/questions/filters", headers=teacher))["chapters"] == ["Chương 1", "Chương 2"]
    assert expect(public.get("/teacher/questions", headers=tokens["otherteacher"]))["total"] == 0
    preview = expect(public.post("/teacher/papers/auto-preview", headers=teacher, json={
        "subject": "Tích hợp", "rules": [{"chapter": "Chương 1", "count": 1}, {"count": 1}]}))
    assert len({q["id"] for q in preview["questions"]}) == 2
    paper = expect(public.post("/teacher/papers", headers=teacher, json={
        "title": "Đề hoàn chỉnh", "subject": "Tích hợp", "description": "", "questionIds": [q["id"] for q in created]}), 201)
    expect(public.delete(f"/teacher/questions/{created[0]['id']}", headers=teacher))
    snapshot = expect(public.get(f"/teacher/papers/{paper['paper']['id']}", headers=teacher))
    assert snapshot["questions"][0]["content"] == created[0]["content"]
    assert snapshot["questions"][0]["correctOptionIds"] == ["Đáp án", "Trả lời"]
    assert snapshot["totalPoints"] == 2.5
    assert expect(public.get("/teacher/papers", headers=teacher))["items"][0]["inUse"] is False
    expect(public.delete(f"/teacher/papers/{paper['paper']['id']}", headers=teacher))


def test_draft_edit_audience_and_delete(api):
    public, _, db, _, tokens = api
    now = now_utc()
    created = expect(public.post("/teacher/exams", headers=tokens["teacher"], json={
        "title": "Nháp", "subject": "Tin học", "description": "", "paperId": None,
        "startTime": (now + timedelta(hours=1)).isoformat(), "endTime": (now + timedelta(hours=3)).isoformat(),
        "durationMinutes": 60, "questionCount": 1, "publishAt": None}), 201)
    exam_id = created["id"]
    expect(public.put(f"/teacher/exams/{exam_id}", headers=tokens["teacher"], json={"title": "Nháp mới"}))
    expect(public.put(f"/teacher/exams/{exam_id}/audience", headers=tokens["teacher"], json={"usernames": ["SV001", "sv001"]}))
    detail = expect(public.get(f"/teacher/exams/{exam_id}", headers=tokens["teacher"]))
    assert detail["exam"]["title"] == "Nháp mới" and len(detail["audience"]) == 1
    issues = expect(public.post(f"/teacher/exams/{exam_id}/validate", headers=tokens["teacher"]))
    assert {item["field"] for item in issues["issues"]} == {"paperId"}
    assert expect(public.get("/student/exams", headers=tokens["sv001"]))["items"] == []
    expect(public.delete(f"/teacher/exams/{exam_id}", headers=tokens["teacher"]))
    assert one(db, "SELECT count(*) AS n FROM exam_audience WHERE exam_id=CAST(:id AS uuid)", id=exam_id)["n"] == 0


def test_lifecycle_submits_saved_text_and_waits_for_teacher_to_publish(api):
    public, exam, db, _, tokens = api
    exam_id, _, _, _ = create_exam(api, candidates=["sv001"])
    started = expect(exam.post("/exam-sessions", headers=tokens["sv001"], json={"examId": exam_id}), 201)
    session_id = started["session"]["id"]
    payload = expect(exam.get(f"/exam-sessions/{session_id}", headers=tokens["sv001"]))
    blank = next(q for q in payload["questions"] if q["type"] == "fill_blank")
    expect(exam.put(f"/exam-sessions/{session_id}/answers/{blank['id']}", headers=tokens["sv001"], json={"textAnswer": "Hà Nội"}))
    expect(exam.put(f"/exam-sessions/{session_id}/answers/{blank['id']}", headers=tokens["sv001"], json={"flagged": True}))
    resumed = expect(exam.post("/exam-sessions", headers=tokens["sv001"], json={"examId": exam_id}))
    assert resumed["resumed"] is True and resumed["session"]["id"] == session_id
    reloaded = expect(exam.get(f"/exam-sessions/{session_id}", headers=tokens["sv001"]))
    assert reloaded["answers"][blank["id"]] == {"selectedOptionIds": ["Hà Nội"], "textAnswer": "Hà Nội", "flagged": True}
    run(db, "UPDATE exam_sessions SET started_at=now()-interval '2 minutes', expires_at=now()-interval '1 minute' WHERE id=CAST(:id AS uuid)", id=session_id)
    db.commit()
    assert tick(db)["autoSubmitted"] == 1
    db.commit()
    assert tick(db)["autoSubmitted"] == 0
    db.commit()
    grade_all(api)
    ready = expect(public.get(f"/teacher/exam-results/{exam_id}", headers=tokens["teacher"]))
    assert ready["publication"] == {"canPublish": True, "early": True}
    hidden = expect(public.get(f"/student/results/{exam_id}", headers=tokens["sv001"]))
    assert hidden["item"]["score"] is None and hidden["review"] is None
    expect(public.post(f"/teacher/exam-results/{exam_id}/publish", headers=tokens["teacher"], json={"confirm": True}))
    visible = expect(public.get(f"/student/results/{exam_id}", headers=tokens["sv001"]))
    assert visible["item"]["score"] == 2 and visible["review"]["questions"][1]["selectedOptionIds"] == ["Hà Nội"]
