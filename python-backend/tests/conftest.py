import os
from importlib.resources import files
from uuid import uuid4
import psycopg
from psycopg import sql
import pytest
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session
from fastapi.testclient import TestClient


@pytest.fixture(scope="session")
def test_engine():
    url = os.environ.get("TEST_DATABASE_URL")
    if not url:
        pytest.skip("Set TEST_DATABASE_URL to run isolated PostgreSQL integration tests")
    base = make_url(url.replace("postgres://", "postgresql://", 1)).set(drivername="postgresql+psycopg")
    schema = "uniexam_python_test_" + uuid4().hex
    with psycopg.connect(base.set(drivername="postgresql").render_as_string(hide_password=False), autocommit=True, connect_timeout=5) as admin:
        admin.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
        scoped = base.update_query_dict({"options": f"-csearch_path={schema} -c timezone=UTC"})
        engine = create_engine(scoped, pool_pre_ping=True, connect_args={"connect_timeout": 5})
        try:
            with engine.begin() as connection:
                connection.exec_driver_sql(files("uniexam").joinpath("schema.sql").read_text(encoding="utf-8"))
            yield engine
        finally:
            engine.dispose()
            assert schema.startswith("uniexam_python_test_") and len(schema) == len("uniexam_python_test_") + 32
            admin.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


@pytest.fixture(scope="session")
def password_hash():
    from uniexam.security import hash_password
    return hash_password("TestPassword@123")


@pytest.fixture
def api(test_engine, password_hash):
    from uniexam.db import get_db, one
    from uniexam.config import settings
    from uniexam.public_app import app
    from uniexam.exam_app import app as exam_app
    with test_engine.connect() as connection:
        outer = connection.begin()
        db = Session(bind=connection, join_transaction_mode="create_savepoint", expire_on_commit=False)
        def override():
            try:
                yield db
                db.commit()
            except Exception:
                db.rollback()
                raise
        app.dependency_overrides[get_db] = override
        exam_app.dependency_overrides[get_db] = override
        before = settings.lifecycle_enabled
        settings.lifecycle_enabled = False
        ids = {}
        for username, role in [("admin", "admin"), ("teacher", "teacher"), ("otherteacher", "teacher"), ("sv001", "student"), ("sv002", "student")]:
            ids[username] = one(db, """INSERT INTO users(username,full_name,password_hash,role)
              VALUES (:u,:u,:p,:r) RETURNING id""", u=username, p=password_hash, r=role)["id"]
        db.commit()
        with TestClient(app) as public, TestClient(exam_app) as exam:
            tokens = {}
            for name in ids:
                response = public.post("/auth/login", json={"username": name, "password": "TestPassword@123"})
                assert response.status_code == 200, response.text
                tokens[name] = {"Authorization": "Bearer " + response.json()["token"]}
            yield public, exam, db, ids, tokens
        app.dependency_overrides.clear()
        exam_app.dependency_overrides.clear()
        settings.lifecycle_enabled = before
        db.close()
        outer.rollback()
