"""Signed-in user, profile, organisations and members."""

from typing import Literal
from uuid import UUID

import asyncpg
import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, EmailStr, Field

from ..auth import CurrentUser, current_user, require_mfa
from ..config import Settings, get_settings
from ..db import db, row, rows

router = APIRouter(tags=["organisations"])

TenantKind = Literal["corporate", "bank_fi", "audit_firm", "advisory_firm"]


class ProfileIn(BaseModel):
    full_name: str = Field(min_length=1, max_length=200)
    job_title: str | None = Field(default=None, max_length=200)


class OrganisationIn(BaseModel):
    name: str = Field(min_length=2, max_length=200)
    kind: TenantKind


class OrganisationPatch(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=200)
    admins_see_all_clients: bool | None = None
    min_distinct_signoffs: Literal[2, 3] | None = None


class InvitationIn(BaseModel):
    email: EmailStr
    full_name: str = Field(min_length=1, max_length=200)
    role: Literal["org_admin", "member"] = "member"


class MemberPatch(BaseModel):
    role: Literal["org_admin", "member"]
    status: Literal["active", "archived"]


@router.get("/me")
async def me(conn: asyncpg.Connection = Depends(db), user: CurrentUser = Depends(current_user)):
    profile = row(await conn.fetchrow("select full_name, job_title from app.profiles where user_id = auth.uid()"))
    memberships = rows(await conn.fetch(
        """select t.id as tenant_id, t.name as tenant_name, t.kind, m.role, m.status,
                  t.admins_see_all_clients, t.min_distinct_signoffs
             from app.tenant_memberships m join app.tenants t on t.id = m.tenant_id
            where m.user_id = auth.uid() and m.status = 'active'
            order by t.name"""))
    engagements = rows(await conn.fetch(
        """select e.id as engagement_id, e.name as engagement_name, e.client_id, c.name as client_name,
                  e.tenant_id, array_agg(em.role::text order by em.role) as roles
             from app.engagement_members em
             join app.engagements e on e.id = em.engagement_id
             join app.clients c on c.id = e.client_id
            where em.user_id = auth.uid() and em.removed_at is null and e.status = 'active'
            group by e.id, e.name, e.client_id, c.name, e.tenant_id
            order by c.name, e.name"""))
    return {
        "id": str(user.id),
        "email": user.email,
        "aal": user.aal,
        "mfa": user.mfa,
        "profile": profile,
        "memberships": memberships,
        "engagements": engagements,
    }


@router.put("/me/profile")
async def put_profile(body: ProfileIn, conn: asyncpg.Connection = Depends(db)):
    return row(await conn.fetchrow(
        """insert into app.profiles (user_id, full_name, job_title) values (auth.uid(), $1, $2)
           on conflict (user_id) do update set full_name = excluded.full_name, job_title = excluded.job_title
           returning user_id, full_name, job_title""",
        body.full_name.strip(), body.job_title))


@router.post("/organisations", status_code=201)
async def create_organisation(body: OrganisationIn, conn: asyncpg.Connection = Depends(db),
                              _: CurrentUser = Depends(require_mfa)):
    tenant_id = await conn.fetchval("select app.create_organisation($1, $2::app.tenant_kind)", body.name, body.kind)
    return {"id": str(tenant_id)}


@router.get("/organisations/{tenant_id}")
async def get_organisation(tenant_id: UUID, conn: asyncpg.Connection = Depends(db)):
    t = row(await conn.fetchrow("select * from app.tenants where id = $1", tenant_id))
    if t is None:
        raise HTTPException(404, "Organisation not found")
    t["is_admin"] = await conn.fetchval("select private.is_tenant_admin($1)", tenant_id)
    return t


@router.patch("/organisations/{tenant_id}")
async def patch_organisation(tenant_id: UUID, body: OrganisationPatch, conn: asyncpg.Connection = Depends(db),
                             _: CurrentUser = Depends(require_mfa)):
    changes = body.model_dump(exclude_none=True)
    if not changes:
        raise HTTPException(422, "Nothing to change")
    # Column names come from the OrganisationPatch model only; values are bound parameters.
    sets = ", ".join(f"{c} = ${i + 2}" for i, c in enumerate(changes))
    sql = f"update app.tenants set {sets} where id = $1 returning *"  # noqa: S608 - model-defined columns only
    updated = await conn.fetchrow(sql, tenant_id, *changes.values())
    if updated is None:
        raise HTTPException(403, "Only organisation admins can change settings")
    return dict(updated)


@router.get("/organisations/{tenant_id}/members")
async def members(tenant_id: UUID, conn: asyncpg.Connection = Depends(db), _: CurrentUser = Depends(require_mfa)):
    return rows(await conn.fetch("select * from app.member_directory($1)", tenant_id))


@router.get("/organisations/{tenant_id}/colleagues")
async def colleagues(tenant_id: UUID, conn: asyncpg.Connection = Depends(db)):
    return rows(await conn.fetch("select * from app.colleagues($1)", tenant_id))


@router.post("/organisations/{tenant_id}/invitations", status_code=201)
async def invite(tenant_id: UUID, body: InvitationIn, conn: asyncpg.Connection = Depends(db),
                 _: CurrentUser = Depends(require_mfa), settings: Settings = Depends(get_settings)):
    # Authorise first, as the caller, inside RLS. Only then use the Auth admin endpoint.
    if not await conn.fetchval("select private.is_tenant_admin($1)", tenant_id):
        raise HTTPException(403, "Only organisation admins can invite members")
    invited = False
    if not await conn.fetchval("select app.user_exists($1, $2)", tenant_id, body.email):
        if not settings.supabase_secret_key:
            raise HTTPException(503, "Invitations are not configured on this server")
        async with httpx.AsyncClient(timeout=15) as client:
            resp = await client.post(
                f"{settings.supabase_url}/auth/v1/invite",
                params={"redirect_to": settings.invite_redirect_url},
                headers={"apikey": settings.supabase_secret_key,
                         "Authorization": f"Bearer {settings.supabase_secret_key}"},
                json={"email": body.email, "data": {"full_name": body.full_name}},
            )
        if resp.status_code >= 400:
            raise HTTPException(502, "The invitation e-mail could not be sent")
        invited = True
    user_id = await conn.fetchval("select app.add_tenant_member($1, $2, $3::app.tenant_role)",
                                  tenant_id, body.email, body.role)
    return {"user_id": str(user_id), "invitation_sent": invited}


@router.patch("/organisations/{tenant_id}/members/{user_id}")
async def patch_member(tenant_id: UUID, user_id: UUID, body: MemberPatch, conn: asyncpg.Connection = Depends(db),
                       _: CurrentUser = Depends(require_mfa)):
    await conn.execute("select app.set_member_role($1, $2, $3::app.tenant_role, $4::app.record_status)",
                       tenant_id, user_id, body.role, body.status)
    return {"ok": True}
