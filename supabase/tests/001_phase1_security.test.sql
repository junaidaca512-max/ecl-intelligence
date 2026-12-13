-- ECL Intelligence | Phase 1 | Database security and governance tests (pgTAP)
-- Covers acceptance criteria P1-AC1 (client isolation), P1-AC2 (segregation of duties),
-- P1-AC3 (immutability), P1-AC4 (audit trail), P1-AC5 (evidence and storage), P1-AC6 (MFA),
-- P1-AC9 (period lock only via approved review).
-- Run: supabase test db

begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
select * from no_plan();

-- ---------------------------------------------------------------------------
-- Test helpers (live only inside this transaction)
-- ---------------------------------------------------------------------------
create schema tests;
grant usage on schema tests to authenticated, anon;

create function tests.login(p_user uuid, p_aal text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims',
                    json_build_object('sub', p_user, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;
grant execute on function tests.login(uuid, text) to authenticated, anon;

-- ---------------------------------------------------------------------------
-- Fixtures (as postgres). Two tenants; tenant 1 has two clients; tenant 2 has one.
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, aud, role, instance_id) values
  ('00000000-0000-4000-a000-0000000000a1', 'admin1@test.local',   'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
  ('00000000-0000-4000-a000-0000000000b1', 'manager@test.local',  'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
  ('00000000-0000-4000-a000-0000000000c1', 'preparer@test.local', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
  ('00000000-0000-4000-a000-0000000000d1', 'reviewer@test.local', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
  ('00000000-0000-4000-a000-0000000000e1', 'approver@test.local', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
  ('00000000-0000-4000-a000-0000000000f1', 'auditor@test.local',  'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
  ('00000000-0000-4000-a000-000000000011', 'viewer@test.local',   'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
  ('00000000-0000-4000-a000-000000000021', 'other@test.local',    'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
  ('00000000-0000-4000-a000-000000000031', 'outsider@test.local', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
  ('00000000-0000-4000-a000-000000000041', 'newbie@test.local',   'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000');

insert into app.profiles (user_id, full_name)
select id, split_part(email, '@', 1) from auth.users where email like '%@test.local';

insert into app.tenants (id, name, kind, created_by) values
  ('10000000-0000-4000-a000-000000000001', 'Firm One', 'audit_firm', '00000000-0000-4000-a000-0000000000a1'),
  ('10000000-0000-4000-a000-000000000002', 'Bank Two', 'bank_fi',    '00000000-0000-4000-a000-000000000031');

insert into app.tenant_memberships (tenant_id, user_id, role) values
  ('10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-0000000000a1', 'org_admin'),
  ('10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-0000000000b1', 'member'),
  ('10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-0000000000c1', 'member'),
  ('10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-0000000000d1', 'member'),
  ('10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-0000000000e1', 'member'),
  ('10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-0000000000f1', 'member'),
  ('10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000011', 'member'),
  ('10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000021', 'member'),
  ('10000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000031', 'org_admin');

insert into app.clients (id, tenant_id, name, created_by) values
  ('20000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000001', 'Client One',   '00000000-0000-4000-a000-0000000000a1'),
  ('20000000-0000-4000-a000-000000000002', '10000000-0000-4000-a000-000000000001', 'Client Two',   '00000000-0000-4000-a000-0000000000a1'),
  ('20000000-0000-4000-a000-000000000003', '10000000-0000-4000-a000-000000000002', 'Client Three', '00000000-0000-4000-a000-000000000031');

insert into app.entities (id, tenant_id, client_id, legal_name, jurisdiction, functional_currency, fiscal_year_end_month) values
  ('30000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000001', 'One Holdings', 'AE', 'AED', 12),
  ('30000000-0000-4000-a000-000000000002', '10000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000002', 'Two Trading',  'PK', 'PKR', 6),
  ('30000000-0000-4000-a000-000000000003', '10000000-0000-4000-a000-000000000002', '20000000-0000-4000-a000-000000000003', 'Three Bank',   'GB', 'GBP', 12);

insert into app.engagements (id, tenant_id, client_id, name, type, environment, created_by) values
  ('40000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000001', 'One FY26 audit',  'external_audit', 'corporate', '00000000-0000-4000-a000-0000000000a1'),
  ('40000000-0000-4000-a000-000000000002', '10000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000002', 'Two FY26 review', 'advisory',       'corporate', '00000000-0000-4000-a000-0000000000a1'),
  ('40000000-0000-4000-a000-000000000003', '10000000-0000-4000-a000-000000000002', '20000000-0000-4000-a000-000000000003', 'Three ECL',       'internal_ecl',   'banking',   '00000000-0000-4000-a000-000000000031');

insert into app.engagement_members (engagement_id, client_id, tenant_id, user_id, role, added_by) values
  ('40000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-0000000000b1', 'manager',          '00000000-0000-4000-a000-0000000000a1'),
  ('40000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-0000000000c1', 'preparer',         '00000000-0000-4000-a000-0000000000a1'),
  ('40000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-0000000000d1', 'reviewer',         '00000000-0000-4000-a000-0000000000a1'),
  ('40000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-0000000000d1', 'approver',         '00000000-0000-4000-a000-0000000000a1'),
  ('40000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-0000000000e1', 'approver',         '00000000-0000-4000-a000-0000000000a1'),
  ('40000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-0000000000f1', 'auditor_readonly', '00000000-0000-4000-a000-0000000000a1'),
  ('40000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000011', 'client_viewer',    '00000000-0000-4000-a000-0000000000a1'),
  ('40000000-0000-4000-a000-000000000002', '20000000-0000-4000-a000-000000000002', '10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000021', 'preparer',         '00000000-0000-4000-a000-0000000000a1');

-- =====================================================================
-- 1. Structure: RLS forced on every table; no DELETE grant to signed-in users; anon has nothing
-- =====================================================================
select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'app' and c.relkind = 'r' and not (c.relrowsecurity and c.relforcerowsecurity)),
          0, 'RLS is enabled and forced on every app table');
select is((select count(*)::int from information_schema.table_privileges
           where table_schema = 'app' and grantee = 'authenticated' and privilege_type in ('DELETE', 'TRUNCATE')),
          0, 'authenticated has no DELETE or TRUNCATE privilege on any app table');
select is((select count(*)::int from information_schema.table_privileges
           where table_schema = 'app' and grantee = 'anon'), 0, 'anon has no privilege on any app table');
select ok(not has_schema_privilege('anon', 'app', 'USAGE'), 'anon cannot use schema app');
select ok(not has_schema_privilege('authenticated', 'private', 'CREATE'), 'authenticated cannot create in schema private');
select is((select count(*)::int from information_schema.table_privileges
           where table_schema = 'app' and grantee = 'authenticated' and privilege_type = 'UPDATE'
             and table_name in ('review_items', 'review_events', 'audit_log', 'evidence_files', 'reporting_periods', 'review_comments')),
          0, 'workflow, evidence, period and log tables are not directly updatable');

-- =====================================================================
-- 2. Client isolation (P1-AC1)
-- =====================================================================
-- Preparer on Client One only
select tests.login('00000000-0000-4000-a000-0000000000c1');
set local role authenticated;
select results_eq('select legal_name from app.entities order by 1', array['One Holdings'],
                  'preparer sees only entities of the client they are engaged on');
select is((select count(*)::int from app.entities where client_id = '20000000-0000-4000-a000-000000000002'), 0,
          'preparer cannot read Client Two entities by id');
select is((select count(*)::int from app.clients), 1, 'preparer sees one client record');
select is((select count(*)::int from app.engagements), 1, 'preparer sees one engagement');
select is((select count(*)::int from app.tenants), 1, 'preparer sees only their own tenant');
select throws_ok($$insert into app.entities (tenant_id, client_id, legal_name, jurisdiction, functional_currency, fiscal_year_end_month)
                   values ('10000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000002', 'X', 'AE', 'AED', 12)$$,
                 '42501', null, 'preparer cannot insert an entity into another client');
select throws_ok($$insert into app.entities (tenant_id, client_id, legal_name, jurisdiction, functional_currency, fiscal_year_end_month)
                   values ('10000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000001', 'X', 'AE', 'AED', 12)$$,
                 '42501', null, 'preparer cannot create entities (manager or admin only)');
select is((select count(*)::int from app.audit_log), 0, 'preparer cannot read the audit log');
select is((select count(*)::int from app.profiles where user_id = '00000000-0000-4000-a000-0000000000e1'), 1,
          'preparer can read a colleague''s profile name');
reset role;

-- Other user, engaged on Client Two only
select tests.login('00000000-0000-4000-a000-000000000021');
set local role authenticated;
select results_eq('select legal_name from app.entities order by 1', array['Two Trading'],
                  'a member of Client Two sees only Client Two');
reset role;

-- Outsider in tenant 2
select tests.login('00000000-0000-4000-a000-000000000031', 'aal2');
set local role authenticated;
select is((select count(*)::int from app.clients where tenant_id = '10000000-0000-4000-a000-000000000001'), 0,
          'admin of another tenant sees no clients of tenant 1');
select is((select count(*)::int from app.tenant_memberships where tenant_id = '10000000-0000-4000-a000-000000000001'), 0,
          'admin of another tenant sees no memberships of tenant 1');
select is((select count(*)::int from app.profiles where user_id = '00000000-0000-4000-a000-0000000000c1'), 0,
          'users of another tenant cannot read profiles in tenant 1');
reset role;

-- Manager can create an entity for their client
select tests.login('00000000-0000-4000-a000-0000000000b1');
set local role authenticated;
select lives_ok($$insert into app.entities (tenant_id, client_id, legal_name, jurisdiction, functional_currency, fiscal_year_end_month)
                  values ('10000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000001', 'One Subsidiary', 'AE', 'AED', 12)$$,
                'engagement manager can add an entity to their client');
select throws_ok($$insert into app.entities (tenant_id, client_id, legal_name, jurisdiction, functional_currency, fiscal_year_end_month)
                   values ('10000000-0000-4000-a000-000000000002', '20000000-0000-4000-a000-000000000001', 'Mismatch', 'AE', 'AED', 12)$$,
                 null, 'an entity cannot claim a tenant that does not own the client');
reset role;

-- Ethical walls: tenant admin sees client list but not client data, unless the tenant allows it
select tests.login('00000000-0000-4000-a000-0000000000a1', 'aal2');
set local role authenticated;
select is((select count(*)::int from app.clients), 2, 'tenant admin sees both client records of the tenant');
select is((select count(*)::int from app.entities), 0, 'with ethical walls on, tenant admin sees no client entities');
select throws_ok($$insert into app.entities (tenant_id, client_id, legal_name, jurisdiction, functional_currency, fiscal_year_end_month)
                   values ('10000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000001', 'Walled', 'AE', 'AED', 12)$$,
                 '42501', null, 'with ethical walls on, tenant admin cannot add client data without an engagement role');
reset role;
update app.tenants set admins_see_all_clients = true where id = '10000000-0000-4000-a000-000000000001';
select tests.login('00000000-0000-4000-a000-0000000000a1', 'aal2');
set local role authenticated;
select is((select count(*)::int from app.entities), 3, 'with the switch on, tenant admin sees all client entities');
reset role;
update app.tenants set admins_see_all_clients = false where id = '10000000-0000-4000-a000-000000000001';

-- Removing a member revokes access immediately
update app.engagement_members set removed_at = now()
 where user_id = '00000000-0000-4000-a000-000000000021';
select tests.login('00000000-0000-4000-a000-000000000021');
set local role authenticated;
select is((select count(*)::int from app.entities), 0, 'a removed engagement member loses access');
reset role;
update app.engagement_members set removed_at = null where user_id = '00000000-0000-4000-a000-000000000021';

-- Deactivating a tenant membership revokes engagement access too
update app.tenant_memberships set status = 'archived' where user_id = '00000000-0000-4000-a000-000000000021';
select tests.login('00000000-0000-4000-a000-000000000021');
set local role authenticated;
select is((select count(*)::int from app.entities), 0, 'a deactivated organisation member loses client access');
reset role;
update app.tenant_memberships set status = 'active' where user_id = '00000000-0000-4000-a000-000000000021';

-- =====================================================================
-- 3. MFA for admin powers (P1-AC6)
-- =====================================================================
select tests.login('00000000-0000-4000-a000-0000000000a1', 'aal1');
set local role authenticated;
select throws_ok($$insert into app.clients (tenant_id, name, created_by)
                   values ('10000000-0000-4000-a000-000000000001', 'No MFA client', '00000000-0000-4000-a000-0000000000a1')$$,
                 '42501', null, 'admin without MFA cannot create a client');
select throws_ok($$select app.add_tenant_member('10000000-0000-4000-a000-000000000001', 'newbie@test.local')$$,
                 '42501', null, 'admin without MFA cannot add members');
reset role;
select tests.login('00000000-0000-4000-a000-0000000000a1', 'aal2');
set local role authenticated;
select lives_ok($$insert into app.clients (tenant_id, name, created_by)
                  values ('10000000-0000-4000-a000-000000000001', 'MFA client', '00000000-0000-4000-a000-0000000000a1')$$,
                'admin with MFA can create a client');
select lives_ok($$select app.add_tenant_member('10000000-0000-4000-a000-000000000001', 'NEWBIE@test.local')$$,
                'admin with MFA can add an existing user by e-mail (case-insensitive)');
select throws_ok($$select app.set_member_role('10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-0000000000a1', 'member', 'active')$$,
                 '22023', null, 'admin cannot demote themselves');
reset role;
select tests.login('00000000-0000-4000-a000-000000000041', 'aal1');
set local role authenticated;
select throws_ok($$select app.create_organisation('Newbie Org', 'corporate')$$, '42501', null,
                 'creating an organisation needs MFA');
reset role;
select tests.login('00000000-0000-4000-a000-000000000041', 'aal2');
set local role authenticated;
select isnt(app.create_organisation('Newbie Org', 'corporate'), null, 'a user with MFA can create an organisation');
select is((select role::text from app.tenant_memberships m join app.tenants t on t.id = m.tenant_id
           where t.name = 'Newbie Org' and m.user_id = '00000000-0000-4000-a000-000000000041'),
          'org_admin', 'the creator becomes its admin');
reset role;

-- =====================================================================
-- 4. Periods and the maker-checker workflow (P1-AC2, P1-AC3, P1-AC9)
-- =====================================================================
select tests.login('00000000-0000-4000-a000-0000000000f1');
set local role authenticated;
select throws_ok($$select app.create_reporting_period('40000000-0000-4000-a000-000000000001', '30000000-0000-4000-a000-000000000001',
                    'FY2026', '2026-01-01', '2026-12-31', '7f0a0000-0000-4000-8000-000000000009')$$,
                 '42501', null, 'read-only auditor cannot create a period');
reset role;

select tests.login('00000000-0000-4000-a000-0000000000c1');
set local role authenticated;
select throws_ok($$select app.create_reporting_period('40000000-0000-4000-a000-000000000001', '30000000-0000-4000-a000-000000000002',
                    'FY2026', '2026-01-01', '2026-12-31', '7f0a0000-0000-4000-8000-000000000009')$$,
                 '22023', null, 'a period cannot use an entity of another client');
select lives_ok($$select app.create_reporting_period('40000000-0000-4000-a000-000000000001', '30000000-0000-4000-a000-000000000001',
                   'FY2026', '2026-01-01', '2026-12-31', '7f0a0000-0000-4000-8000-000000000009')$$,
                'preparer creates a reporting period');
select throws_ok($$update app.reporting_periods set status = 'locked'$$, '42501', null,
                 'preparer cannot change period status directly');
select lives_ok($$select app.create_review_item('40000000-0000-4000-a000-000000000001', 'period_lock',
                   (select id from app.reporting_periods where tenant_id::text like '10000000-0000-4000-a000-%' and label = 'FY2026'), 'Lock FY2026')$$,
                'preparer raises a period lock request');
select throws_ok($$select app.create_review_item('40000000-0000-4000-a000-000000000001', 'period_lock',
                   (select id from app.reporting_periods where tenant_id::text like '10000000-0000-4000-a000-%' and label = 'FY2026'), 'Lock FY2026 again')$$,
                 '22023', null, 'only one open review item per period');
select throws_ok($$select app.submit_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'),
                   '00000000-0000-4000-a000-0000000000c1')$$, '22023', null, 'preparer cannot nominate themselves as reviewer');
select throws_ok($$select app.submit_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'),
                   '00000000-0000-4000-a000-0000000000f1')$$, '22023', null, 'reviewer must hold the reviewer role');
select lives_ok($$select app.submit_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'),
                  '00000000-0000-4000-a000-0000000000d1', 'Ready for review')$$, 'preparer submits to the reviewer');
select is((select length(content_sha256) from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'), 64,
          'submission freezes the content with a SHA-256 hash');
select throws_ok($$select app.update_reporting_period((select id from app.reporting_periods where tenant_id::text like '10000000-0000-4000-a000-%' and label = 'FY2026'),
                   'FY2026x', '2026-01-01', '2026-12-31')$$, '22023', null, 'a period under review cannot be edited');
reset role;

-- Approver cannot approve before the reviewer has reviewed
select tests.login('00000000-0000-4000-a000-0000000000e1', 'aal2');
set local role authenticated;
select throws_ok($$select app.approve_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'))$$,
                 '22023', null, 'approval needs the item to be in review');
reset role;

select tests.login('00000000-0000-4000-a000-0000000000d1');
set local role authenticated;
select lives_ok($$select app.start_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'))$$,
                'reviewer takes the item into review');
select lives_ok($$insert into app.review_comments (review_item_id, tenant_id, client_id, kind, body, author_id)
                  select id, tenant_id, client_id, 'query', 'Why is the comparative missing?', '00000000-0000-4000-a000-0000000000d1'
                  from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'$$, 'reviewer raises a query');
select throws_ok($$select app.complete_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'), 'OK')$$,
                 '22023', null, 'review cannot complete with an open query');
select throws_ok($$select app.resolve_query((select id from app.review_comments where kind = 'query'))$$,
                 '22023', null, 'a query needs a response before resolution');
reset role;

select tests.login('00000000-0000-4000-a000-0000000000c1');
set local role authenticated;
select lives_ok($$insert into app.review_comments (review_item_id, tenant_id, client_id, parent_id, kind, body, author_id)
                  select r.id, r.tenant_id, r.client_id, c.id, 'response', 'First period on the platform.', '00000000-0000-4000-a000-0000000000c1'
                  from app.review_items r join app.review_comments c on c.review_item_id = r.id and c.kind = 'query'
                  where r.title = 'Lock FY2026'$$, 'preparer responds to the query');
select throws_ok($$update app.review_comments set body = 'edited' where kind = 'query'$$, '42501', null,
                 'comments cannot be edited directly');
reset role;

select tests.login('00000000-0000-4000-a000-0000000000d1');
set local role authenticated;
select lives_ok($$select app.resolve_query((select id from app.review_comments where kind = 'query'))$$,
                'reviewer resolves the answered query');
select lives_ok($$select app.complete_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'), 'Period set-up agreed')$$,
                'reviewer completes the review');
-- reviewer also holds the approver role, but the tenant requires three distinct people
select throws_ok($$select app.approve_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'))$$,
                 '42501', null, 'reviewer cannot also approve when three sign-offs are required');
reset role;

select tests.login('00000000-0000-4000-a000-0000000000c1', 'aal2');
set local role authenticated;
select throws_ok($$select app.approve_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'))$$,
                 '42501', null, 'preparer cannot approve their own work');
reset role;

select tests.login('00000000-0000-4000-a000-0000000000e1', 'aal1');
set local role authenticated;
select throws_ok($$select app.approve_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'))$$,
                 '42501', null, 'approval without MFA is refused');
reset role;

select tests.login('00000000-0000-4000-a000-0000000000e1', 'aal2');
set local role authenticated;
select lives_ok($$select app.approve_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'), 'Approved')$$,
                'approver with MFA approves');
select is((select status::text from app.reporting_periods where tenant_id::text like '10000000-0000-4000-a000-%' and label = 'FY2026'), 'locked',
          'approval locks the period');
select is((select array_agg(e.to_status::text order by e.id) from app.review_events e
           join app.review_items r on r.id = e.review_item_id where r.title = 'Lock FY2026'),
          array['draft', 'submitted', 'in_review', 'approved'], 'every transition is in the review history');
reset role;

select tests.login('00000000-0000-4000-a000-0000000000c1');
set local role authenticated;
select throws_ok($$select app.update_reporting_period((select id from app.reporting_periods where tenant_id::text like '10000000-0000-4000-a000-%' and label = 'FY2026'),
                   'FY2026x', '2026-01-01', '2026-12-31')$$, '22023', null, 'a locked period cannot be edited');
reset role;

-- Immutability holds even for the database owner
select throws_ok($$update app.review_items set title = 'tampered' where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'$$,
                 'P0001', null, 'an approved review item cannot be changed, even by the owner');
select throws_ok($$delete from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'$$,
                 'P0001', null, 'an approved review item cannot be deleted, even by the owner');
select throws_ok($$update app.reporting_periods set label = 'tampered' where tenant_id::text like '10000000-0000-4000-a000-%' and label = 'FY2026'$$,
                 'P0001', null, 'a locked period cannot be edited, even by the owner');
select throws_ok($$update app.reporting_periods set status = 'open' where tenant_id::text like '10000000-0000-4000-a000-%' and label = 'FY2026'$$,
                 'P0001', null, 'period status cannot move outside an approved review');

-- Client viewer sees the approved item but none of the review discussion
select tests.login('00000000-0000-4000-a000-000000000011');
set local role authenticated;
select is((select count(*)::int from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026'), 1,
          'client viewer sees the approved item');
select is((select count(*)::int from app.review_comments), 0, 'client viewer cannot read review comments');
select is((select count(*)::int from app.review_events), 0, 'client viewer cannot read review history');
reset role;

-- Two-signoff tenants: reviewer may also approve, logged as an exception
select tests.login('00000000-0000-4000-a000-0000000000c1');
set local role authenticated;
select lives_ok($$select app.create_review_item('40000000-0000-4000-a000-000000000001', 'period_reopen',
                   (select id from app.reporting_periods where tenant_id::text like '10000000-0000-4000-a000-%' and label = 'FY2026'), 'Reopen FY2026')$$, 'preparer raises a reopen request');
select lives_ok($$select app.submit_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Reopen FY2026'),
                  '00000000-0000-4000-a000-0000000000d1')$$, 'submitted');
reset role;
update app.tenants set min_distinct_signoffs = 2 where id = '10000000-0000-4000-a000-000000000001';
select tests.login('00000000-0000-4000-a000-0000000000d1', 'aal2');
set local role authenticated;
select lives_ok($$select app.start_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Reopen FY2026'))$$, 'in review');
select lives_ok($$select app.complete_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Reopen FY2026'), 'Agreed')$$, 'reviewed');
select lives_ok($$select app.approve_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Reopen FY2026'))$$,
                'with two sign-offs allowed, the reviewer can approve');
reset role;
select is((select count(*)::int from app.audit_log where tenant_id::text like '10000000-0000-4000-a000-%' and action = 'SOD_EXCEPTION'), 1,
          'the two-sign-off approval is logged as a segregation exception');
select is((select status::text from app.reporting_periods where tenant_id::text like '10000000-0000-4000-a000-%' and label = 'FY2026'), 'open', 'approved reopen opens the period');

-- Returned and rejected paths
select tests.login('00000000-0000-4000-a000-0000000000c1');
set local role authenticated;
select lives_ok($$select app.create_review_item('40000000-0000-4000-a000-000000000001', 'period_lock',
                   (select id from app.reporting_periods where tenant_id::text like '10000000-0000-4000-a000-%' and label = 'FY2026'), 'Lock FY2026 v2')$$, 'new lock request (version 2)');
select is((select object_version from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026 v2'), 2, 'a new request gets the next version number');
select lives_ok($$select app.submit_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026 v2'),
                  '00000000-0000-4000-a000-0000000000d1')$$, 'submitted');
reset role;
select tests.login('00000000-0000-4000-a000-0000000000d1');
set local role authenticated;
select throws_ok($$select app.return_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026 v2'), ' ')$$,
                 '22023', null, 'returning needs a reason');
select lives_ok($$select app.return_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026 v2'), 'Add the comparative')$$,
                'reviewer returns for amendment');
reset role;
select tests.login('00000000-0000-4000-a000-0000000000c1');
set local role authenticated;
select lives_ok($$select app.submit_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026 v2'),
                  '00000000-0000-4000-a000-0000000000d1')$$, 'preparer resubmits after amendment');
reset role;
select tests.login('00000000-0000-4000-a000-0000000000d1');
set local role authenticated;
select lives_ok($$select app.reject_review((select id from app.review_items where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026 v2'), 'Wrong period')$$,
                'reviewer rejects');
reset role;
select throws_ok($$update app.review_items set status = 'draft' where tenant_id::text like '10000000-0000-4000-a000-%' and title = 'Lock FY2026 v2'$$,
                 'P0001', null, 'a rejected item is final');

-- =====================================================================
-- 5. Audit trail (P1-AC4) and append-only logs
-- =====================================================================
select ok((select count(*) from app.audit_log where tenant_id::text like '10000000-0000-4000-a000-%' and table_name = 'reporting_periods' and action = 'UPDATE'
           and before->>'status' = 'open' and after->>'status' = 'locked') = 1,
          'the period lock is in the audit log with before and after values');
select ok((select count(*) from app.audit_log where tenant_id::text like '10000000-0000-4000-a000-%' and table_name = 'review_items'
           and actor_id = '00000000-0000-4000-a000-0000000000e1') >= 1, 'the approver is recorded as actor');
select throws_ok($$delete from app.audit_log$$, 'P0001', null, 'audit log rows cannot be deleted, even by the owner');
select throws_ok($$update app.audit_log set action = 'x'$$, 'P0001', null, 'audit log rows cannot be updated');
select throws_ok($$truncate app.audit_log$$, 'P0001', null, 'audit log cannot be truncated');
select throws_ok($$delete from app.review_events$$, 'P0001', null, 'review history cannot be deleted');

select tests.login('00000000-0000-4000-a000-0000000000b1');
set local role authenticated;
select ok((select count(*) from app.audit_log where client_id = '20000000-0000-4000-a000-000000000001') > 0,
          'engagement manager can read the audit log of their client');
select is((select count(*)::int from app.audit_log where client_id = '20000000-0000-4000-a000-000000000002'), 0,
          'engagement manager cannot read the audit log of another client');
reset role;

-- =====================================================================
-- 6. Storage and evidence (P1-AC5)
-- =====================================================================
select tests.login('00000000-0000-4000-a000-0000000000c1');
set local role authenticated;
select lives_ok($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('client-files',
                  '10000000-0000-4000-a000-000000000001/20000000-0000-4000-a000-000000000001/evidence/tb.csv',
                  '00000000-0000-4000-a000-0000000000c1', '{"size": 120}')$$,
                'preparer can upload under their client path');
select throws_ok($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('client-files',
                   '10000000-0000-4000-a000-000000000001/20000000-0000-4000-a000-000000000002/evidence/x.csv',
                   '00000000-0000-4000-a000-0000000000c1', '{"size": 1}')$$,
                 '42501', null, 'preparer cannot upload under another client path');
select throws_ok($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('client-files',
                   'not-a-uuid/evidence/x.csv', '00000000-0000-4000-a000-0000000000c1', '{"size": 1}')$$,
                 '42501', null, 'malformed paths are refused');
select throws_ok($$select app.register_evidence('40000000-0000-4000-a000-000000000001', null,
                   '10000000-0000-4000-a000-000000000001/20000000-0000-4000-a000-000000000001/evidence/tb.csv',
                   'tb.csv', 'text/csv', repeat('a', 64), 999, 'evidence')$$,
                 '22023', null, 'evidence size must match the stored object');
select lives_ok($$select app.register_evidence('40000000-0000-4000-a000-000000000001', null,
                  '10000000-0000-4000-a000-000000000001/20000000-0000-4000-a000-000000000001/evidence/tb.csv',
                  'tb.csv', 'text/csv', repeat('a', 64), 120, 'evidence')$$, 'preparer registers the evidence file');
reset role;
select throws_ok($$update app.evidence_files set original_filename = 'x'$$, 'P0001', null, 'evidence records are immutable');

select tests.login('00000000-0000-4000-a000-0000000000f1');
set local role authenticated;
select is((select count(*)::int from app.evidence_files), 1, 'auditor can see the evidence');
select is((select count(*)::int from storage.objects where bucket_id = 'client-files'), 1, 'auditor can read the stored file');
select throws_ok($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('client-files',
                   '10000000-0000-4000-a000-000000000001/20000000-0000-4000-a000-000000000001/evidence/a.csv',
                   '00000000-0000-4000-a000-0000000000f1', '{"size": 1}')$$, '42501', null, 'read-only auditor cannot upload');
reset role;

select tests.login('00000000-0000-4000-a000-000000000011');
set local role authenticated;
select is((select count(*)::int from app.evidence_files), 0, 'client viewer cannot see working evidence');
select is((select count(*)::int from storage.objects where bucket_id = 'client-files'), 0, 'client viewer cannot read working files');
reset role;

select tests.login('00000000-0000-4000-a000-000000000021');
set local role authenticated;
select is((select count(*)::int from storage.objects where bucket_id = 'client-files'), 0,
          'a user on another client cannot read the file');
reset role;

-- =====================================================================
-- 7. Reference data
-- =====================================================================
select ok((select count(*) from app.standard_references where verified_at is null) > 0,
          'IFRS citations are seeded as unverified until a technical reviewer signs them off');
select is((select count(*)::int from app.currencies where code in ('AED', 'PKR', 'SAR', 'USD', 'EUR', 'GBP', 'KWD')), 7,
          'key currencies are present');
select is((select minor_units from app.currencies where code = 'KWD'), 3::smallint, 'KWD has three minor units');

select * from finish();
rollback;
