"""Integration test fixtures.

These tests run against the LOCAL Supabase stack (supabase start) with the real Auth service,
real JWTs (including TOTP multi-factor sessions), real Storage and the real database policies.
Nothing is mocked. The Auth admin key is used here only to create test users.
"""

import base64
import hashlib
import hmac
import os
import struct
import time
import uuid
from dataclasses import dataclass

import httpx
import pytest
import pytest_asyncio

SUPABASE_URL = os.environ.get("ECL_SUPABASE_URL", "http://127.0.0.1:54321")
PUBLISHABLE = os.environ.get("ECL_SUPABASE_PUBLISHABLE_KEY", "")
SECRET = os.environ.get("ECL_SUPABASE_SECRET_KEY", "")
RUN = uuid.uuid4().hex[:8]
PASSWORD = "Test-Passw0rd!-" + RUN


def totp(secret_b32: str, at: float | None = None) -> str:
    """RFC 6238 TOTP (SHA-1, 30 s, 6 digits), implemented here so tests need no extra package."""
    key = base64.b32decode(secret_b32.upper() + "=" * (-len(secret_b32) % 8))
    counter = int((at or time.time()) // 30)
    mac = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = mac[-1] & 0x0F
    code = (struct.unpack(">I", mac[offset:offset + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{code:06d}"


@dataclass
class TestUser:
    key: str
    email: str
    id: str
    token: str          # aal1 session
    mfa_token: str = ""  # aal2 session, when enrolled

    def h(self, mfa: bool = False) -> dict:
        return {"Authorization": f"Bearer {self.mfa_token if mfa else self.token}"}


def _auth(path: str, **kw) -> httpx.Response:
    return httpx.request(kw.pop("method", "POST"), f"{SUPABASE_URL}/auth/v1{path}", timeout=20, **kw)


def create_user(key: str) -> TestUser:
    if not (PUBLISHABLE and SECRET):
        pytest.skip("Local Supabase keys not set (ECL_SUPABASE_PUBLISHABLE_KEY / ECL_SUPABASE_SECRET_KEY)")
    email = f"{key}-{RUN}@example.com"
    r = _auth("/admin/users", headers={"apikey": SECRET, "Authorization": f"Bearer {SECRET}"},
              json={"email": email, "password": PASSWORD, "email_confirm": True})
    r.raise_for_status()
    uid = r.json()["id"]
    s = _auth("/token", params={"grant_type": "password"}, headers={"apikey": PUBLISHABLE},
              json={"email": email, "password": PASSWORD})
    s.raise_for_status()
    return TestUser(key=key, email=email, id=uid, token=s.json()["access_token"])


def enrol_mfa(u: TestUser) -> None:
    h = {"apikey": PUBLISHABLE, "Authorization": f"Bearer {u.token}"}
    f = _auth("/factors", headers=h, json={"factor_type": "totp", "friendly_name": f"test-{u.key}"})
    f.raise_for_status()
    factor = f.json()
    secret = factor["totp"]["secret"]
    c = _auth(f"/factors/{factor['id']}/challenge", headers=h)
    c.raise_for_status()
    v = _auth(f"/factors/{factor['id']}/verify", headers=h,
              json={"challenge_id": c.json()["id"], "code": totp(secret)})
    v.raise_for_status()
    u.mfa_token = v.json()["access_token"]


@pytest.fixture(scope="session")
def users() -> dict[str, TestUser]:
    keys = ["admin", "manager", "preparer", "reviewer", "approver", "auditor", "viewer", "other", "outsider"]
    us = {k: create_user(k) for k in keys}
    for k in ("admin", "approver", "outsider"):
        enrol_mfa(us[k])
    return us


@pytest_asyncio.fixture(scope="session")
async def api():
    from ecl_api.db import close_pool
    from ecl_api.main import app

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as client:
        yield client
    await close_pool()
