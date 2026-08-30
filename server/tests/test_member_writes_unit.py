"""Unit tests for the member write endpoints (reviews PUT, pairwise submit) — no DB."""

from __future__ import annotations

import httpx
import pytest

from app.deps import get_pool
from app.main import app
from tests.conftest import make_token

MEMBER = "11111111-1111-1111-1111-111111111111"
APP_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
CMP_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"


@pytest.fixture
def client(anon_pool):
    app.dependency_overrides[get_pool] = lambda: anon_pool
    transport = httpx.ASGITransport(app=app)
    yield httpx.AsyncClient(transport=transport, base_url="http://test")
    app.dependency_overrides.clear()


def _review_body(**over) -> dict:
    body = {
        "applicationId": APP_ID,
        "reviewerId": MEMBER,
        "stage": "application",
        "scores": {"resume": 4},
        "noteFields": {"overall": "solid"},
        "submit": True,
    }
    body.update(over)
    return body


# --- reviews ---------------------------------------------------------------------


async def test_review_missing_auth_is_401(client):
    async with client as c:
        resp = await c.put("/api/reviews", json=_review_body())
    assert resp.status_code == 401


async def test_review_malformed_application_id_is_422(client):
    token = make_token(MEMBER)
    async with client as c:
        resp = await c.put(
            "/api/reviews",
            headers={"Authorization": f"Bearer {token}"},
            json=_review_body(applicationId="not-a-uuid"),
        )
    assert resp.status_code == 422


async def test_review_too_many_scores_is_422(client):
    token = make_token(MEMBER)
    async with client as c:
        resp = await c.put(
            "/api/reviews",
            headers={"Authorization": f"Bearer {token}"},
            json=_review_body(scores={f"k{i}": 3 for i in range(51)}),
        )
    assert resp.status_code == 422


async def test_review_out_of_range_score_is_422(client):
    token = make_token(MEMBER)
    async with client as c:
        resp = await c.put(
            "/api/reviews",
            headers={"Authorization": f"Bearer {token}"},
            json=_review_body(scores={"resume": 9}),
        )
    assert resp.status_code == 422


@pytest.mark.parametrize("bad_score", [True, False, 0, 6, -1, 3.5, "five"])
async def test_review_invalid_score_type_or_range_is_422(client, bad_score):
    token = make_token(MEMBER)
    async with client as c:
        resp = await c.put(
            "/api/reviews",
            headers={"Authorization": f"Bearer {token}"},
            json=_review_body(scores={"resume": bad_score}),
        )
    assert resp.status_code == 422


async def test_review_oversized_note_is_422(client):
    token = make_token(MEMBER)
    async with client as c:
        resp = await c.put(
            "/api/reviews",
            headers={"Authorization": f"Bearer {token}"},
            json=_review_body(noteFields={"overall": "x" * 5001}),
        )
    assert resp.status_code == 422


# --- pairwise --------------------------------------------------------------------


async def test_pairwise_missing_auth_is_401(client):
    async with client as c:
        resp = await c.post(
            f"/api/pairwise/comparisons/{CMP_ID}/submit",
            json={"winnerApplicationId": APP_ID, "reasonTags": ["resume"], "notes": ""},
        )
    assert resp.status_code == 401


async def test_pairwise_malformed_comparison_id_is_422(client):
    token = make_token(MEMBER)
    async with client as c:
        resp = await c.post(
            "/api/pairwise/comparisons/not-a-uuid/submit",
            headers={"Authorization": f"Bearer {token}"},
            json={"winnerApplicationId": APP_ID, "reasonTags": ["resume"], "notes": ""},
        )
    assert resp.status_code == 422


async def test_pairwise_malformed_winner_id_is_422(client):
    token = make_token(MEMBER)
    async with client as c:
        resp = await c.post(
            f"/api/pairwise/comparisons/{CMP_ID}/submit",
            headers={"Authorization": f"Bearer {token}"},
            json={"winnerApplicationId": "not-a-uuid", "reasonTags": ["resume"], "notes": ""},
        )
    assert resp.status_code == 422


async def test_pairwise_bad_reason_tag_is_422(client):
    token = make_token(MEMBER)
    async with client as c:
        resp = await c.post(
            f"/api/pairwise/comparisons/{CMP_ID}/submit",
            headers={"Authorization": f"Bearer {token}"},
            json={"winnerApplicationId": APP_ID, "reasonTags": ["bogus"], "notes": ""},
        )
    assert resp.status_code == 422
