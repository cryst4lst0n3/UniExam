"""Run with uvicorn uniexam.worker:health_app; one background polling loop per process."""
import asyncio
from contextlib import asynccontextmanager
import logging
import os
import socket
import threading
import time

from fastapi import FastAPI
from fastapi.responses import JSONResponse
import httpx

from uniexam.config import settings
from uniexam.grading_core import grade_submission

logger = logging.getLogger("uniexam.worker")
worker_id = os.environ.get("WORKER_ID", f"{socket.gethostname()}:{os.getpid()}")[:100]
state = {"last_contact": None, "graded": 0, "failed": 0}


def process_one(client: httpx.Client) -> bool:
    response = client.post("/grading/claim", json={"workerId": worker_id})
    response.raise_for_status()
    state["last_contact"] = time.monotonic()
    if response.status_code == 204:
        return False
    claim = response.json()
    reference = {"workerId": worker_id, "attempt": claim["attempt"], "claimToken": claim["claimToken"]}
    try:
        result = grade_submission(claim)
        saved = client.post(f"/grading/{claim['submissionId']}/result", json={**reference, **result})
        saved.raise_for_status()
        state["last_contact"] = time.monotonic()
        state["graded"] += 1
    except Exception as error:
        state["failed"] += 1
        # Never log response bodies or claim tokens. The queue lease retries even if failure reporting cannot connect.
        logger.warning("Grading attempt failed: %s", type(error).__name__)
        try:
            failure = client.post(f"/grading/{claim['submissionId']}/fail", json={**reference, "reason": f"{type(error).__name__}: grading failed"})
            failure.raise_for_status()
        except httpx.HTTPError:
            logger.warning("Could not release grading claim; lease expiry will retry")
    return True


def polling_loop(stop: threading.Event):
    delay = settings.grading_poll_seconds
    with httpx.Client(base_url=settings.private_api_url.rstrip("/"),
                      headers={"X-Internal-Api-Key": settings.internal_api_key}, timeout=10) as client:
        while not stop.is_set():
            try:
                worked = process_one(client)
                delay = settings.grading_poll_seconds
                if not worked:
                    stop.wait(delay)
            except httpx.HTTPError as error:
                logger.warning("Grading gateway unavailable: %s", type(error).__name__)
                stop.wait(delay)
                delay = min(30, delay * 2)
            except Exception:
                logger.exception("Unexpected polling error")
                stop.wait(delay)
                delay = min(30, delay * 2)


@asynccontextmanager
async def lifespan(app: FastAPI):
    stop = threading.Event()
    task = asyncio.create_task(asyncio.to_thread(polling_loop, stop))
    try:
        yield
    finally:
        stop.set()
        await task


health_app = FastAPI(title="UniExam Python grading worker", lifespan=lifespan)


@health_app.get("/health")
def health():
    last = state["last_contact"]
    healthy = last is not None and time.monotonic() - last < max(60, 5 * settings.grading_poll_seconds)
    body = {"status": "ok" if healthy else "degraded", "service": "grading-worker", "graded": state["graded"],
            "failed": state["failed"], "checks": {"private-api": "ok" if healthy else "unreachable"}}
    return JSONResponse(body, status_code=200 if healthy else 503)
