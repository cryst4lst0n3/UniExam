from datetime import timedelta
from decimal import Decimal
from uuid import uuid4
import unicodedata

import pytest

from uniexam.common import dto, now_utc
from uniexam.errors import AppError
from uniexam.grading_core import grade_submission
from uniexam.routers import grading


def question(kind="multiple_choice", points="1", key=None):
    return {"id": "q1", "type": kind, "points": points,
            "correctOptionIds": key if key is not None else ["A"],
            "acceptedAnswers": ["Hà Nội", "Thủ đô Hà Nội"] if kind == "fill_blank" else []}


def score(q, selected=None, text=None):
    return grade_submission({"questions": [q], "answers": [{"questionId": "q1", "selectedOptionIds": selected or [], "textAnswer": text}]})["score"]


def test_multiple_choice_requires_exact_set():
    q = question(points="2.25", key=["A", "C"])
    assert score(q, ["C", "A"]) == 2.25
    assert score(q, ["A"]) == 0
    assert score(q, ["A", "B", "C"]) == 0
    assert score(q) == 0


def test_fill_blank_normalizes_case_whitespace_and_unicode():
    q = question("fill_blank", points="3")
    for answer in ["HÀ   NỘI", "  Hà Nội  ", unicodedata.normalize("NFD", "Hà Nội"), "THỦ ĐÔ HÀ NỘI"]:
        assert score(q, text=answer) == 3
    assert score(q, ["HÀ NỘI"]) == 3  # Frontend's legacy single-text answer array.


def test_fill_blank_preserves_accents_and_does_not_match_substrings():
    q = question("fill_blank")
    for answer in ["Ha Noi", "Hà", "Hà Nội và Huế", "  ", ""]:
        assert score(q, text=answer) == 0
    assert score(q, ["Hà Nội", "Thủ đô Hà Nội"]) == 0


def test_decimal_scoring_ignores_answers_outside_paper():
    q1, q2 = question(points="0.1"), {**question(points="0.2"), "id": "q2"}
    result = grade_submission({"questions": [q1, q2], "answers": [
        {"questionId": "q1", "selectedOptionIds": ["A"]},
        {"questionId": "q2", "selectedOptionIds": ["A"]},
        {"questionId": "ghost", "selectedOptionIds": ["A"]},
    ]})
    assert result["score"] == 0.3
    assert result["maxScore"] == 0.3
    assert len(result["details"]) == 2


def test_unsupported_question_type_is_an_error():
    with pytest.raises(ValueError, match="essay"):
        grade_submission({"questions": [question("essay")], "answers": []})


def test_grading_details_serialize_numeric_points_as_numbers():
    detail = grading.GradeDetail(questionId=uuid4(), correct=True, earned=Decimal("1.25"), max=Decimal("1.25"))
    value = dto(detail.model_dump())
    assert value["earned"] == 1.25
    assert isinstance(value["earned"], float)
    assert isinstance(value["questionId"], str)


def test_claim_signature_binds_worker_and_attempt():
    submission = uuid4()
    token = grading.claim_signature(submission, "worker-a", 1)
    assert len(token) == 64
    assert token != grading.claim_signature(submission, "worker-b", 1)
    assert token != grading.claim_signature(submission, "worker-a", 2)


def test_invalid_claim_token_is_rejected_before_database_access(monkeypatch):
    def should_not_query(*args, **kwargs):
        pytest.fail("Invalid token must not query submission")
    monkeypatch.setattr(grading, "one", should_not_query)
    body = grading.ClaimReference(workerId="worker-a", attempt=1, claimToken="0" * 64)
    with pytest.raises(AppError) as error:
        grading.require_current_claim(None, uuid4(), body)
    assert error.value.code == "INVALID_CLAIM"


@pytest.mark.parametrize("status,attempt,age", [("graded", 1, 0), ("grading", 2, 0), ("grading", 1, 301)])
def test_stale_or_completed_claim_is_rejected(monkeypatch, status, attempt, age):
    submission = uuid4()
    monkeypatch.setattr(grading, "one", lambda *args, **kwargs: {
        "status": status, "attempts": attempt, "claimed_at": now_utc() - timedelta(seconds=age)
    })
    body = grading.ClaimReference(workerId="worker-a", attempt=1, claimToken=grading.claim_signature(submission, "worker-a", 1))
    with pytest.raises(AppError) as error:
        grading.require_current_claim(None, submission, body)
    assert error.value.code == "STALE_CLAIM"
