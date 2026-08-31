import uuid

import httpx
import pytest

from app.deps import get_pool
from app.main import app
from tests.conftest import make_token

ADMIN = "44444444-4444-4444-4444-444444444444"


@pytest.fixture
def client(anon_pool):
    app.dependency_overrides[get_pool] = lambda: anon_pool
    transport = httpx.ASGITransport(app=app)
    yield httpx.AsyncClient(transport=transport, base_url="http://test")
    app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_advance_candidates_requires_auth(client: httpx.AsyncClient):
    app_id = str(uuid.uuid4())
    res = await client.post(
        "/api/deliberation/advance", json={"appIds": [app_id], "targetStage": "coffee_chat"}
    )
    assert res.status_code == 401


@pytest.mark.asyncio
async def test_set_candidate_status_requires_auth(client: httpx.AsyncClient):
    app_id = str(uuid.uuid4())
    res = await client.post(
        "/api/deliberation/status", json={"appIds": [app_id], "status": "accepted"}
    )
    assert res.status_code == 401


@pytest.mark.asyncio
async def test_reset_candidate_status_requires_auth(client: httpx.AsyncClient):
    app_id = str(uuid.uuid4())
    res = await client.post(
        "/api/deliberation/reset", json={"appId": app_id, "stage": "coffee_chat"}
    )
    assert res.status_code == 401


@pytest.mark.asyncio
async def test_advance_candidates_invalid_payload(client: httpx.AsyncClient):
    token = make_token(ADMIN)
    res = await client.post(
        "/api/deliberation/advance",
        json={"appIds": ["not-uuid"], "targetStage": "invalid_stage"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert res.status_code == 422
