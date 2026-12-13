"""Audit log viewing and export, and the home dashboard."""

import csv
import io
import json
from datetime import date, timedelta
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response

from ..db import db, rows

router = APIRouter(tags=["audit"])

_AUDIT_SQL = """
  select a.id, a.at, a.action, a.table_name, a.row_id, a.tenant_id, a.client_id, a.before, a.after,
         a.request_id, coalesce(p.full_name, case when a.actor_id is null then 'system' else 'unknown' end) as actor_name,
         c.name as client_name
    from app.audit_log a
    left join app.profiles p on p.user_id = a.actor_id
    left join app.clients c on c.id = a.client_id
   where a.tenant_id = $1
     and ($2::uuid is null or a.client_id = $2)
     and ($3::text is null or a.table_name = $3)
     and ($4::text is null or a.action = $4)
     and ($5::date is null or a.at >= $5)
     and ($6::date is null or a.at < $6)
   order by a.id desc
"""


async def _query(conn, tenant_id, client_id, table, action, date_from, date_to, limit, offset):
    to_exclusive = date_to + timedelta(days=1) if date_to else None
    return rows(await conn.fetch(_AUDIT_SQL + " limit $7 offset $8", tenant_id, client_id, table, action,
                                 date_from, to_exclusive, limit, offset))


@router.get("/audit")
async def audit(tenant_id: UUID, client_id: UUID | None = None, table: str | None = None,
                action: str | None = None, date_from: date | None = None, date_to: date | None = None,
                limit: int = Query(100, ge=1, le=1000), offset: int = Query(0, ge=0),
                conn: asyncpg.Connection = Depends(db)):
    return await _query(conn, tenant_id, client_id, table, action, date_from, date_to, limit, offset)


@router.get("/audit/export.csv")
async def audit_export(tenant_id: UUID, client_id: UUID | None = None, table: str | None = None,
                       action: str | None = None, date_from: date | None = None, date_to: date | None = None,
                       conn: asyncpg.Connection = Depends(db)):
    data = await _query(conn, tenant_id, client_id, table, action, date_from, date_to, 50000, 0)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["id", "at_utc", "actor", "action", "table", "row_id", "client", "request_id", "before", "after"])
    for r in data:
        w.writerow([r["id"], r["at"].isoformat(), r["actor_name"], r["action"], r["table_name"], r["row_id"],
                    r["client_name"], r["request_id"],
                    json.dumps(r["before"], default=str) if r["before"] else "",
                    json.dumps(r["after"], default=str) if r["after"] else ""])
    await conn.execute("select app.log_event('AUDIT_EXPORT', $1, $2, $3)", tenant_id, client_id,
                       {"rows": len(data), "table": table, "action": action,
                        "from": str(date_from) if date_from else None, "to": str(date_to) if date_to else None})
    return Response(buf.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="audit-log.csv"'})


@router.get("/dashboard")
async def dashboard(tenant_id: UUID, conn: asyncpg.Connection = Depends(db)):
    if not await conn.fetchval("select private.is_tenant_member($1)", tenant_id):
        raise HTTPException(403, "Not a member of this organisation")
    periods = rows(await conn.fetch(
        """select p.status, count(*) as n from app.reporting_periods p where p.tenant_id = $1 group by p.status""",
        tenant_id))
    recent_periods = rows(await conn.fetch(
        """select p.id, p.label, p.status, p.reporting_date, en.legal_name as entity_name, c.name as client_name
             from app.reporting_periods p join app.entities en on en.id = p.entity_id
             join app.clients c on c.id = p.client_id
            where p.tenant_id = $1 order by p.created_at desc limit 8""", tenant_id))
    clients = await conn.fetchval(
        "select count(*) from app.clients c where c.tenant_id = $1 and c.status = 'active'"
        " and private.has_client_access(c.id)",
        tenant_id)
    return {"period_status": periods, "recent_periods": recent_periods, "accessible_clients": clients}
