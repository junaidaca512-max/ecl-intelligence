"""Database access as the signed-in user.

Every request runs in one transaction that switches to the `authenticated` role and carries the
verified JWT claims, so PostgreSQL row level security decides what the user can read or change.
The API holds no credential that bypasses RLS.
"""

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import UUID, uuid4

import asyncpg
from fastapi import Depends, Request

from .auth import CurrentUser, current_user
from .config import get_settings

_pool: asyncpg.Pool | None = None


async def _init_connection(conn: asyncpg.Connection) -> None:
    await conn.set_type_codec("jsonb", encoder=json.dumps, decoder=json.loads, schema="pg_catalog")
    await conn.set_type_codec("json", encoder=json.dumps, decoder=json.loads, schema="pg_catalog")


async def open_pool() -> asyncpg.Pool:
    global _pool
    if _pool is None:
        s = get_settings()
        _pool = await asyncpg.create_pool(
            s.database_url, min_size=s.db_pool_min, max_size=s.db_pool_max, init=_init_connection,
            statement_cache_size=0,
        )
    return _pool


async def close_pool() -> None:
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None


@asynccontextmanager
async def user_transaction(user: CurrentUser, request_id: str) -> AsyncIterator[asyncpg.Connection]:
    pool = await open_pool()
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute(
            "select set_config('request.jwt.claims', $1, true), set_config('app.request_id', $2, true)",
            json.dumps(user.claims),
            request_id,
        )
        await conn.execute("set local role authenticated")
        yield conn


async def db(request: Request, user: CurrentUser = Depends(current_user)) -> AsyncIterator[asyncpg.Connection]:
    request_id = request.headers.get("x-request-id") or str(uuid4())
    request.state.request_id = request_id
    async with user_transaction(user, request_id) as conn:
        yield conn


def row(record: asyncpg.Record | None) -> dict | None:
    return dict(record) if record is not None else None


def rows(records: list[asyncpg.Record]) -> list[dict]:
    return [dict(r) for r in records]


def as_uuid(value: str | UUID) -> UUID:
    return value if isinstance(value, UUID) else UUID(str(value))
