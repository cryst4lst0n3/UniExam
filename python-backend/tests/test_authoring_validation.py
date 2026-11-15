from datetime import datetime, timedelta, timezone
from decimal import Decimal
from uuid import uuid4

import pytest
from pydantic import ValidationError

from uniexam.errors import AppError
from uniexam.routers.exams import ExamInput, ExamPatch, AudienceInput
from uniexam.routers.questions import QuestionInput, normalize_answer
from uniexam.routers.papers import AutoInput, PaperInput, auto_preview, create_paper


def choice(**changes):
    return {"subject": "Toán", "content": "1 + 1 = ?", "difficulty": "easy", "points": 1,
            "options": [{"id": "A", "text": "2"}, {"id": "B", "text": "3"}],
            "correctOptionIds": ["A"], **changes}


def exam(**changes):
    start = datetime.now(timezone.utc) + timedelta(hours=1)
    return {"title": "Kỳ thi", "subject": "Toán", "startTime": start,
            "endTime": start + timedelta(hours=1), "durationMinutes": 60, "questionCount": 2, **changes}


def test_choice_cleans_required_text_and_keeps_decimal_points():
    row = QuestionInput.model_validate(choice(subject=" Toán ", content=" 1 + 1 = ? ", points="1.25"))
    assert row.subject == "Toán" and row.content == "1 + 1 = ?"
    assert row.points == Decimal("1.25")


@pytest.mark.parametrize("changes", [
    {"subject": " "}, {"content": "\t"}, {"options": [{"id": "A", "text": "2"}]},
    {"options": [{"id": "A", "text": "2"}, {"id": "A", "text": "3"}]},
    {"correctOptionIds": []}, {"correctOptionIds": ["Z"]}, {"correctOptionIds": ["A", "A"]},
    {"points": 0}, {"points": "NaN"}, {"points": 100.01}, {"points": "0.001"},
    {"options": [{"id": "A", "text": "2", "isCorrect": True}, {"id": "B", "text": "3"}]},
])
def test_choice_rejects_invalid_keys_options_and_points(changes):
    with pytest.raises(ValidationError):
        QuestionInput.model_validate(choice(**changes))


def test_fill_blank_accepts_legacy_and_new_inputs_with_separate_storage():
    legacy = QuestionInput.model_validate(choice(type="fill_blank", options=[], correctOptionIds=[" Hà Nội "]))
    modern = QuestionInput.model_validate(choice(type="fill_blank", options=[], correctOptionIds=[], acceptedAnswers=["Hà Nội"]))
    assert legacy.accepted_answers == modern.accepted_answers == ["Hà Nội"]
    assert legacy.correct_option_ids == modern.correct_option_ids == []
    assert normalize_answer("  HA\u0300   NO\u0323\u0302I ") == normalize_answer("Hà Nội")
    assert normalize_answer("Ha Noi") != normalize_answer("Hà Nội")


@pytest.mark.parametrize("answers", [[], [" "], ["a" * 501], ["Hà Nội", " HÀ   NỘI "]])
def test_fill_blank_requires_distinct_bounded_text_answers(answers):
    with pytest.raises(ValidationError):
        QuestionInput.model_validate(choice(type="fill_blank", options=[], correctOptionIds=answers))


def test_exam_schedule_is_timezone_aware_and_cannot_follow_start():
    start = datetime.now(timezone.utc) + timedelta(hours=1)
    row = ExamInput.model_validate(exam(startTime=start, endTime=start + timedelta(hours=1), publishAt=start))
    assert row.publish_at == row.start_time
    with pytest.raises(ValidationError):
        ExamInput.model_validate(exam(publishAt=start + timedelta(minutes=1)))
    with pytest.raises(ValidationError):
        ExamInput.model_validate(exam(startTime="2026-12-01T08:00:00"))


def test_patch_distinguishes_omitted_publish_time_and_explicit_clear():
    assert ExamPatch.model_validate({"title": "Tên mới"}).model_dump(exclude_unset=True) == {"title": "Tên mới"}
    assert ExamPatch.model_validate({"publishAt": None}).model_dump(exclude_unset=True) == {"publish_at": None}
    for data in [{"title": " "}, {"startTime": None}, {"questionCount": None}, {"durationMinutes": 0}]:
        with pytest.raises(ValidationError):
            ExamPatch.model_validate(data)


def test_paper_cannot_include_duplicate_questions_or_wrong_expected_count():
    question = uuid4()
    with pytest.raises(ValidationError):
        PaperInput.model_validate({"title": "Đề", "subject": "Toán", "questionIds": [question, question]})
    body = PaperInput.model_validate({"title": "Đề", "subject": "Toán", "questionIds": [question], "expectedCount": 2})
    with pytest.raises(AppError) as error:
        create_paper(body, db=None, user={"id": uuid4(), "role": "teacher"})
    assert error.value.status == 422


def test_audience_rejects_empty_names():
    assert AudienceInput.model_validate({"usernames": [" sv001 "]}).usernames == ["sv001"]
    with pytest.raises(ValidationError):
        AudienceInput.model_validate({"usernames": [" "]})


def test_auto_preview_finds_disjoint_match_for_overlapping_rules(monkeypatch):
    from uniexam.routers import papers
    pool = [{"id": "easy", "difficulty": "easy", "chapter": "C1", "topic": "T1", "points": Decimal(1)},
            {"id": "hard", "difficulty": "hard", "chapter": "C1", "topic": "T2", "points": Decimal(2)}]
    monkeypatch.setattr(papers, "many", lambda *args, **kwargs: pool.copy())
    body = AutoInput.model_validate({"subject": "Toán", "rules": [{"chapter": "C1", "count": 1}, {"difficulty": "hard", "count": 1}]})
    result = auto_preview(body, db=None, user={"id": uuid4(), "role": "teacher"})
    assert len({question["id"] for question in result["questions"]}) == 2
    assert result["questions"][1]["difficulty"] == "hard"
    assert result["totalPoints"] == 3


def test_auto_preview_reports_shortage_and_caps_total(monkeypatch):
    from uniexam.routers import papers
    monkeypatch.setattr(papers, "many", lambda *args, **kwargs: [])
    body = AutoInput.model_validate({"subject": "Toán", "rules": [{"count": 2}]})
    with pytest.raises(AppError) as error:
        auto_preview(body, db=None, user={"id": uuid4(), "role": "teacher"})
    assert error.value.status == 422 and error.value.details[0]["ruleIndex"] == 0
    with pytest.raises(ValidationError):
        AutoInput.model_validate({"subject": "Toán", "rules": [{"count": 100}] * 4})
