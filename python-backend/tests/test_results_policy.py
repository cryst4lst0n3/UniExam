"""Publication eligibility is independent of the browser and lifecycle timing."""

from datetime import datetime, timedelta, timezone

import pytest

from uniexam.services.results_policy import publication_policy


NOW = datetime(2026, 11, 15, 8, 0, tzinfo=timezone.utc)


def exam(**overrides):
    return {"status": "open", "results_published": False, "end_time": NOW + timedelta(hours=1), **overrides}


def state(**overrides):
    return {"audience": 3, "submitted": 3, "open_sessions": 0, "ungraded": 0, **overrides}


@pytest.mark.parametrize("status", ["published", "open", "locked"])
def test_can_publish_early_after_every_assigned_student_finishes_and_is_graded(status):
    assert publication_policy(exam(status=status), state(), NOW) == {"can_publish": True, "early": True}


def test_unstarted_student_prevents_early_publication():
    result = publication_policy(exam(), state(submitted=2), NOW)
    assert result["can_publish"] is False
    assert result["code"] == "EXAM_NOT_CLOSED"
    assert "2/3" in result["blocked_reason"]


@pytest.mark.parametrize("status", ["open", "closed"])
def test_active_sessions_prevent_disclosure_even_if_exam_marked_closed(status):
    result = publication_policy(exam(status=status), state(open_sessions=1), NOW)
    assert result["can_publish"] is False
    assert result["code"] == "EXAM_IN_PROGRESS"


def test_all_submitted_but_grading_still_pending():
    result = publication_policy(exam(), state(ungraded=1), NOW)
    assert result["code"] == "GRADING_PENDING"
    assert result["can_publish"] is False


def test_closed_exam_allows_absentees_when_actual_submissions_are_graded():
    assert publication_policy(exam(status="closed"), state(submitted=2), NOW) == {"can_publish": True, "early": False}


@pytest.mark.parametrize("end_time", [NOW, NOW - timedelta(seconds=1)])
def test_finished_window_does_not_depend_on_lifecycle_job_already_marking_closed(end_time):
    assert publication_policy(exam(end_time=end_time), state(submitted=2), NOW) == {"can_publish": True, "early": False}


def test_missing_result_record_is_included_in_ungraded_count():
    assert publication_policy(exam(status="closed"), state(ungraded=1), NOW)["code"] == "GRADING_PENDING"


def test_empty_audience_is_not_early_completion():
    result = publication_policy(exam(), state(audience=0, submitted=0), NOW)
    assert result["can_publish"] is False
    assert result["code"] == "EXAM_NOT_CLOSED"


def test_duplicate_publication_is_rejected():
    assert publication_policy(exam(results_published=True), state(), NOW)["code"] == "ALREADY_PUBLISHED"


@pytest.mark.parametrize("status", ["draft", "unknown"])
def test_unpublished_or_unknown_exam_cannot_release_answers(status):
    assert publication_policy(exam(status=status), state(), NOW)["code"] == "EXAM_NOT_PUBLISHED"


def test_eligibility_check_has_no_side_effects():
    current_exam, current_state = exam(), state()
    original_exam, original_state = current_exam.copy(), current_state.copy()
    publication_policy(current_exam, current_state, NOW)
    assert current_exam == original_exam
    assert current_state == original_state
    assert current_exam["results_published"] is False
