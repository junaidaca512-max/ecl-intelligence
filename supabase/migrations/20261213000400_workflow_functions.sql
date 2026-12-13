-- ECL Intelligence | Phase 1 | Workflow and administration functions
-- All state changes that matter for governance go through these SECURITY DEFINER functions.
-- Each function re-checks authorisation itself; RLS is not relied on inside definer functions.

-- ---------------------------------------------------------------------------
-- Small helpers
-- ---------------------------------------------------------------------------
create or replace function private.require(p_ok boolean, p_message text, p_code text default '42501')
returns void language plpgsql as $$
begin
  if p_ok is not true then
    raise exception '%', p_message using errcode = p_code;
  end if;
end $$;

create or replace function private.sha256_jsonb(p jsonb)
returns char(64) language sql immutable set search_path = '' as $$
  select encode(extensions.digest(convert_to(p::text, 'UTF8'), 'sha256'), 'hex');
$$;

create or replace function private.add_review_event(p_item app.review_items, p_from app.review_status,
                                                    p_to app.review_status, p_reason text)
returns void language sql security definer set search_path = '' as $$
  insert into app.review_events (review_item_id, tenant_id, client_id, from_status, to_status, actor_id, reason)
  values (p_item.id, p_item.tenant_id, p_item.client_id, p_from, p_to, auth.uid(), p_reason);
$$;

-- ---------------------------------------------------------------------------
-- Organisations and members
-- ---------------------------------------------------------------------------
create or replace function app.create_organisation(p_name text, p_kind app.tenant_kind,
                                                   p_region text default 'eu-central-1')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform private.require(auth.uid() is not null, 'Sign in required');
  perform private.require(private.mfa_ok(), 'Multi-factor authentication is required to create an organisation');
  perform private.require(exists (select 1 from app.profiles where user_id = auth.uid()),
                          'Complete your profile first', '22023');
  insert into app.tenants (name, kind, data_region, created_by)
  values (trim(p_name), p_kind, p_region, auth.uid()) returning id into v_id;
  insert into app.tenant_memberships (tenant_id, user_id, role) values (v_id, auth.uid(), 'org_admin');
  return v_id;
end $$;

-- Adds an existing platform user (already invited through Auth) to the tenant by e-mail.
create or replace function app.add_tenant_member(p_tenant uuid, p_email text,
                                                 p_role app.tenant_role default 'member')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_user uuid;
begin
  perform private.require(private.is_tenant_admin(p_tenant), 'Only organisation admins can add members');
  select id into v_user from auth.users where lower(email) = lower(trim(p_email));
  perform private.require(v_user is not null, 'No user with that e-mail; send an invitation first', 'P0002');
  insert into app.tenant_memberships (tenant_id, user_id, role)
  values (p_tenant, v_user, p_role)
  on conflict (tenant_id, user_id) do update set role = excluded.role, status = 'active';
  return v_user;
end $$;

create or replace function app.set_member_role(p_tenant uuid, p_user uuid, p_role app.tenant_role,
                                               p_status app.record_status)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require(private.is_tenant_admin(p_tenant), 'Only organisation admins can change members');
  perform private.require(p_user <> auth.uid(), 'You cannot change your own role or status', '22023');
  update app.tenant_memberships set role = p_role, status = p_status
   where tenant_id = p_tenant and user_id = p_user;
  perform private.require(found, 'Member not found', 'P0002');
  perform private.require(exists (select 1 from app.tenant_memberships
                                  where tenant_id = p_tenant and role = 'org_admin' and status = 'active'),
                          'An organisation needs at least one active admin', '22023');
end $$;

-- ---------------------------------------------------------------------------
-- Reporting periods
-- ---------------------------------------------------------------------------
create or replace function app.create_reporting_period(
  p_engagement uuid, p_entity uuid, p_label text, p_period_start date, p_reporting_date date,
  p_standards_version uuid, p_comparative uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  e app.engagements;
  v_entity_client uuid;
  v_id uuid;
begin
  select * into e from app.engagements where id = p_engagement;
  perform private.require(e.id is not null and e.status = 'active', 'Engagement not found or archived', 'P0002');
  perform private.require(private.has_engagement_role(p_engagement, '{manager,preparer}'),
                          'Only engagement managers or preparers can create periods');
  select client_id into v_entity_client from app.entities where id = p_entity and status = 'active';
  perform private.require(v_entity_client = e.client_id, 'Entity does not belong to this client', '22023');
  if p_comparative is not null then
    perform private.require(exists (select 1 from app.reporting_periods
                                    where id = p_comparative and entity_id = p_entity
                                      and reporting_date < p_reporting_date),
                            'Comparative period must be an earlier period of the same entity', '22023');
  end if;
  insert into app.reporting_periods (tenant_id, client_id, entity_id, engagement_id, label, period_start,
                                     reporting_date, comparative_period_id, standards_version_id, created_by)
  values (e.tenant_id, e.client_id, p_entity, p_engagement, trim(p_label), p_period_start,
          p_reporting_date, p_comparative, p_standards_version, auth.uid())
  returning id into v_id;
  return v_id;
end $$;

create or replace function app.update_reporting_period(
  p_period uuid, p_label text, p_period_start date, p_reporting_date date, p_comparative uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare p app.reporting_periods;
begin
  select * into p from app.reporting_periods where id = p_period for update;
  perform private.require(p.id is not null, 'Period not found', 'P0002');
  perform private.require(private.has_engagement_role(p.engagement_id, '{manager,preparer}'),
                          'Only engagement managers or preparers can edit periods');
  perform private.require(p.status = 'open', 'Only open periods can be edited', '22023');
  perform private.require(not exists (select 1 from app.review_items r
                                      where r.object_id = p.id and r.object_type like 'period_%'
                                        and r.status in ('submitted', 'in_review')),
                          'Period is under review; it cannot be edited until the review ends', '22023');
  update app.reporting_periods
     set label = trim(p_label), period_start = p_period_start, reporting_date = p_reporting_date,
         comparative_period_id = p_comparative
   where id = p_period;
end $$;

-- ---------------------------------------------------------------------------
-- Review workflow: draft -> submitted -> in_review -> approved | returned | rejected
-- ---------------------------------------------------------------------------
create or replace function private.object_snapshot(p_type text, p_object uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when p_type like 'period_%' then
           (select to_jsonb(p) - 'created_at' from app.reporting_periods p where p.id = p_object)
         else null end;
$$;

create or replace function app.create_review_item(p_engagement uuid, p_object_type text, p_object uuid,
                                                  p_title text, p_content jsonb default '{}'::jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  e app.engagements;
  v_period app.reporting_periods;
  v_version integer;
  v_id uuid;
begin
  select * into e from app.engagements where id = p_engagement;
  perform private.require(e.id is not null and e.status = 'active', 'Engagement not found or archived', 'P0002');
  perform private.require(private.has_engagement_role(p_engagement, '{preparer}'),
                          'Only preparers on this engagement can raise review items');
  perform private.require(p_object_type in ('period_lock', 'period_reopen', 'period_close'),
                          'This review type is not available until a later phase', '22023');
  select * into v_period from app.reporting_periods where id = p_object;
  perform private.require(v_period.id is not null and v_period.engagement_id = p_engagement,
                          'Period not found on this engagement', 'P0002');
  perform private.require(
    (p_object_type = 'period_lock'   and v_period.status = 'open') or
    (p_object_type = 'period_reopen' and v_period.status = 'locked') or
    (p_object_type = 'period_close'  and v_period.status = 'locked'),
    format('A %s request is not valid while the period is %s', p_object_type, v_period.status), '22023');
  perform private.require(not exists (select 1 from app.review_items
                                      where object_id = p_object and object_type like 'period_%'
                                        and status in ('draft', 'submitted', 'in_review', 'returned')),
                          'This period already has an open review item', '22023');
  select coalesce(max(object_version), 0) + 1 into v_version
    from app.review_items where object_type = p_object_type and object_id = p_object;
  insert into app.review_items (tenant_id, client_id, engagement_id, period_id, object_type, object_id,
                                object_version, title, content, preparer_id)
  values (e.tenant_id, e.client_id, p_engagement, p_object, p_object_type, p_object, v_version,
          trim(p_title), coalesce(p_content, '{}'::jsonb), auth.uid())
  returning id into v_id;
  perform private.add_review_event((select r from app.review_items r where r.id = v_id), null, 'draft', null);
  return v_id;
end $$;

create or replace function app.submit_review(p_item uuid, p_reviewer uuid, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  r app.review_items;
  v_content jsonb;
begin
  select * into r from app.review_items where id = p_item for update;
  perform private.require(r.id is not null, 'Review item not found', 'P0002');
  perform private.require(r.preparer_id = auth.uid(), 'Only the preparer can submit this item');
  perform private.require(r.status in ('draft', 'returned'), 'Only draft or returned items can be submitted', '22023');
  perform private.require(p_reviewer <> r.preparer_id, 'The preparer cannot review their own work', '22023');
  perform private.require(exists (select 1 from app.engagement_members em
                                  join app.tenant_memberships tm on tm.tenant_id = em.tenant_id and tm.user_id = em.user_id
                                  where em.engagement_id = r.engagement_id and em.user_id = p_reviewer
                                    and em.role = 'reviewer' and em.removed_at is null and tm.status = 'active'),
                          'The selected reviewer does not hold the reviewer role on this engagement', '22023');
  -- Freeze: the request content plus a snapshot of the object as it stands now.
  v_content := jsonb_build_object('request', r.content,
                                  'object', private.object_snapshot(r.object_type, r.object_id));
  update app.review_items
     set status = 'submitted', reviewer_id = p_reviewer, submitted_at = now(),
         content = v_content, content_sha256 = private.sha256_jsonb(v_content)
   where id = p_item;
  perform private.add_review_event(r, r.status, 'submitted', p_note);
end $$;

create or replace function app.start_review(p_item uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r app.review_items;
begin
  select * into r from app.review_items where id = p_item for update;
  perform private.require(r.id is not null, 'Review item not found', 'P0002');
  perform private.require(r.reviewer_id = auth.uid()
                          and private.has_engagement_role(r.engagement_id, '{reviewer}'),
                          'Only the assigned reviewer can start this review');
  perform private.require(r.status = 'submitted', 'Only submitted items can be taken into review', '22023');
  update app.review_items set status = 'in_review' where id = p_item;
  perform private.add_review_event(r, r.status, 'in_review', null);
end $$;

-- Reviewer records completion of the review (recommendation to approve). Required before approval.
create or replace function app.complete_review(p_item uuid, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare r app.review_items;
begin
  select * into r from app.review_items where id = p_item for update;
  perform private.require(r.id is not null, 'Review item not found', 'P0002');
  perform private.require(r.reviewer_id = auth.uid()
                          and private.has_engagement_role(r.engagement_id, '{reviewer}'),
                          'Only the assigned reviewer can complete this review');
  perform private.require(r.status = 'in_review', 'Item is not in review', '22023');
  perform private.require(length(trim(coalesce(p_note, ''))) > 0, 'A review conclusion is required', '22023');
  perform private.require(not exists (select 1 from app.review_comments c where c.review_item_id = p_item
                                      and c.kind = 'query' and c.resolved_at is null),
                          'Resolve all open queries before completing the review', '22023');
  update app.review_items set reviewed_at = now() where id = p_item;
  insert into app.review_comments (review_item_id, tenant_id, client_id, kind, body, author_id)
  values (r.id, r.tenant_id, r.client_id, 'comment', 'Review completed: ' || trim(p_note), auth.uid());
end $$;

create or replace function app.return_review(p_item uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare r app.review_items;
begin
  select * into r from app.review_items where id = p_item for update;
  perform private.require(r.id is not null, 'Review item not found', 'P0002');
  perform private.require((r.reviewer_id = auth.uid() and private.has_engagement_role(r.engagement_id, '{reviewer}'))
                          or (private.has_engagement_role(r.engagement_id, '{approver}') and auth.uid() <> r.preparer_id),
                          'Only the reviewer or an approver can return this item');
  perform private.require(r.status in ('submitted', 'in_review'), 'Only items under review can be returned', '22023');
  perform private.require(length(trim(coalesce(p_reason, ''))) > 0, 'A reason is required', '22023');
  update app.review_items set status = 'returned', reviewed_at = null where id = p_item;
  perform private.add_review_event(r, r.status, 'returned', trim(p_reason));
end $$;

create or replace function app.reject_review(p_item uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare r app.review_items;
begin
  select * into r from app.review_items where id = p_item for update;
  perform private.require(r.id is not null, 'Review item not found', 'P0002');
  perform private.require((r.reviewer_id = auth.uid() and private.has_engagement_role(r.engagement_id, '{reviewer}'))
                          or (private.has_engagement_role(r.engagement_id, '{approver}') and auth.uid() <> r.preparer_id),
                          'Only the reviewer or an approver can reject this item');
  perform private.require(r.status in ('submitted', 'in_review'), 'Only items under review can be rejected', '22023');
  perform private.require(length(trim(coalesce(p_reason, ''))) > 0, 'A reason is required', '22023');
  update app.review_items set status = 'rejected', closed_reason = trim(p_reason) where id = p_item;
  perform private.add_review_event(r, r.status, 'rejected', trim(p_reason));
end $$;

create or replace function app.approve_review(p_item uuid, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  r app.review_items;
  v_min smallint;
  v_now jsonb;
begin
  select * into r from app.review_items where id = p_item for update;
  perform private.require(r.id is not null, 'Review item not found', 'P0002');
  perform private.require(private.has_engagement_role(r.engagement_id, '{approver}'),
                          'Only approvers on this engagement can approve');
  perform private.require(private.mfa_ok(), 'Multi-factor authentication is required to approve');
  perform private.require(auth.uid() <> r.preparer_id, 'The preparer cannot approve their own work');
  perform private.require(r.status = 'in_review', 'Only items in review can be approved', '22023');
  perform private.require(r.reviewed_at is not null, 'The reviewer has not completed the review', '22023');
  select min_distinct_signoffs into v_min from app.tenants where id = r.tenant_id;
  perform private.require(v_min = 2 or auth.uid() <> r.reviewer_id,
                          'Reviewer and approver must be different people in this organisation');
  perform private.require(not exists (select 1 from app.review_comments c where c.review_item_id = p_item
                                      and c.kind = 'query' and c.resolved_at is null),
                          'Resolve all open queries before approval', '22023');
  -- The object must not have changed since submission.
  v_now := jsonb_build_object('request', r.content->'request',
                              'object', private.object_snapshot(r.object_type, r.object_id));
  perform private.require(private.sha256_jsonb(v_now) = r.content_sha256,
                          'The item changed after submission; return it for resubmission', '22023');

  update app.review_items set status = 'approved', approver_id = auth.uid(), approved_at = now()
   where id = p_item;
  perform private.add_review_event(r, r.status, 'approved', p_note);
  if v_min = 2 and auth.uid() = r.reviewer_id then
    insert into app.audit_log (tenant_id, client_id, actor_id, action, table_name, row_id, after)
    values (r.tenant_id, r.client_id, auth.uid(), 'SOD_EXCEPTION', 'review_items', r.id::text,
            jsonb_build_object('reason', 'Reviewer also approved under the two-signoff setting'));
  end if;

  -- Apply the approved effect.
  if r.object_type like 'period_%' then
    perform set_config('app.period_transition', 'on', true);
    update app.reporting_periods
       set status = case r.object_type when 'period_lock' then 'locked'::app.period_status
                                       when 'period_reopen' then 'open'::app.period_status
                                       when 'period_close' then 'closed'::app.period_status end,
           locked_by = case when r.object_type = 'period_lock' then auth.uid() else locked_by end,
           locked_at = case when r.object_type = 'period_lock' then now() else locked_at end,
           closed_at = case when r.object_type = 'period_close' then now() else closed_at end
     where id = r.object_id;
    perform set_config('app.period_transition', 'off', true);
  end if;
end $$;

-- Queries: raised as comments of kind 'query'; preparer answers with kind 'response' (parent_id);
-- the query author, the reviewer or an approver resolves.
create or replace function app.resolve_query(p_comment uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  c app.review_comments;
  r app.review_items;
begin
  select * into c from app.review_comments where id = p_comment for update;
  perform private.require(c.id is not null and c.kind = 'query', 'Query not found', 'P0002');
  perform private.require(c.resolved_at is null, 'Query already resolved', '22023');
  select * into r from app.review_items where id = c.review_item_id;
  perform private.require(r.status in ('draft', 'submitted', 'in_review', 'returned'), 'Review is closed', '22023');
  perform private.require(c.author_id = auth.uid()
                          or (r.reviewer_id = auth.uid() and private.has_engagement_role(r.engagement_id, '{reviewer}'))
                          or (private.has_engagement_role(r.engagement_id, '{approver}') and auth.uid() <> r.preparer_id),
                          'Only the query author, the reviewer or an approver can resolve a query');
  perform private.require(exists (select 1 from app.review_comments x where x.parent_id = c.id and x.kind = 'response'),
                          'A query needs a response before it is resolved', '22023');
  update app.review_comments set resolved_at = now(), resolved_by = auth.uid() where id = p_comment;
end $$;

-- ---------------------------------------------------------------------------
-- Evidence registration (the API uploads to Storage as the user, then registers the object)
-- ---------------------------------------------------------------------------
create or replace function app.register_evidence(
  p_engagement uuid, p_period uuid, p_storage_path text, p_original_filename text, p_content_type text,
  p_sha256 text, p_size bigint, p_purpose text, p_description text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  e app.engagements;
  v_obj_size bigint;
  v_id uuid;
begin
  select * into e from app.engagements where id = p_engagement;
  perform private.require(e.id is not null and e.status = 'active', 'Engagement not found or archived', 'P0002');
  perform private.require(private.has_engagement_role(p_engagement, '{manager,preparer,reviewer,approver,model_validator}'),
                          'Your role on this engagement cannot add evidence');
  if p_period is not null then
    perform private.require(exists (select 1 from app.reporting_periods
                                    where id = p_period and engagement_id = p_engagement and status <> 'closed'),
                            'Period not found on this engagement, or closed', '22023');
  end if;
  select (o.metadata->>'size')::bigint into v_obj_size
    from storage.objects o where o.bucket_id = 'client-files' and o.name = p_storage_path;
  perform private.require(v_obj_size is not null, 'Uploaded file not found in storage', 'P0002');
  perform private.require(v_obj_size = p_size, 'Stored file size does not match', '22023');
  insert into app.evidence_files (tenant_id, client_id, engagement_id, period_id, storage_path,
                                  original_filename, content_type, sha256, size_bytes, purpose,
                                  description, uploaded_by)
  values (e.tenant_id, e.client_id, p_engagement, p_period, p_storage_path, p_original_filename,
          p_content_type, lower(p_sha256), p_size, p_purpose, p_description, auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- Grants: functions callable by signed-in users only
-- ---------------------------------------------------------------------------
revoke all on all functions in schema app from public, anon;
grant execute on all functions in schema app to authenticated;
revoke all on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;
