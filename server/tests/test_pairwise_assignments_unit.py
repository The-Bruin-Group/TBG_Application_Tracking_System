import httpx
import pytest

from app.deps import get_pool
from app.main import app
from tests.conftest import make_token

ADMIN = "11111111-1111-1111-1111-111111111111"


@pytest.fixture
def client(anon_pool):
    app.dependency_overrides[get_pool] = lambda: anon_pool
    transport = httpx.ASGITransport(app=app)
    yield httpx.AsyncClient(transport=transport, base_url="http://test")
    app.dependency_overrides.clear()


async def test_bulk_insert_assignments_missing_auth_is_401(client):
    async with client as c:
        resp = await c.post("/api/pairwise/assignments", json={"assignments": []})
    assert resp.status_code == 401


async def test_bulk_insert_assignments_malformed_payload_is_422(client):
    token = make_token(ADMIN)
    async with client as c:
        resp = await c.post(
            "/api/pairwise/assignments",
            headers={"Authorization": f"Bearer {token}"},
            json={"assignments": [{"pool": "not-a-valid-pool"}]},
        )
    assert resp.status_code == 422
