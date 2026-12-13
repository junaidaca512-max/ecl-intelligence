"""Maker-checker review workflow: tasks, actions, comments and queries."""

from typing import Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..auth import CurrentUser, current_user, require_mfa
from ..db import db, row, rows

router = APIRouter(tags=["reviews"])

PHASE1_TYPES = Literal["period_lock", "period_reopen", "period_close"]


class ReviewIn(BaseModel):
    engagement_id: UUID
    object_type: PHASE1_TYPES
    object_id: UUID
    title: str = Field(min_length=1, max_length=300)
    content: dict = Field(default_factory=dict)


class SubmitIn(BaseModel):
    reviewer_id: UUID
    note: str | None = Field(default=None, max_length=5000)


class ReasonIn(BaseModel):
    reason: str = Field(min_length=1, max_length=5000)


class NoteIn(BaseModel):
    note: str | None = Field(default=None, max_length=5000)


class CommentIn(BaseModel):
    kind: Literal["comment", "query", "response"]
    body: str = Field(min_length=1, max_length=20000)
    parent_id: UUID | None = None


_ITEM_SQL = """
  select r.*, c.name as client_name, g.name as engagement_name,
         pp.full_name as preparer_name, pr.full_name as reviewer_name, pa.full_name as approver_name,
         per.label as period_label
    from app.review_items r
    join app.clients c on c.id = r.client_id
    join app.engagements g on g.id = r.engagement_id
    left join app.profiles pp on pp.user_id = r.preparer_id
    left join app.profiles pr on pr.user_id = r.reviewer_id
    left join app.profiles pa on pa.user_id = r.approver_id
    left join app.reporting_periods per on per.id = r.period_id
"""


@router.get("/reviews")
async def list_reviews(scope: Literal["mine", "all"] = "mine", client_id: UUID | None = None,
                       status: str | None = None, conn: asyncpg.Connection = Depends(db)):
    if scope == "mine":
        sql = _ITEM_SQL + _MINE_WHERE  # noqa: S608 - constant SQL fragments only
        return rows(await conn.fetch(sql))
    sql = _ITEM_SQL + _ALL_WHERE  # noqa: S608 - constant SQL fragments only
    return rows(await conn.fetch(sql, client_id, status))


_MINE_WHERE = """
          where (r.preparer_id = auth.uid() and r.status in ('draft', 'returned'))
             or (r.reviewer_id = auth.uid() and r.status = 'submitted')
             or (r.reviewer_id = auth.uid() and r.status = 'in_review' and r.reviewed_at is null)
             or (r.status = 'in_review' and r.reviewed_at is not null and r.preparer_id <> auth.uid()
                 and private.has_engagement_role(r.engagement_id, '{approver}')
                 and (r.reviewer_id <> auth.uid()
                      or (select min_distinct_signoffs from app.tenants t where t.id = r.tenant_id) = 2))
          order by coalesce(r.submitted_at, r.created_at) desc limit 200"""

_ALL_WHERE = """
      where ($1::uuid is null or r.client_id = $1) and ($2::text is null or r.status::text = $2)
      order by r.created_at desc limit 500"""


@router.post("/reviews", status_code=201)
async def create_review(body: ReviewIn, conn: asyncpg.Connection = Depends(db)):
    item_id = await conn.fetchval("select app.create_review_item($1, $2, $3, $4, $5)",
                                  body.engagement_id, body.object_type, body.object_id, body.title, body.content)
    return {"id": str(item_id)}


def _actions(item: dict, roles: set[str], me: str, min_signoffs: int) -> list[str]:
    s = item["status"]
    is_prep = str(item["preparer_id"]) == me
    is_rev = item["reviewer_id"] is not None and str(item["reviewer_id"]) == me and "reviewer" in roles
    acts: list[str] = []
    if is_prep and s in ("draft", "returned"):
        acts.append("submit")
    if is_rev and s == "submitted":
        acts.append("start")
    if is_rev and s == "in_review" and item["reviewed_at"] is None:
        acts.append("complete")
    can_approve_role = "approver" in roles and not is_prep
    if (is_rev or can_approve_role) and s in ("submitted", "in_review"):
        acts += ["return", "reject"]
    if (can_approve_role and s == "in_review" and item["reviewed_at"] is not None
            and (min_signoffs == 2 or str(item["reviewer_id"]) != me)):
        acts.append("approve")
    staff = roles & {"manager", "preparer", "reviewer", "approver", "model_validator", "auditor_readonly"}
    if staff and s in ("draft", "submitted", "in_review", "returned"):
        acts.append("comment")
    return acts


@router.get("/reviews/{item_id}")
async def get_review(item_id: UUID, conn: asyncpg.Connection = Depends(db), user: CurrentUser = Depends(current_user)):
    item = row(await conn.fetchrow(_ITEM_SQL + " where r.id = $1", item_id))
    if item is None:
        raise HTTPException(404, "Review item not found")
    roles = {r["role"] for r in await conn.fetch(
        """select role::text from app.engagement_members
            where engagement_id = $1 and user_id = auth.uid() and removed_at is null""", item["engagement_id"])}
    min_signoffs = await conn.fetchval("select min_distinct_signoffs from app.tenants where id = $1",
                                       item["tenant_id"]) or 3
    item["events"] = rows(await conn.fetch(
        """select e.from_status, e.to_status, e.reason, e.at, coalesce(p.full_name, 'unknown') as actor_name
             from app.review_events e left join app.profiles p on p.user_id = e.actor_id
            where e.review_item_id = $1 order by e.id""", item_id))
    item["comments"] = rows(await conn.fetch(
        """select c.*, coalesce(p.full_name, 'unknown') as author_name, rp.full_name as resolved_by_name
             from app.review_comments c
             left join app.profiles p on p.user_id = c.author_id
             left join app.profiles rp on rp.user_id = c.resolved_by
            where c.review_item_id = $1 order by c.created_at""", item_id))
    item["reviewer_candidates"] = rows(await conn.fetch(
        """select em.user_id, coalesce(p.full_name, '(profile not completed)') as full_name
             from app.engagement_members em left join app.profiles p on p.user_id = em.user_id
            where em.engagement_id = $1 and em.role = 'reviewer' and em.removed_at is null
              and em.user_id <> $2""", item["engagement_id"], item["preparer_id"]))
    item["my_roles"] = sorted(roles)
    item["actions"] = _actions(item, roles, str(user.id), min_signoffs)
    item["min_distinct_signoffs"] = min_signoffs
    return item


@router.post("/reviews/{item_id}/submit")
async def submit(item_id: UUID, body: SubmitIn, conn: asyncpg.Connection = Depends(db)):
    await conn.execute("select app.submit_review($1, $2, $3)", item_id, body.reviewer_id, body.note)
    return {"ok": True}


@router.post("/reviews/{item_id}/start")
async def start(item_id: UUID, conn: asyncpg.Connection = Depends(db)):
    await conn.execute("select app.start_review($1)", item_id)
    return {"ok": True}


@router.post("/reviews/{item_id}/complete")
async def complete(item_id: UUID, body: ReasonIn, conn: asyncpg.Connection = Depends(db)):
    await conn.execute("select app.complete_review($1, $2)", item_id, body.reason)
    return {"ok": True}


@router.post("/reviews/{item_id}/return")
async def return_item(item_id: UUID, body: ReasonIn, conn: asyncpg.Connection = Depends(db)):
    await conn.execute("select app.return_review($1, $2)", item_id, body.reason)
    return {"ok": True}


@router.post("/reviews/{item_id}/reject")
async def reject(item_id: UUID, body: ReasonIn, conn: asyncpg.Connection = Depends(db)):
    await conn.execute("select app.reject_review($1, $2)", item_id, body.reason)
    return {"ok": True}


@router.post("/reviews/{item_id}/approve")
async def approve(item_id: UUID, body: NoteIn, conn: asyncpg.Connection = Depends(db),
                  _: CurrentUser = Depends(require_mfa)):
    await conn.execute("select app.approve_review($1, $2)", item_id, body.note)
    return {"ok": True}


@router.post("/reviews/{item_id}/comments", status_code=201)
async def add_comment(item_id: UUID, body: CommentIn, conn: asyncpg.Connection = Depends(db)):
    item = await conn.fetchrow("select tenant_id, client_id from app.review_items where id = $1", item_id)
    if item is None:
        raise HTTPException(404, "Review item not found")
    if body.kind == "response" and body.parent_id is None:
        raise HTTPException(422, "A response must answer a query")
    if body.parent_id is not None:
        parent_kind = await conn.fetchval(
            "select kind::text from app.review_comments where id = $1 and review_item_id = $2", body.parent_id, item_id)
        if parent_kind is None:
            raise HTTPException(422, "The comment being answered is not on this review")
        if body.kind == "response" and parent_kind != "query":
            raise HTTPException(422, "Responses can only answer queries")
    return row(await conn.fetchrow(
        """insert into app.review_comments (review_item_id, tenant_id, client_id, parent_id, kind, body, author_id)
           values ($1, $2, $3, $4, $5::app.comment_kind, $6, auth.uid()) returning *""",
        item_id, item["tenant_id"], item["client_id"], body.parent_id, body.kind, body.body.strip()))


@router.post("/comments/{comment_id}/resolve")
async def resolve(comment_id: UUID, conn: asyncpg.Connection = Depends(db)):
    await conn.execute("select app.resolve_query($1)", comment_id)
    return {"ok": True}
