from unittest.mock import AsyncMock

import httpx
import pytest

from app.deps import get_pool
from app.main import app
from tests.conftest import make_token

pytestmark = pytest.mark.asyncio


class MockTransaction:
    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        pass


class MockConnection:
    def __init__(self):
        self.role_check_return = True
        self.query_return = {}
        self.fetchval = AsyncMock(side_effect=self._mock_fetchval)
        self.fetchrow = AsyncMock()
        self.execute = AsyncMock()
        self.execute.return_value = "SET"

    async def _mock_fetchval(self, query, *args, **kwargs):
        if "current_role_is" in query:
            return self.role_check_return
        import json
        return json.dumps(self.query_return)

    def transaction(self):
        return MockTransaction()


class MockPoolAcquire:
    def __init__(self, conn):
        self.conn = conn

    async def __aenter__(self):
        return self.conn

    async def __aexit__(self, exc_type, exc, tb):
        pass


class MockPool:
    def __init__(self, conn):
        self.conn = conn

    def acquire(self):
        return MockPoolAcquire(self.conn)


@pytest.fixture
def override_pool():
    conn = MockConnection()
    pool = MockPool(conn)
    app.dependency_overrides[get_pool] = lambda: pool
    yield conn
    app.dependency_overrides.clear()


@pytest.fixture
def client(override_pool):
    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(transport=transport, base_url="http://test")


@pytest.fixture
def admin_token():
    return make_token("11111111-1111-1111-1111-111111111111")


@pytest.fixture
def member_token():
    return make_token("22222222-2222-2222-2222-222222222222")


async def test_generate_groups(client: httpx.AsyncClient, override_pool, admin_token: str):
    override_pool.query_return = {
        "groups_created": 3,
        "applicants_assigned": 15,
    }

    response = await client.post(
        "/groups/generate",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={
            "cycleId": "00000000-0000-0000-0000-000000000001",
            "stage": "coffee_chat",
            "size": 5,
        },
    )

    assert response.status_code == 200
    assert response.json() == {
        "groups_created": 3,
        "applicants_assigned": 15,
    }


async def test_claim_group(client: httpx.AsyncClient, override_pool, member_token: str):
    override_pool.query_return = {
        "group_id": "00000000-0000-0000-0000-000000000002",
        "stage": "group_showcase",
        "assignments_created": 5,
    }

    response = await client.post(
        "/groups/claim",
        headers={"Authorization": f"Bearer {member_token}"},
        json={
            "groupId": "00000000-0000-0000-0000-000000000002",
        },
    )

    assert response.status_code == 200


async def test_reset_groups(client: httpx.AsyncClient, override_pool, admin_token: str):
    override_pool.query_return = {
        "groups_removed": 3,
    }

    response = await client.post(
        "/groups/reset",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={
            "cycleId": "00000000-0000-0000-0000-000000000001",
            "stage": "coffee_chat",
        },
    )

    assert response.status_code == 200


async def test_generate_groups_member_forbidden(
    client: httpx.AsyncClient, override_pool, member_token: str
):
    override_pool.role_check_return = False

    response = await client.post(
        "/groups/generate",
        headers={"Authorization": f"Bearer {member_token}"},
        json={
            "cycleId": "00000000-0000-0000-0000-000000000001",
            "stage": "coffee_chat",
            "size": 5,
        },
    )

    assert response.status_code == 403
