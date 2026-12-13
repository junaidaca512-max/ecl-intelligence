"""Evidence files: upload to private storage as the user, register with a server-computed SHA-256,
download with integrity check."""

import hashlib
import re
from typing import Literal
from urllib.parse import quote
from uuid import UUID, uuid4

import asyncpg
import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response

from ..auth import CurrentUser, current_user
from ..config import Settings, get_settings
from ..db import db, row, rows

router = APIRouter(tags=["evidence"])

_SAFE = re.compile(r"[^A-Za-z0-9._-]+")


def safe_filename(name: str) -> str:
    base = _SAFE.sub("_", name.strip())[:120].strip("._") or "file"
    return base


@router.get("/evidence")
async def list_evidence(client_id: UUID | None = None, engagement_id: UUID | None = None,
                        period_id: UUID | None = None, conn: asyncpg.Connection = Depends(db)):
    if client_id is None and engagement_id is None and period_id is None:
        raise HTTPException(422, "Give a client, engagement or period")
    return rows(await conn.fetch(
        """select f.id, f.client_id, f.engagement_id, f.period_id, f.original_filename, f.content_type, f.sha256,
                  f.size_bytes, f.purpose, f.description, f.uploaded_at,
                  coalesce(p.full_name, 'unknown') as uploaded_by_name, per.label as period_label
             from app.evidence_files f
             left join app.profiles p on p.user_id = f.uploaded_by
             left join app.reporting_periods per on per.id = f.period_id
            where ($1::uuid is null or f.client_id = $1) and ($2::uuid is null or f.engagement_id = $2)
              and ($3::uuid is null or f.period_id = $3)
            order by f.uploaded_at desc""", client_id, engagement_id, period_id))


@router.post("/evidence", status_code=201)
async def upload_evidence(
    engagement_id: UUID = Form(...),
    purpose: Literal["source_upload", "report", "evidence"] = Form("evidence"),
    period_id: UUID | None = Form(None),
    description: str | None = Form(None, max_length=2000),
    file: UploadFile = File(...),
    conn: asyncpg.Connection = Depends(db),
    user: CurrentUser = Depends(current_user),
    settings: Settings = Depends(get_settings),
):
    eng = await conn.fetchrow("select tenant_id, client_id from app.engagements where id = $1", engagement_id)
    if eng is None:
        raise HTTPException(404, "Engagement not found")
    data = await file.read(settings.max_upload_bytes + 1)
    if len(data) > settings.max_upload_bytes:
        raise HTTPException(413, "File is larger than the 50 MB limit")
    if not data:
        raise HTTPException(422, "The file is empty")
    digest = hashlib.sha256(data).hexdigest()
    filename = file.filename or "file"
    path = f"{eng['tenant_id']}/{eng['client_id']}/evidence/{uuid4()}/{safe_filename(filename)}"
    content_type = file.content_type or "application/octet-stream"
    # Upload AS THE USER: storage policies decide whether this user may write to this client's path.
    async with httpx.AsyncClient(timeout=60) as client:
        resp = await client.post(
            f"{settings.supabase_url}/storage/v1/object/{settings.storage_bucket}/{quote(path)}",
            headers={"Authorization": f"Bearer {user.access_token}", "apikey": settings.supabase_publishable_key,
                     "Content-Type": content_type, "x-upsert": "false"},
            content=data,
        )
    if resp.status_code in (401, 403) or (resp.status_code == 400 and "row-level security" in resp.text):
        raise HTTPException(403, "You cannot upload files for this client")
    if resp.status_code >= 400:
        raise HTTPException(502, "The file could not be stored")
    evidence_id = await conn.fetchval(
        "select app.register_evidence($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        engagement_id, period_id, path, filename[:255], content_type, digest, len(data), purpose, description)
    return {"id": str(evidence_id), "sha256": digest, "size_bytes": len(data)}


@router.get("/evidence/{evidence_id}/download")
async def download_evidence(evidence_id: UUID, conn: asyncpg.Connection = Depends(db),
                            user: CurrentUser = Depends(current_user), settings: Settings = Depends(get_settings)):
    f = row(await conn.fetchrow("select * from app.evidence_files where id = $1", evidence_id))
    if f is None:
        raise HTTPException(404, "File not found")
    async with httpx.AsyncClient(timeout=60) as client:
        resp = await client.get(
            f"{settings.supabase_url}/storage/v1/object/authenticated/{f['storage_bucket']}/{quote(f['storage_path'])}",
            headers={"Authorization": f"Bearer {user.access_token}", "apikey": settings.supabase_publishable_key},
        )
    if resp.status_code in (400, 401, 403, 404):
        raise HTTPException(404, "File not found")
    if resp.status_code >= 400:
        raise HTTPException(502, "The file could not be retrieved")
    actual = hashlib.sha256(resp.content).hexdigest()
    if actual != f["sha256"]:
        await conn.execute("select app.log_event('INTEGRITY_FAILURE', $1, $2, $3)", f["tenant_id"], f["client_id"],
                           {"evidence_id": str(evidence_id), "expected": f["sha256"], "actual": actual})
        raise HTTPException(409, "Integrity check failed: the stored file does not match its recorded hash")
    await conn.execute("select app.log_event('EVIDENCE_DOWNLOAD', $1, $2, $3)", f["tenant_id"], f["client_id"],
                       {"evidence_id": str(evidence_id), "sha256": actual})
    disposition = f"attachment; filename*=UTF-8''{quote(f['original_filename'])}"
    return Response(resp.content, media_type=f["content_type"] or "application/octet-stream",
                    headers={"Content-Disposition": disposition, "X-Content-SHA256": actual})
