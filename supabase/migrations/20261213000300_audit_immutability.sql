-- ECL Intelligence | Phase 1 | Audit trail and immutability
-- * Every insert/update on business tables is written to app.audit_log with before/after values.
-- * audit_log, review_events and evidence_files are append-only for every role, including owners.
-- * Approved review items cannot change, except approved -> superseded by app.supersede_review().
-- * Locked and closed periods cannot change except through app.* period functions.

-- ---------------------------------------------------------------------------
-- Audit writer
-- ---------------------------------------------------------------------------
create or replace function private.write_audit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_row       jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  v_tenant    uuid;
  v_request   text;
begin
  v_tenant := coalesce((v_row->>'tenant_id')::uuid,
                       case when tg_table_name = 'tenants' then (v_row->>'id')::uuid end);
  begin
    v_request := current_setting('app.request_id', true);
  exception when others then v_request := null;
  end;
  insert into app.audit_log (tenant_id, client_id, actor_id, action, table_name, row_id,
                             before, after, request_id)
  values (v_tenant,
          nullif(v_row->>'client_id', '')::uuid,
          auth.uid(),
          tg_op,
          tg_table_name,
          coalesce(v_row->>'id', v_row->>'user_id', v_row->>'engagement_id'),
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end,
          nullif(v_request, ''));
  return null;
end $$;

-- Business event writer for actions that are not row changes (exports, downloads, logins).
create or replace function app.log_event(p_action text, p_tenant uuid, p_client uuid,
                                         p_details jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_action !~ '^[A-Z_]{3,40}$' then
    raise exception 'Invalid audit action %', p_action using errcode = '22023';
  end if;
  if p_client is not null and not private.has_client_access(p_client) then
    raise exception 'No access to client' using errcode = '42501';
  end if;
  if p_client is null and not private.is_tenant_member(p_tenant) then
    raise exception 'No access to tenant' using errcode = '42501';
  end if;
  insert into app.audit_log (tenant_id, client_id, actor_id, action, after, request_id)
  values (p_tenant, p_client, auth.uid(), p_action, p_details,
          nullif(current_setting('app.request_id', true), ''));
end $$;

do $$
declare t text;
begin
  foreach t in array array['tenants','profiles','tenant_memberships','clients','entities','engagements',
                           'engagement_members','reporting_periods','review_items','review_comments',
                           'evidence_files','standard_references']
  loop
    execute format('create trigger audit after insert or update or delete on app.%I
                    for each row execute function private.write_audit()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Append-only tables
-- ---------------------------------------------------------------------------
create or replace function private.forbid_change()
returns trigger language plpgsql as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = 'P0001';
end $$;

create trigger append_only before update or delete on app.audit_log
  for each row execute function private.forbid_change();
create trigger append_only before update or delete on app.review_events
  for each row execute function private.forbid_change();
create trigger append_only before update or delete on app.evidence_files
  for each row execute function private.forbid_change();
create trigger append_only_truncate before truncate on app.audit_log
  for each statement execute function private.forbid_change();
create trigger append_only_truncate before truncate on app.review_events
  for each statement execute function private.forbid_change();
create trigger append_only_truncate before truncate on app.evidence_files
  for each statement execute function private.forbid_change();

-- ---------------------------------------------------------------------------
-- Approved review items are immutable
-- ---------------------------------------------------------------------------
create or replace function private.protect_review_item()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Review items are never deleted' using errcode = 'P0001';
  end if;
  if old.status in ('approved', 'superseded', 'rejected') then
    if old.status = 'approved' and new.status = 'superseded'
       and current_setting('app.allow_supersede', true) = 'on'
       and (to_jsonb(new) - 'status') = (to_jsonb(old) - 'status') then
      return new;
    end if;
    raise exception 'Review item % is % and cannot be changed; create a new version',
      old.id, old.status using errcode = 'P0001';
  end if;
  -- Frozen content cannot change after submission.
  if old.status <> 'draft' and old.status <> 'returned'
     and (new.content is distinct from old.content or new.content_sha256 is distinct from old.content_sha256) then
    raise exception 'Content of a submitted review item cannot change' using errcode = 'P0001';
  end if;
  -- Identity columns never change.
  if new.preparer_id <> old.preparer_id or new.object_id <> old.object_id
     or new.object_type <> old.object_type or new.object_version <> old.object_version
     or new.client_id <> old.client_id or new.tenant_id <> old.tenant_id
     or new.engagement_id <> old.engagement_id then
    raise exception 'Review item identity cannot change' using errcode = 'P0001';
  end if;
  return new;
end $$;

create trigger protect before update or delete on app.review_items
  for each row execute function private.protect_review_item();

-- Resolved queries and comment text are immutable; only resolution fields may be set once.
create or replace function private.protect_comment()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Review comments are never deleted' using errcode = 'P0001';
  end if;
  if new.body <> old.body or new.kind <> old.kind or new.author_id <> old.author_id
     or new.review_item_id <> old.review_item_id or old.resolved_at is not null then
    raise exception 'Review comments cannot be edited' using errcode = 'P0001';
  end if;
  return new;
end $$;

create trigger protect before update or delete on app.review_comments
  for each row execute function private.protect_comment();

-- ---------------------------------------------------------------------------
-- Periods: locked/closed periods cannot be edited; status moves only via app functions
-- ---------------------------------------------------------------------------
create or replace function private.protect_period()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Reporting periods are never deleted' using errcode = 'P0001';
  end if;
  if old.status = 'closed' then
    raise exception 'Closed period % cannot be changed', old.label using errcode = 'P0001';
  end if;
  if new.status is distinct from old.status
     and coalesce(current_setting('app.period_transition', true), '') <> 'on' then
    raise exception 'Period status changes only through an approved review' using errcode = 'P0001';
  end if;
  if old.status = 'locked' and new.status = 'locked' then
    raise exception 'Locked period % cannot be edited', old.label using errcode = 'P0001';
  end if;
  return new;
end $$;

create trigger protect before update or delete on app.reporting_periods
  for each row execute function private.protect_period();

-- Archived tenants/clients/engagements cannot be modified except to re-activate (admin only via RLS).
