"""Clients, entities and engagements."""

from datetime import date
from typing import Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator

from ..db import db, row, rows

router = APIRouter(tags=["clients"])

Environment = Literal["corporate", "banking"]
EngagementType = Literal["internal_ecl", "external_audit", "internal_audit", "advisory"]
EngagementRole = Literal["manager", "preparer", "reviewer", "approver", "model_validator",
                         "auditor_readonly", "client_viewer"]


class ClientIn(BaseModel):
    tenant_id: UUID
    name: str = Field(min_length=1, max_length=200)
    environments: list[Environment] = Field(default_factory=lambda: ["corporate"], min_length=1)


class ClientPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    environments: list[Environment] | None = Field(default=None, min_length=1)
    status: Literal["active", "archived"] | None = None


class EntityIn(BaseModel):
    legal_name: str = Field(min_length=1, max_length=300)
    registration_id: str | None = Field(default=None, max_length=100)
    jurisdiction: str = Field(pattern=r"^[A-Z]{2}$")
    functional_currency: str = Field(pattern=r"^[A-Z]{3}$")
    fiscal_year_end_month: int = Field(ge=1, le=12)
    parent_entity_id: UUID | None = None


class EntityPatch(BaseModel):
    legal_name: str | None = Field(default=None, min_length=1, max_length=300)
    registration_id: str | None = Field(default=None, max_length=100)
    jurisdiction: str | None = Field(default=None, pattern=r"^[A-Z]{2}$")
    functional_currency: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")
    fiscal_year_end_month: int | None = Field(default=None, ge=1, le=12)
    parent_entity_id: UUID | None = None
    status: Literal["active", "archived"] | None = None


class EngagementIn(BaseModel):
    client_id: UUID
    name: str = Field(min_length=1, max_length=200)
    type: EngagementType
    environment: Environment
    starts_on: date | None = None
    ends_on: date | None = None

    @model_validator(mode="after")
    def _dates(self):
        if self.starts_on and self.ends_on and self.ends_on < self.starts_on:
            raise ValueError("End date must be on or after the start date")
        return self


class EngagementPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    starts_on: date | None = None
    ends_on: date | None = None
    status: Literal["active", "archived"] | None = None


class MemberIn(BaseModel):
    user_id: UUID
    role: EngagementRole


_UPDATABLE = {
    "clients": {"name", "environments", "status"},
    "entities": {"legal_name", "registration_id", "jurisdiction", "functional_currency", "fiscal_year_end_month",
                 "parent_entity_id", "status"},
    "engagements": {"name", "starts_on", "ends_on", "status"},
}


def _update_sql(table: str, changes: dict) -> str:
    """Build an UPDATE from an allow-listed table and columns; all values are bound parameters."""
    allowed = _UPDATABLE[table]
    if not set(changes) <= allowed:
        raise HTTPException(422, "Unknown field")
    sets = ", ".join(f"{c} = ${i + 2}" for i, c in enumerate(changes))
    return f"update app.{table} set {sets} where id = $1 returning *"  # noqa: S608 - allow-listed identifiers only


# ---------------------------------------------------------------- clients
@router.get("/clients")
async def list_clients(tenant_id: UUID, conn: asyncpg.Connection = Depends(db)):
    return rows(await conn.fetch(
        """select c.*, private.has_client_access(c.id) as has_access,
                  (select count(*) from app.entities e where e.client_id = c.id and e.status = 'active') as entity_count,
                  (select count(*) from app.engagements g
                    where g.client_id = c.id and g.status = 'active') as engagement_count
             from app.clients c where c.tenant_id = $1 order by c.status, c.name""", tenant_id))


@router.post("/clients", status_code=201)
async def create_client(body: ClientIn, conn: asyncpg.Connection = Depends(db)):
    return row(await conn.fetchrow(
        """insert into app.clients (tenant_id, name, environments, created_by)
           values ($1, $2, $3::app.environment_kind[], auth.uid()) returning *""",
        body.tenant_id, body.name.strip(), body.environments))


@router.get("/clients/{client_id}")
async def get_client(client_id: UUID, conn: asyncpg.Connection = Depends(db)):
    client = row(await conn.fetchrow("select * from app.clients where id = $1", client_id))
    if client is None:
        raise HTTPException(404, "Client not found")
    client["has_access"] = await conn.fetchval("select private.has_client_access($1)", client_id)
    client["can_manage"] = await conn.fetchval(
        "select private.is_tenant_admin($1) or private.is_client_manager($2)", client["tenant_id"], client_id)
    client["entities"] = rows(await conn.fetch(
        "select * from app.entities where client_id = $1 order by status, legal_name", client_id))
    client["engagements"] = rows(await conn.fetch(
        "select * from app.engagements where client_id = $1 order by status, name", client_id))
    return client


@router.patch("/clients/{client_id}")
async def patch_client(client_id: UUID, body: ClientPatch, conn: asyncpg.Connection = Depends(db)):
    changes = body.model_dump(exclude_none=True)
    if not changes:
        raise HTTPException(422, "Nothing to change")
    sql = _update_sql("clients", changes)
    if "environments" in changes:
        idx = list(changes).index("environments") + 2
        sql = sql.replace(f"environments = ${idx}", f"environments = ${idx}::app.environment_kind[]")
    if "status" in changes:
        idx = list(changes).index("status") + 2
        sql = sql.replace(f"status = ${idx}", f"status = ${idx}::app.record_status")
    updated = await conn.fetchrow(sql, client_id, *changes.values())
    if updated is None:
        raise HTTPException(403, "Only organisation admins can change client details")
    return dict(updated)


# ---------------------------------------------------------------- entities
@router.post("/clients/{client_id}/entities", status_code=201)
async def create_entity(client_id: UUID, body: EntityIn, conn: asyncpg.Connection = Depends(db)):
    tenant_id = await conn.fetchval("select tenant_id from app.clients where id = $1", client_id)
    if tenant_id is None:
        raise HTTPException(404, "Client not found")
    return row(await conn.fetchrow(
        """insert into app.entities (tenant_id, client_id, parent_entity_id, legal_name, registration_id,
                                     jurisdiction, functional_currency, fiscal_year_end_month)
           values ($1, $2, $3, $4, $5, $6, $7, $8) returning *""",
        tenant_id, client_id, body.parent_entity_id, body.legal_name.strip(), body.registration_id,
        body.jurisdiction, body.functional_currency, body.fiscal_year_end_month))


@router.patch("/entities/{entity_id}")
async def patch_entity(entity_id: UUID, body: EntityPatch, conn: asyncpg.Connection = Depends(db)):
    changes = body.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(422, "Nothing to change")
    sql = _update_sql("entities", changes)
    if "status" in changes:
        idx = list(changes).index("status") + 2
        sql = sql.replace(f"status = ${idx}", f"status = ${idx}::app.record_status")
    updated = await conn.fetchrow(sql, entity_id, *changes.values())
    if updated is None:
        raise HTTPException(403, "Only organisation admins or engagement managers can change entities")
    return dict(updated)


# ---------------------------------------------------------------- engagements
@router.get("/engagements")
async def list_engagements(client_id: UUID, conn: asyncpg.Connection = Depends(db)):
    return rows(await conn.fetch("select * from app.engagements where client_id = $1 order by status, name",
                                 client_id))


@router.post("/engagements", status_code=201)
async def create_engagement(body: EngagementIn, conn: asyncpg.Connection = Depends(db)):
    tenant_id = await conn.fetchval("select tenant_id from app.clients where id = $1", body.client_id)
    if tenant_id is None:
        raise HTTPException(404, "Client not found")
    return row(await conn.fetchrow(
        """insert into app.engagements (tenant_id, client_id, name, type, environment, starts_on, ends_on, created_by)
           values ($1, $2, $3, $4::app.engagement_type, $5::app.environment_kind, $6, $7, auth.uid()) returning *""",
        tenant_id, body.client_id, body.name.strip(), body.type, body.environment, body.starts_on, body.ends_on))


@router.get("/engagements/{engagement_id}")
async def get_engagement(engagement_id: UUID, conn: asyncpg.Connection = Depends(db)):
    e = row(await conn.fetchrow(
        """select e.*, c.name as client_name from app.engagements e join app.clients c on c.id = e.client_id
            where e.id = $1""", engagement_id))
    if e is None:
        raise HTTPException(404, "Engagement not found")
    e["my_roles"] = [r["role"] for r in await conn.fetch(
        """select role::text from app.engagement_members
            where engagement_id = $1 and user_id = auth.uid() and removed_at is null""", engagement_id)]
    e["can_manage"] = await conn.fetchval(
        "select private.is_tenant_admin($1) or private.has_engagement_role($2, '{manager}')",
        e["tenant_id"], engagement_id)
    e["members"] = rows(await conn.fetch(
        """select em.user_id, em.role, em.added_at, em.removed_at,
                  coalesce(p.full_name, '(profile not completed)') as full_name, p.job_title
             from app.engagement_members em left join app.profiles p on p.user_id = em.user_id
            where em.engagement_id = $1 order by em.removed_at nulls first, em.role, p.full_name""",
        engagement_id))
    e["periods"] = rows(await conn.fetch(
        """select p.*, en.legal_name as entity_name from app.reporting_periods p
             join app.entities en on en.id = p.entity_id
            where p.engagement_id = $1 order by p.reporting_date desc""", engagement_id))
    return e


@router.patch("/engagements/{engagement_id}")
async def patch_engagement(engagement_id: UUID, body: EngagementPatch, conn: asyncpg.Connection = Depends(db)):
    changes = body.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(422, "Nothing to change")
    sql = _update_sql("engagements", changes)
    if "status" in changes:
        idx = list(changes).index("status") + 2
        sql = sql.replace(f"status = ${idx}", f"status = ${idx}::app.record_status")
    updated = await conn.fetchrow(sql, engagement_id, *changes.values())
    if updated is None:
        raise HTTPException(403, "Only organisation admins or the engagement manager can change it")
    return dict(updated)


@router.post("/engagements/{engagement_id}/members", status_code=201)
async def add_member(engagement_id: UUID, body: MemberIn, conn: asyncpg.Connection = Depends(db)):
    e = await conn.fetchrow("select client_id, tenant_id from app.engagements where id = $1", engagement_id)
    if e is None:
        raise HTTPException(404, "Engagement not found")
    return row(await conn.fetchrow(
        """insert into app.engagement_members (engagement_id, client_id, tenant_id, user_id, role, added_by)
           values ($1, $2, $3, $4, $5::app.engagement_role, auth.uid())
           on conflict (engagement_id, user_id, role)
           do update set removed_at = null, added_by = auth.uid(), added_at = now()
           returning *""",
        engagement_id, e["client_id"], e["tenant_id"], body.user_id, body.role))


@router.delete("/engagements/{engagement_id}/members/{user_id}/{role}")
async def remove_member(engagement_id: UUID, user_id: UUID, role: EngagementRole,
                        conn: asyncpg.Connection = Depends(db)):
    updated = await conn.fetchrow(
        """update app.engagement_members set removed_at = now()
            where engagement_id = $1 and user_id = $2 and role = $3::app.engagement_role and removed_at is null
            returning user_id""", engagement_id, user_id, role)
    if updated is None:
        raise HTTPException(404, "Active team member not found, or you cannot change this team")
    return {"ok": True}
