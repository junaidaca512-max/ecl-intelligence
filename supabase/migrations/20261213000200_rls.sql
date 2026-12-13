-- ECL Intelligence | Phase 1 | Row level security
-- Core rule (brief rule 13): client data is visible only through an active engagement membership,
-- or to tenant admins when the tenant switches admins_see_all_clients on (default off).

-- ---------------------------------------------------------------------------
-- Helper functions: SECURITY DEFINER, empty search_path, in a schema the API does not expose.
-- ---------------------------------------------------------------------------
create or replace function private.is_tenant_member(p_tenant uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from app.tenant_memberships m
                 where m.tenant_id = p_tenant and m.user_id = auth.uid() and m.status = 'active');
$$;

-- MFA: the session must be at assurance level 2 (password + TOTP). Required for every admin
-- power and for approval (acceptance criterion P1-AC6).
create or replace function private.mfa_ok()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt()->>'aal', '') = 'aal2';
$$;

create or replace function private.is_tenant_admin(p_tenant uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.mfa_ok() and exists (select 1 from app.tenant_memberships m
                 where m.tenant_id = p_tenant and m.user_id = auth.uid()
                   and m.role = 'org_admin' and m.status = 'active');
$$;

create or replace function private.has_client_access(p_client uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
      select 1
      from app.engagement_members em
      join app.engagements e         on e.id = em.engagement_id
      join app.tenant_memberships tm on tm.tenant_id = em.tenant_id and tm.user_id = em.user_id
      where em.client_id = p_client and em.user_id = auth.uid()
        and em.removed_at is null and e.status = 'active' and tm.status = 'active')
  or exists (
      select 1 from app.clients c join app.tenants t on t.id = c.tenant_id
      where c.id = p_client and t.admins_see_all_clients
        and private.is_tenant_admin(c.tenant_id));
$$;

create or replace function private.has_engagement_role(p_engagement uuid, p_roles app.engagement_role[])
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
      select 1
      from app.engagement_members em
      join app.engagements e         on e.id = em.engagement_id
      join app.tenant_memberships tm on tm.tenant_id = em.tenant_id and tm.user_id = em.user_id
      where em.engagement_id = p_engagement and em.user_id = auth.uid()
        and em.removed_at is null and e.status = 'active' and tm.status = 'active'
        and em.role = any (p_roles));
$$;

-- Client viewers see approved outputs only. True when the caller's ONLY roles on the
-- engagement are client_viewer.
create or replace function private.is_client_viewer_only(p_engagement uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.has_engagement_role(p_engagement, '{client_viewer}')
     and not private.has_engagement_role(p_engagement,
           '{manager,preparer,reviewer,approver,model_validator,auditor_readonly}');
$$;

-- Engagement-team staff (anyone except a client viewer) for a client.
create or replace function private.is_client_staff(p_client uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
      select 1 from app.engagement_members em
      join app.engagements e         on e.id = em.engagement_id
      join app.tenant_memberships tm on tm.tenant_id = em.tenant_id and tm.user_id = em.user_id
      where em.client_id = p_client and em.user_id = auth.uid()
        and em.removed_at is null and e.status = 'active' and tm.status = 'active'
        and em.role <> 'client_viewer')
  or exists (
      select 1 from app.clients c join app.tenants t on t.id = c.tenant_id
      where c.id = p_client and t.admins_see_all_clients and private.is_tenant_admin(c.tenant_id));
$$;

create or replace function private.is_client_manager(p_client uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from app.engagements e
                 where e.client_id = p_client and private.has_engagement_role(e.id, '{manager}'));
$$;

revoke all on all functions in schema private from public, anon;
grant usage on schema private to authenticated;
grant execute on all functions in schema private to authenticated;

-- ---------------------------------------------------------------------------
-- Privileges. The API connects as the signed-in user (role authenticated). RLS narrows every grant.
-- UPDATE/DELETE are not granted on workflow, evidence and log tables: they change only via app.*.
-- ---------------------------------------------------------------------------
grant usage on schema app to authenticated;
grant select on all tables in schema app to authenticated;
grant insert on app.profiles, app.clients, app.entities, app.engagements, app.engagement_members,
                app.review_comments to authenticated;
grant update on app.tenants, app.profiles, app.tenant_memberships, app.clients, app.entities,
                app.engagements, app.engagement_members to authenticated;
-- No DELETE anywhere for authenticated: records are archived, never removed (audit trail).

-- ---------------------------------------------------------------------------
-- Enable RLS on every table
-- ---------------------------------------------------------------------------
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'app' loop
    execute format('alter table app.%I enable row level security', t.tablename);
    execute format('alter table app.%I force row level security', t.tablename);
  end loop;
end $$;

-- Reference data: read-only to signed-in users.
create policy ref_read on app.currencies          for select to authenticated using (true);
create policy ref_read on app.standards_versions  for select to authenticated using (true);
create policy ref_read on app.standard_references for select to authenticated using (true);

-- Tenants
create policy tenant_read on app.tenants for select to authenticated
  using (private.is_tenant_member(id));
create policy tenant_update on app.tenants for update to authenticated
  using (private.is_tenant_admin(id)) with check (private.is_tenant_admin(id));
-- Tenants are created only by app.create_organisation().

-- Profiles: own profile, plus colleagues sharing an active tenant.
create or replace function private.shares_tenant(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from app.tenant_memberships a
                 join app.tenant_memberships b on a.tenant_id = b.tenant_id
                 where a.user_id = auth.uid() and a.status = 'active' and b.user_id = p_user);
$$;
revoke all on function private.shares_tenant(uuid) from public, anon;
grant execute on function private.shares_tenant(uuid) to authenticated;

create policy profile_read on app.profiles for select to authenticated
  using (user_id = auth.uid() or private.shares_tenant(user_id));
create policy profile_insert on app.profiles for insert to authenticated
  with check (user_id = auth.uid());
create policy profile_update on app.profiles for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Memberships: own rows; admins see and manage their tenant. Admins cannot demote or deactivate
-- themselves (prevents a tenant with no admin); enforced in app.set_member_role().
create policy membership_read on app.tenant_memberships for select to authenticated
  using (user_id = auth.uid() or private.is_tenant_admin(tenant_id));
create policy membership_update on app.tenant_memberships for update to authenticated
  using (private.is_tenant_admin(tenant_id) and user_id <> auth.uid())
  with check (private.is_tenant_admin(tenant_id) and user_id <> auth.uid());
-- Inserts only via app.add_tenant_member().

-- Clients: admins and engagement members see the client record; admins create and edit it.
create policy client_read on app.clients for select to authenticated
  using (private.has_client_access(id) or private.is_tenant_admin(tenant_id));
create policy client_insert on app.clients for insert to authenticated
  with check (private.is_tenant_admin(tenant_id) and created_by = auth.uid());
create policy client_update on app.clients for update to authenticated
  using (private.is_tenant_admin(tenant_id)) with check (private.is_tenant_admin(tenant_id));

-- Entities: client data. Readable with client access; written by tenant admins or engagement managers.
create policy entity_read on app.entities for select to authenticated
  using (private.has_client_access(client_id));
-- Under ethical walls an admin without an engagement role cannot see client data, so entity writes
-- need client access too: managers, or admins in tenants where admins see all clients.
create policy entity_insert on app.entities for insert to authenticated
  with check (private.is_client_manager(client_id)
              or (private.is_tenant_admin(tenant_id) and private.has_client_access(client_id)));
create policy entity_update on app.entities for update to authenticated
  using (private.is_client_manager(client_id)
         or (private.is_tenant_admin(tenant_id) and private.has_client_access(client_id)))
  with check (private.is_client_manager(client_id)
              or (private.is_tenant_admin(tenant_id) and private.has_client_access(client_id)));

-- Engagements
create policy engagement_read on app.engagements for select to authenticated
  using (private.is_tenant_admin(tenant_id) or private.is_client_staff(client_id)
         or exists (select 1 from app.engagement_members em
                    where em.engagement_id = engagements.id and em.user_id = auth.uid()
                      and em.removed_at is null));
create policy engagement_insert on app.engagements for insert to authenticated
  with check (private.is_tenant_admin(tenant_id) and created_by = auth.uid());
create policy engagement_update on app.engagements for update to authenticated
  using (private.is_tenant_admin(tenant_id) or private.has_engagement_role(id, '{manager}'))
  with check (private.is_tenant_admin(tenant_id) or private.has_engagement_role(id, '{manager}'));

-- Engagement team. Managers and admins add and remove members (soft remove via removed_at).
create policy em_read on app.engagement_members for select to authenticated
  using (private.is_tenant_admin(tenant_id) or private.is_client_staff(client_id)
         or user_id = auth.uid());
create policy em_insert on app.engagement_members for insert to authenticated
  with check ((private.is_tenant_admin(tenant_id) or private.has_engagement_role(engagement_id, '{manager}'))
              and added_by = auth.uid()
              and exists (select 1 from app.tenant_memberships tm
                          where tm.tenant_id = engagement_members.tenant_id
                            and tm.user_id = engagement_members.user_id and tm.status = 'active'));
create policy em_update on app.engagement_members for update to authenticated
  using (private.is_tenant_admin(tenant_id) or private.has_engagement_role(engagement_id, '{manager}'))
  with check (private.is_tenant_admin(tenant_id) or private.has_engagement_role(engagement_id, '{manager}'));

-- Reporting periods: readable with client access; created and changed only via app.* functions.
create policy period_read on app.reporting_periods for select to authenticated
  using (private.has_client_access(client_id));

-- Evidence: staff read; client viewers read only files of purpose 'report'. Insert via app.register_evidence().
create policy evidence_read on app.evidence_files for select to authenticated
  using (private.is_client_staff(client_id)
         or (purpose = 'report' and private.has_client_access(client_id)));

-- Review items: staff see all; client viewers see approved items only.
create policy review_read on app.review_items for select to authenticated
  using (private.is_client_staff(client_id)
         or (status = 'approved' and private.has_client_access(client_id)));
create policy review_events_read on app.review_events for select to authenticated
  using (private.is_client_staff(client_id));
create policy comments_read on app.review_comments for select to authenticated
  using (private.is_client_staff(client_id));
create policy comments_insert on app.review_comments for insert to authenticated
  with check (author_id = auth.uid() and resolved_at is null
              and exists (select 1 from app.review_items r
                          where r.id = review_comments.review_item_id
                            and r.client_id = review_comments.client_id
                            and r.tenant_id = review_comments.tenant_id
                            and private.has_engagement_role(r.engagement_id,
                                  '{manager,preparer,reviewer,approver,model_validator,auditor_readonly}')
                            and r.status in ('draft','submitted','in_review','returned')));

-- Audit log: tenant admins (tenant-level rows and, if allowed, client rows); engagement managers,
-- approvers and auditors for their clients. Never writable by users.
create policy audit_read on app.audit_log for select to authenticated
  using ((client_id is null and private.is_tenant_admin(tenant_id))
         or (client_id is not null and (
               (private.is_tenant_admin(tenant_id) and exists (
                  select 1 from app.tenants t where t.id = audit_log.tenant_id and t.admins_see_all_clients))
               or exists (select 1 from app.engagement_members em
                          join app.engagements e on e.id = em.engagement_id
                          where em.client_id = audit_log.client_id and em.user_id = auth.uid()
                            and em.removed_at is null and e.status = 'active'
                            and em.role in ('manager', 'approver', 'auditor_readonly')))));

create policy jobs_read on app.jobs for select to authenticated
  using (private.is_client_staff(client_id));
