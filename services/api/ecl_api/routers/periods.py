"""Reporting periods and the standards register."""

from datetime import date
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator

from ..db import db, row, rows

router = APIRouter(tags=["periods"])


class PeriodIn(BaseModel):
    engagement_id: UUID
    entity_id: UUID
    label: str = Field(min_length=1, max_length=50)
    period_start: date
    reporting_date: date
    standards_version_id: UUID
    comparative_period_id: UUID | None = None

    @model_validator(mode="after")
    def _dates(self):
        if self.reporting_date < self.period_start:
            raise ValueError("The reporting date must be on or after the period start")
        return self


class PeriodPatch(BaseModel):
    label: str = Field(min_length=1, max_length=50)
    period_start: date
    reporting_date: date
    comparative_period_id: UUID | None = None

    @model_validator(mode="after")
    def _dates(self):
        if self.reporting_date < self.period_start:
            raise ValueError("The reporting date must be on or after the period start")
        return self


@router.get("/standards")
async def standards(conn: asyncpg.Connection = Depends(db)):
    versions = rows(await conn.fetch("select * from app.standards_versions order by framework, effective_from desc"))
    refs = rows(await conn.fetch(
        """select r.*, p.full_name as verified_by_name from app.standard_references r
             left join app.profiles p on p.user_id = r.verified_by
            order by r.standard, r.paragraph"""))
    for v in versions:
        v["references"] = [r for r in refs if r["standards_version_id"] == v["id"]]
    return versions


@router.get("/periods")
async def list_periods(client_id: UUID | None = None, engagement_id: UUID | None = None,
                       conn: asyncpg.Connection = Depends(db)):
    if client_id is None and engagement_id is None:
        raise HTTPException(422, "Give a client or an engagement")
    return rows(await conn.fetch(
        """select p.*, en.legal_name as entity_name, g.name as engagement_name, s.version_label as standards_label,
                  (select r.status from app.review_items r where r.object_id = p.id
                    order by r.created_at desc limit 1) as latest_review_status
             from app.reporting_periods p
             join app.entities en on en.id = p.entity_id
             join app.engagements g on g.id = p.engagement_id
             join app.standards_versions s on s.id = p.standards_version_id
            where ($1::uuid is null or p.client_id = $1) and ($2::uuid is null or p.engagement_id = $2)
            order by p.reporting_date desc, en.legal_name""", client_id, engagement_id))


@router.post("/periods", status_code=201)
async def create_period(body: PeriodIn, conn: asyncpg.Connection = Depends(db)):
    period_id = await conn.fetchval(
        "select app.create_reporting_period($1, $2, $3, $4, $5, $6, $7)",
        body.engagement_id, body.entity_id, body.label, body.period_start, body.reporting_date,
        body.standards_version_id, body.comparative_period_id)
    return {"id": str(period_id)}


@router.get("/periods/{period_id}")
async def get_period(period_id: UUID, conn: asyncpg.Connection = Depends(db)):
    p = row(await conn.fetchrow(
        """select p.*, en.legal_name as entity_name, en.functional_currency, g.name as engagement_name,
                  c.name as client_name, s.version_label as standards_label,
                  cp.label as comparative_label
             from app.reporting_periods p
             join app.entities en on en.id = p.entity_id
             join app.engagements g on g.id = p.engagement_id
             join app.clients c on c.id = p.client_id
             join app.standards_versions s on s.id = p.standards_version_id
             left join app.reporting_periods cp on cp.id = p.comparative_period_id
            where p.id = $1""", period_id))
    if p is None:
        raise HTTPException(404, "Period not found")
    p["reviews"] = rows(await conn.fetch(
        """select id, object_type, object_version, title, status, submitted_at, approved_at, created_at
             from app.review_items where object_id = $1 order by created_at desc""", period_id))
    p["my_roles"] = [r["role"] for r in await conn.fetch(
        """select role::text from app.engagement_members
            where engagement_id = $1 and user_id = auth.uid() and removed_at is null""", p["engagement_id"])]
    return p


@router.patch("/periods/{period_id}")
async def patch_period(period_id: UUID, body: PeriodPatch, conn: asyncpg.Connection = Depends(db)):
    await conn.execute("select app.update_reporting_period($1, $2, $3, $4, $5)",
                       period_id, body.label, body.period_start, body.reporting_date, body.comparative_period_id)
    return {"ok": True}
