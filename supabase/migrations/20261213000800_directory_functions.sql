-- ECL Intelligence | Phase 1 | People directory functions
-- auth.users is not readable by signed-in users. These functions expose only what each role needs.

-- Admins: full member list with e-mail and MFA enrolment status.
create or replace function app.member_directory(p_tenant uuid)
returns table (user_id uuid, email text, full_name text, job_title text, role app.tenant_role,
               status app.record_status, mfa_enrolled boolean, last_sign_in_at timestamptz,
               invited_pending boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require(private.is_tenant_admin(p_tenant), 'Only organisation admins can see the member directory');
  return query
    select m.user_id, u.email::text, p.full_name, p.job_title, m.role, m.status,
           exists (select 1 from auth.mfa_factors f where f.user_id = m.user_id and f.status = 'verified'),
           u.last_sign_in_at,
           (u.email_confirmed_at is null and u.invited_at is not null)
      from app.tenant_memberships m
      join auth.users u on u.id = m.user_id
      left join app.profiles p on p.user_id = m.user_id
     where m.tenant_id = p_tenant
     order by m.status, coalesce(p.full_name, u.email::text);
end $$;

-- Any active member: colleagues' names, so managers can staff engagements and preparers can pick a
-- reviewer. No e-mail addresses.
create or replace function app.colleagues(p_tenant uuid)
returns table (user_id uuid, full_name text, job_title text)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require(private.is_tenant_member(p_tenant), 'Not a member of this organisation');
  return query
    select m.user_id, coalesce(p.full_name, '(profile not completed)'), p.job_title
      from app.tenant_memberships m
      left join app.profiles p on p.user_id = m.user_id
     where m.tenant_id = p_tenant and m.status = 'active'
     order by 2;
end $$;

-- Whether an e-mail already belongs to a platform user (admins only; used before sending invites).
create or replace function app.user_exists(p_tenant uuid, p_email text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require(private.is_tenant_admin(p_tenant), 'Only organisation admins can check users');
  return exists (select 1 from auth.users where lower(email) = lower(trim(p_email)));
end $$;

revoke all on function app.member_directory(uuid), app.colleagues(uuid), app.user_exists(uuid, text) from public, anon;
grant execute on function app.member_directory(uuid), app.colleagues(uuid), app.user_exists(uuid, text) to authenticated;
