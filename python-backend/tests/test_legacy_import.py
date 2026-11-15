from copy import deepcopy
from datetime import timedelta
from pathlib import Path
from uuid import uuid4

import bcrypt
import psycopg
import pytest
from psycopg import sql
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from uniexam.common import dump_json, now_utc
from uniexam.legacy_import import TABLES, LegacyImportError, import_legacy, import_snapshot, read_legacy
from uniexam.security import verify_password


@pytest.fixture
def legacy_snapshot():
    now = now_utc()
    teacher, student, admin, mc, blank, paper, pq1, pq2, exam, session, submission = [uuid4() for _ in range(11)]
    password = bcrypt.hashpw(b"LegacyPassword@123", bcrypt.gensalt(rounds=4)).decode()
    users = [{"id": key, "username": name, "full_name": name, "email": None, "role": role,
              "is_active": True, "password_hash": password, "created_at": now, "updated_at": now}
             for key, name, role in [(teacher, "old_teacher", "teacher"), (student, "old_student", "student"), (admin, "old_admin", "admin")]]
    base = {"subject": "Tổng hợp", "chapter": "", "topic": "", "difficulty": "easy"}
    mc_data = {**base, "type": "multiple_choice", "content": "1+1=?", "options": [{"id": "A", "text": "2"}, {"id": "B", "text": "3"}], "correct_option_ids": ["A"], "points": 2}
    blank_data = {**base, "type": "fill_blank", "content": "Thủ đô là ___", "options": [], "correct_option_ids": ["Hà Nội"], "points": 3}
    return {
        "users": users,
        "questions": [{**data, "id": key, "owner_id": teacher, "created_at": now, "updated_at": now}
                      for key, data in [(mc, mc_data), (blank, blank_data)]],
        "exam_papers": [{"id": paper, "owner_id": teacher, "title": "Đề cũ", "subject": "Tổng hợp", "description": "", "created_at": now}],
        "exam_paper_questions": [{**{k: v for k, v in data.items() if k != "subject"}, "id": key, "paper_id": paper, "position": pos, "question_id": question}
                                 for key, question, pos, data in [(pq1, mc, 1, mc_data), (pq2, blank, 2, blank_data)]],
        "exams": [{"id": exam, "owner_id": teacher, "title": "Kỳ thi cũ", "subject": "Tổng hợp", "description": "", "format": "Trắc nghiệm trực tuyến",
                   "paper_id": paper, "start_time": now - timedelta(hours=1), "end_time": now + timedelta(hours=1), "duration_minutes": 60, "question_count": 2,
                   "status": "locked", "results_published": True, "results_published_at": now, "publish_at": None, "created_at": now, "updated_at": now}],
        "exam_audience": [{"exam_id": exam, "student_id": student}],
        "exam_sessions": [{"id": session, "exam_id": exam, "student_id": student, "status": "submitted", "started_at": now - timedelta(hours=1),
                           "expires_at": now + timedelta(hours=1), "submitted_at": now, "submit_reason": "student"}],
        "answers": [{"id": uuid4(), "session_id": session, "question_id": key, "selected_option_ids": selected, "flagged": False, "updated_at": now}
                    for key, selected in [(pq1, ["A"]), (pq2, ["Hà Nội"])]],
        "submissions": [{"id": submission, "session_id": session, "exam_id": exam, "student_id": student, "status": "graded", "answers_snapshot": [
            {"questionId": str(pq1), "selectedOptionIds": ["A"]}, {"questionId": str(pq2), "selectedOptionIds": ["Hà Nội"]}],
            "submitted_at": now, "claimed_at": now, "graded_at": now, "attempts": 1, "fail_reason": None}],
        "grading_results": [{"id": uuid4(), "submission_id": submission, "score": 5, "max_score": 5, "details": [
            {"questionId": str(pq1), "selectedOptionIds": ["A"], "correctOptionIds": ["A"], "correct": True, "earned": 2, "max": 2},
            {"questionId": str(pq2), "selectedOptionIds": ["Hà Nội"], "correctOptionIds": ["Hà Nội"], "correct": True, "earned": 3, "max": 3}], "graded_by": "old-worker", "created_at": now}],
    }


@pytest.fixture
def destination(test_engine):
    with test_engine.connect() as connection:
        transaction = connection.begin()
        with Session(bind=connection, join_transaction_mode="rollback_only") as db:
            yield db
        transaction.rollback()


@pytest.fixture
def legacy_source(test_engine, legacy_snapshot):
    schema = "uniexam_legacy_import_test_" + uuid4().hex
    base = test_engine.url.difference_update_query(["options"])
    with psycopg.connect(base.set(drivername="postgresql").render_as_string(hide_password=False), autocommit=True, connect_timeout=5) as admin:
        admin.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
        scoped = base.update_query_dict({"options": f"-csearch_path={schema} -c timezone=UTC"})
        engine = create_engine(scoped, connect_args={"connect_timeout": 5})
        try:
            with engine.begin() as connection:
                migrations = Path(__file__).resolve().parents[2] / "packages" / "db" / "migrations"
                for filename in ["001_init.sql", "002_fill_blank.sql", "003_exam_publish_at.sql"]:
                    connection.exec_driver_sql((migrations / filename).read_text(encoding="utf-8"))
                for table in TABLES:
                    for row in legacy_snapshot[table]:
                        fields = list(row)
                        values = [f"CAST(:{key} AS jsonb)" if key in {"options", "answers_snapshot", "details"} else f":{key}" for key in fields]
                        connection.execute(text(f"INSERT INTO {table} ({', '.join(fields)}) VALUES ({', '.join(values)})"),
                                           {key: dump_json(value) if key in {"options", "answers_snapshot", "details"} else value for key, value in row.items()})
            yield scoped.render_as_string(hide_password=False), engine
        finally:
            engine.dispose()
            assert schema.startswith("uniexam_legacy_import_test_")
            admin.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


@pytest.fixture
def committed_destination(test_engine):
    """Separate disposable schema so the public wrapper can really commit."""
    schema = "uniexam_legacy_target_test_" + uuid4().hex
    base = test_engine.url.difference_update_query(["options"])
    with psycopg.connect(base.set(drivername="postgresql").render_as_string(hide_password=False), autocommit=True, connect_timeout=5) as admin:
        admin.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
        engine = create_engine(base.update_query_dict({"options": f"-csearch_path={schema} -c timezone=UTC"}), connect_args={"connect_timeout": 5})
        try:
            with engine.begin() as connection:
                connection.exec_driver_sql((Path(__file__).resolve().parents[1] / "uniexam" / "schema.sql").read_text(encoding="utf-8"))
            yield engine
        finally:
            engine.dispose()
            assert schema.startswith("uniexam_legacy_target_test_")
            admin.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


def test_full_import_keeps_bcrypt_and_typed_answers(destination, legacy_snapshot):
    report = import_snapshot(destination, legacy_snapshot)
    assert report["inserted"] == {table: len(rows) for table, rows in legacy_snapshot.items()}
    stored = destination.execute(text("SELECT password_hash FROM users WHERE username='old_admin'")).scalar_one()
    assert stored == legacy_snapshot["users"][0]["password_hash"]
    assert verify_password("LegacyPassword@123", stored)
    question = destination.execute(text("SELECT correct_option_ids, accepted_answers FROM questions WHERE type='fill_blank'")).one()
    assert question.correct_option_ids == [] and question.accepted_answers == ["Hà Nội"]
    answer = destination.execute(text("SELECT selected_option_ids, text_answer FROM answers WHERE text_answer IS NOT NULL")).one()
    assert answer.selected_option_ids == [] and answer.text_answer == "Hà Nội"
    exam = destination.execute(text("SELECT status, results_published_by FROM exams")).one()
    assert exam.status == "closed" and exam.results_published_by == legacy_snapshot["users"][0]["id"]
    snapshot = destination.execute(text("SELECT answers_snapshot FROM submissions")).scalar_one()
    assert snapshot[1]["text_answer"] == "Hà Nội" and snapshot[1]["selected_option_ids"] == []
    assert destination.execute(text("SELECT score FROM grading_results")).scalar_one() == 5
    second = import_snapshot(destination, legacy_snapshot)
    assert sum(second["inserted"].values()) == 0
    assert second["unchanged"] == report["inserted"]


def test_user_conflicts_require_explicit_reuse_and_keep_target_password(destination, legacy_snapshot, password_hash):
    destination.execute(text("""INSERT INTO users(username,full_name,role,password_hash)
        VALUES ('old_teacher','Giáo viên hiện có','teacher',:password)"""), {"password": password_hash})
    with pytest.raises(LegacyImportError, match="UUID khác"):
        import_snapshot(destination, legacy_snapshot)
    report = import_snapshot(destination, legacy_snapshot, user_conflicts="reuse-target")
    assert report["reusedTargetUsers"] == 1
    assert report["mappedUsers"][0]["credentials"] == "keep-target"
    teacher = destination.execute(text("SELECT id,password_hash FROM users WHERE username='old_teacher'")).one()
    assert teacher.password_hash == password_hash
    assert destination.execute(text("SELECT count(*) FROM questions WHERE owner_id=:teacher"), {"teacher": teacher.id}).scalar_one() == 2


def test_reuse_refuses_role_change(destination, legacy_snapshot, password_hash):
    destination.execute(text("""INSERT INTO users(username,full_name,role,password_hash)
        VALUES ('old_teacher','Người dùng','student',:password)"""), {"password": password_hash})
    with pytest.raises(LegacyImportError, match="UUID khác"):
        import_snapshot(destination, legacy_snapshot, user_conflicts="reuse-target")
    assert destination.execute(text("SELECT count(*) FROM questions")).scalar_one() == 0


def test_changed_target_is_not_overwritten(destination, legacy_snapshot):
    import_snapshot(destination, legacy_snapshot)
    destination.execute(text("UPDATE questions SET content='Đã sửa trên Python'"))
    with pytest.raises(LegacyImportError, match="không ghi đè"):
        import_snapshot(destination, legacy_snapshot)
    assert destination.execute(text("SELECT count(*) FROM questions WHERE content='Đã sửa trên Python'")).scalar_one() == 2


def test_dry_run_writes_nothing_and_apply_is_atomic(committed_destination, legacy_source):
    url, source = legacy_source
    with source.connect() as connection:
        before = read_legacy(connection)
    report = import_legacy(url, committed_destination)
    assert report["dryRun"] and sum(report["inserted"].values()) > 0
    with committed_destination.connect() as connection:
        assert connection.execute(text("SELECT count(*) FROM users")).scalar_one() == 0
    report = import_legacy(url, committed_destination, dry_run=False)
    assert not report["dryRun"] and report["inserted"]["grading_results"] == 1
    repeated = import_legacy(url, committed_destination, dry_run=False)
    assert sum(repeated["inserted"].values()) == 0
    assert repeated["unchanged"] == report["inserted"]
    with committed_destination.connect() as connection:
        assert connection.execute(text("SELECT count(*) FROM users")).scalar_one() == 3
    with source.connect() as connection:
        assert read_legacy(connection) == before


def test_source_and_target_database_schema_must_differ(test_engine):
    url = test_engine.url.render_as_string(hide_password=False)
    with pytest.raises(LegacyImportError, match="cùng database/schema"):
        import_legacy(url, test_engine)


def test_invalid_source_rolls_back_every_target_insert(test_engine, legacy_source):
    url, engine = legacy_source
    with engine.begin() as source:
        source.execute(text("UPDATE questions SET points=101"))
    with pytest.raises(LegacyImportError, match="questions/"):
        import_legacy(url, test_engine, dry_run=False)
    with test_engine.connect() as connection:
        assert connection.execute(text("SELECT count(*) FROM users")).scalar_one() == 0


def test_stale_node_worker_claim_is_requeued_and_audience_restored(destination, legacy_snapshot):
    source = deepcopy(legacy_snapshot)
    source["exams"][0].update(results_published=False, results_published_at=None)
    source["exam_audience"] = []
    source["submissions"][0].update(status="grading", graded_at=None, attempts=9)
    source["grading_results"] = []
    report = import_snapshot(destination, source)
    assert report["adjustments"]["oldWorkerClaimsRequeued"] == 1
    assert report["adjustments"]["historicalAudienceRestoredFromSession"] == 1
    state = destination.execute(text("SELECT status,claimed_at,attempts FROM submissions")).one()
    assert tuple(state) == ("pending_grading", None, 0)
