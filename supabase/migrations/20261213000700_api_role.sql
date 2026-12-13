-- ECL Intelligence | Phase 1 | Database login role for the API service
-- The API connects as ecl_api and, for every request, switches to the "authenticated" role with the
-- verified user's JWT claims, so row level security applies to every query it makes.
-- ecl_api has no privileges of its own (NOINHERIT) and cannot bypass RLS.
-- Its password is set outside migrations (deploy secret), e.g. ALTER ROLE ecl_api PASSWORD '...'.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'ecl_api') then
    create role ecl_api login noinherit nobypassrls;
  end if;
end $$;
grant authenticated to ecl_api;
grant usage on schema app to ecl_api;   -- needed only to resolve names before SET ROLE
