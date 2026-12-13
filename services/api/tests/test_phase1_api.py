"""Phase 1 API integration tests: one end-to-end governance scenario, run in order.

Maps to acceptance criteria P1-AC1 (isolation), P1-AC2 (segregation of duties), P1-AC3 (immutability),
P1-AC4 (audit), P1-AC5 (evidence), P1-AC6 (MFA) and P1-AC9 (period lock via approval).
"""

import hashlib

import httpx
import pytest

from .conftest import RUN, SUPABASE_URL

S: dict = {}  # ids shared between ordered steps


def ok(r: httpx.Response, code: int = 200) -> dict | list:
    assert r.status_code == code, f"{r.request.method} {r.request.url} -> {r.status_code}: {r.text}"
    return r.json() if r.headers.get("content-type", "").startswith("application/json") else {}


# ------------------------------------------------------------------ authentication
async def test_requires_sign_in(api):
    assert (await api.get("/api/me")).status_code == 401


async def test_rejects_forged_token(api, users):
    header, payload, _sig = users["preparer"].token.split(".")
    forged = f"{header}.{payload}.AAAA"
    assert (await api.get("/api/me", headers={"Authorization": f"Bearer {forged}"})).status_code == 401
    assert (await api.get("/api/me", headers={"Authorization": "Bearer not-a-jwt"})).status_code == 401


async def test_profiles(api, users):
    for u in users.values():
        ok(await api.put("/api/me/profile", headers=u.h(), json={"full_name": f"{u.key.title()} {RUN}"}))
    me = ok(await api.get("/api/me", headers=users["admin"].h(mfa=True)))
    assert me["mfa"] is True and me["profile"]["full_name"].startswith("Admin")


# ------------------------------------------------------------------ organisation (P1-AC6)
async def test_create_organisation_needs_mfa(api, users):
    r = await api.post("/api/organisations", headers=users["admin"].h(), json={"name": f"Firm {RUN}", "kind": "audit_firm"})
    assert r.status_code == 403


async def test_create_organisation(api, users):
    S["tenant"] = ok(await api.post("/api/organisations", headers=users["admin"].h(mfa=True),
                                    json={"name": f"Firm {RUN}", "kind": "audit_firm"}), 201)["id"]
    S["tenant2"] = ok(await api.post("/api/organisations", headers=users["outsider"].h(mfa=True),
                                     json={"name": f"Bank {RUN}", "kind": "bank_fi"}), 201)["id"]


async def test_add_members(api, users):
    for k in ("manager", "preparer", "reviewer", "approver", "auditor", "viewer", "other"):
        res = ok(await api.post(f"/api/organisations/{S['tenant']}/invitations", headers=users["admin"].h(mfa=True),
                                json={"email": users[k].email, "full_name": k, "role": "member"}), 201)
        assert res["user_id"] == users[k].id and res["invitation_sent"] is False
    directory = ok(await api.get(f"/api/organisations/{S['tenant']}/members", headers=users["admin"].h(mfa=True)))
    assert len(directory) == 8
    assert (await api.get(f"/api/organisations/{S['tenant']}/members", headers=users["manager"].h())).status_code == 403


async def test_invite_new_user_sends_email(api, users):
    email = f"newcomer-{RUN}@example.com"
    res = ok(await api.post(f"/api/organisations/{S['tenant']}/invitations", headers=users["admin"].h(mfa=True),
                            json={"email": email, "full_name": "New Comer"}), 201)
    assert res["invitation_sent"] is True
    mail = httpx.get(SUPABASE_URL.replace("54321", "54324") + "/api/v1/search", params={"query": f"to:{email}"})
    assert mail.status_code == 200 and mail.json()["messages_count"] >= 1


async def test_admin_cannot_demote_self(api, users):
    r = await api.patch(f"/api/organisations/{S['tenant']}/members/{users['admin'].id}",
                        headers=users["admin"].h(mfa=True), json={"role": "member", "status": "active"})
    assert r.status_code == 422


# ------------------------------------------------------------------ clients, entities, engagements
async def test_clients_and_engagements(api, users):
    admin = users["admin"].h(mfa=True)
    assert (await api.post("/api/clients", headers=users["admin"].h(),
                           json={"tenant_id": S["tenant"], "name": "No MFA"})).status_code == 403
    S["clientA"] = ok(await api.post("/api/clients", headers=admin,
                                     json={"tenant_id": S["tenant"], "name": "Alpha Trading LLC"}), 201)["id"]
    S["clientB"] = ok(await api.post("/api/clients", headers=admin,
                                     json={"tenant_id": S["tenant"], "name": "Beta Finance",
                                           "environments": ["banking"]}), 201)["id"]
    S["engA"] = ok(await api.post("/api/engagements", headers=admin,
                                  json={"client_id": S["clientA"], "name": "Alpha FY2026 ECL", "type": "external_audit",
                                        "environment": "corporate"}), 201)["id"]
    S["engB"] = ok(await api.post("/api/engagements", headers=admin,
                                  json={"client_id": S["clientB"], "name": "Beta FY2026", "type": "advisory",
                                        "environment": "banking"}), 201)["id"]
    team = [("manager", "manager"), ("preparer", "preparer"), ("reviewer", "reviewer"), ("approver", "approver"),
            ("auditor", "auditor_readonly"), ("viewer", "client_viewer")]
    for k, role in team:
        ok(await api.post(f"/api/engagements/{S['engA']}/members", headers=admin,
                          json={"user_id": users[k].id, "role": role}), 201)
    ok(await api.post(f"/api/engagements/{S['engB']}/members", headers=admin,
                      json={"user_id": users["other"].id, "role": "preparer"}), 201)


async def test_entities(api, users):
    S["entA"] = ok(await api.post(f"/api/clients/{S['clientA']}/entities", headers=users["manager"].h(),
                                  json={"legal_name": "Alpha Trading LLC", "jurisdiction": "AE",
                                        "functional_currency": "AED", "fiscal_year_end_month": 12}), 201)["id"]
    r = await api.post(f"/api/clients/{S['clientA']}/entities", headers=users["preparer"].h(),
                       json={"legal_name": "X", "jurisdiction": "AE", "functional_currency": "AED",
                             "fiscal_year_end_month": 12})
    assert r.status_code == 403
    r = await api.post(f"/api/clients/{S['clientA']}/entities", headers=users["manager"].h(),
                       json={"legal_name": "Bad", "jurisdiction": "AE", "functional_currency": "XXX",
                             "fiscal_year_end_month": 12})
    assert r.status_code == 422, "unknown currency is rejected"
    entity_b = {"legal_name": "Beta Finance PJSC", "jurisdiction": "PK", "functional_currency": "PKR",
                "fiscal_year_end_month": 6}
    r = await api.post(f"/api/clients/{S['clientB']}/entities", headers=users["admin"].h(mfa=True), json=entity_b)
    assert r.status_code == 403, "under ethical walls an admin needs an engagement role to add client data"
    ok(await api.post(f"/api/engagements/{S['engB']}/members", headers=users["admin"].h(mfa=True),
                      json={"user_id": users["admin"].id, "role": "manager"}), 201)
    S["entB"] = ok(await api.post(f"/api/clients/{S['clientB']}/entities", headers=users["admin"].h(mfa=True),
                                  json={"legal_name": "Beta Finance PJSC", "jurisdiction": "PK",
                                        "functional_currency": "PKR", "fiscal_year_end_month": 6}), 201)["id"]


# ------------------------------------------------------------------ isolation (P1-AC1)
async def test_isolation(api, users):
    other = users["other"].h()
    assert (await api.get(f"/api/clients/{S['clientA']}", headers=other)).status_code == 404
    assert ok(await api.get("/api/periods", params={"client_id": S["clientA"]}, headers=other)) == []
    listed = ok(await api.get("/api/clients", params={"tenant_id": S["tenant"]}, headers=other))
    assert [c["name"] for c in listed] == ["Beta Finance"]
    outsider = users["outsider"].h(mfa=True)
    assert ok(await api.get("/api/clients", params={"tenant_id": S["tenant"]}, headers=outsider)) == []
    assert (await api.get(f"/api/organisations/{S['tenant']}", headers=outsider)).status_code == 404
    # walls: the admin sees the client list but not client data
    admin = users["admin"].h(mfa=True)
    detail = ok(await api.get(f"/api/clients/{S['clientA']}", headers=admin))
    assert detail["has_access"] is False and detail["entities"] == []


# ------------------------------------------------------------------ periods and review workflow
async def test_period_and_lock_workflow(api, users):
    prep, rev, appr = users["preparer"], users["reviewer"], users["approver"]
    stds = ok(await api.get("/api/standards", headers=prep.h()))
    ifrs9 = next(v for v in stds if v["framework"] == "IFRS 9")
    assert any(r["paragraph"] == "5.5.17" for r in ifrs9["references"])
    S["period"] = ok(await api.post("/api/periods", headers=prep.h(), json={
        "engagement_id": S["engA"], "entity_id": S["entA"], "label": "FY2026", "period_start": "2026-01-01",
        "reporting_date": "2026-12-31", "standards_version_id": ifrs9["id"]}), 201)["id"]
    bad = await api.post("/api/periods", headers=prep.h(), json={
        "engagement_id": S["engA"], "entity_id": S["entA"], "label": "Bad", "period_start": "2026-12-31",
        "reporting_date": "2026-01-01", "standards_version_id": ifrs9["id"]})
    assert bad.status_code == 422

    S["item"] = ok(await api.post("/api/reviews", headers=prep.h(), json={
        "engagement_id": S["engA"], "object_type": "period_lock", "object_id": S["period"],
        "title": "Lock FY2026"}), 201)["id"]
    item = ok(await api.get(f"/api/reviews/{S['item']}", headers=prep.h()))
    assert item["actions"][:1] == ["submit"] and item["reviewer_candidates"][0]["user_id"] == rev.id

    assert (await api.post(f"/api/reviews/{S['item']}/submit", headers=prep.h(),
                           json={"reviewer_id": prep.id})).status_code == 422
    ok(await api.post(f"/api/reviews/{S['item']}/submit", headers=prep.h(), json={"reviewer_id": rev.id}))
    tasks = ok(await api.get("/api/reviews", headers=rev.h()))
    assert any(t["id"] == S["item"] for t in tasks), "the reviewer sees the task"
    ok(await api.post(f"/api/reviews/{S['item']}/start", headers=rev.h()))

    q = ok(await api.post(f"/api/reviews/{S['item']}/comments", headers=rev.h(),
                          json={"kind": "query", "body": "Is the comparative period needed?"}), 201)
    assert (await api.post(f"/api/reviews/{S['item']}/complete", headers=rev.h(),
                           json={"reason": "Agreed"})).status_code == 422
    ok(await api.post(f"/api/reviews/{S['item']}/comments", headers=prep.h(),
                      json={"kind": "response", "body": "First year on the platform.", "parent_id": q["id"]}), 201)
    ok(await api.post(f"/api/comments/{q['id']}/resolve", headers=rev.h()))
    ok(await api.post(f"/api/reviews/{S['item']}/complete", headers=rev.h(), json={"reason": "Set-up agreed"}))

    assert (await api.post(f"/api/reviews/{S['item']}/approve", headers=prep.h(), json={})).status_code == 403
    assert (await api.post(f"/api/reviews/{S['item']}/approve", headers=appr.h(), json={})).status_code == 403
    item = ok(await api.get(f"/api/reviews/{S['item']}", headers=appr.h(mfa=True)))
    assert "approve" in item["actions"]
    ok(await api.post(f"/api/reviews/{S['item']}/approve", headers=appr.h(mfa=True), json={"note": "Approved"}))

    period = ok(await api.get(f"/api/periods/{S['period']}", headers=prep.h()))
    assert period["status"] == "locked"
    r = await api.patch(f"/api/periods/{S['period']}", headers=prep.h(),
                        json={"label": "FY2026b", "period_start": "2026-01-01", "reporting_date": "2026-12-31"})
    assert r.status_code == 422, "a locked period cannot be edited"
    item = ok(await api.get(f"/api/reviews/{S['item']}", headers=appr.h(mfa=True)))
    assert [e["to_status"] for e in item["events"]] == ["draft", "submitted", "in_review", "approved"]
    assert item["actions"] == []


async def test_viewer_sees_approved_only(api, users):
    v = users["viewer"].h()
    item = ok(await api.get(f"/api/reviews/{S['item']}", headers=v))
    assert item["status"] == "approved" and item["comments"] == [] and item["events"] == []


# ------------------------------------------------------------------ evidence (P1-AC5)
async def test_evidence(api, users):
    content = f"entity,balance\nAlpha,1000.00\nrun,{RUN}\n".encode()
    files = {"file": ("trial balance.csv", content, "text/csv")}
    res = ok(await api.post("/api/evidence", headers=users["preparer"].h(), files=files,
                            data={"engagement_id": S["engA"], "period_id": S["period"], "purpose": "evidence"}), 201)
    assert res["sha256"] == hashlib.sha256(content).hexdigest()
    S["evidence"] = res["id"]

    r = await api.get(f"/api/evidence/{S['evidence']}/download", headers=users["auditor"].h())
    assert r.status_code == 200 and r.content == content
    assert r.headers["x-content-sha256"] == res["sha256"]
    assert (await api.get(f"/api/evidence/{S['evidence']}/download", headers=users["viewer"].h())).status_code == 404
    assert (await api.get(f"/api/evidence/{S['evidence']}/download", headers=users["other"].h())).status_code == 404
    r = await api.post("/api/evidence", headers=users["auditor"].h(), files=files,
                       data={"engagement_id": S["engA"], "purpose": "evidence"})
    assert r.status_code == 403, "read-only auditor cannot upload"
    r = await api.post("/api/evidence", headers=users["other"].h(), files=files,
                       data={"engagement_id": S["engA"], "purpose": "evidence"})
    assert r.status_code == 404, "a user on another client cannot see the engagement"


# ------------------------------------------------------------------ audit (P1-AC4)
async def test_audit_trail(api, users):
    mgr = users["manager"].h()
    log = ok(await api.get("/api/audit", params={"tenant_id": S["tenant"], "client_id": S["clientA"]}, headers=mgr))
    actions = {(r["table_name"], r["action"]) for r in log}
    assert ("reporting_periods", "UPDATE") in actions and (None, "EVIDENCE_DOWNLOAD") in actions
    lock = next(r for r in log if r["table_name"] == "reporting_periods" and r["action"] == "UPDATE"
                and r["after"]["status"] == "locked")
    assert lock["before"]["status"] == "open" and lock["actor_name"].startswith("Approver")
    r = await api.get("/api/audit/export.csv", params={"tenant_id": S["tenant"], "client_id": S["clientA"]}, headers=mgr)
    assert r.status_code == 200 and r.text.startswith("id,at_utc,actor")
    log = ok(await api.get("/api/audit", params={"tenant_id": S["tenant"], "action": "AUDIT_EXPORT"}, headers=mgr))
    assert len(log) == 1
    assert ok(await api.get("/api/audit", params={"tenant_id": S["tenant"], "client_id": S["clientA"]},
                            headers=users["preparer"].h())) == []


async def test_dashboard(api, users):
    d = ok(await api.get("/api/dashboard", params={"tenant_id": S["tenant"]}, headers=users["preparer"].h()))
    assert d["accessible_clients"] == 1 and d["recent_periods"][0]["status"] == "locked"
    assert (await api.get("/api/dashboard", params={"tenant_id": S["tenant"]},
                          headers=users["outsider"].h(mfa=True))).status_code == 403


@pytest.mark.parametrize("payload", [
    {"engagement_id": "not-a-uuid", "object_type": "period_lock", "object_id": "x", "title": "t"},
    {"engagement_id": "00000000-0000-0000-0000-000000000000", "object_type": "calc_run",
     "object_id": "00000000-0000-0000-0000-000000000000", "title": "t"},
])
async def test_invalid_input(api, users, payload):
    assert (await api.post("/api/reviews", headers=users["preparer"].h(), json=payload)).status_code == 422
