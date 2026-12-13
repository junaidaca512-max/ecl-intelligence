-- ECL Intelligence | Phase 1 | Storage bucket and policies
-- Object names must be '{tenant_id}/{client_id}/...'. Files are immutable: no update or delete.

insert into storage.buckets (id, name, public, file_size_limit)
values ('client-files', 'client-files', false, 52428800)
on conflict (id) do update set public = false;

create or replace function private.try_uuid(p text)
returns uuid language sql immutable set search_path = '' as $$
  select case when p ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then p::uuid end;
$$;

-- True when the caller may upload into this tenant/client path.
create or replace function private.can_upload(p_tenant uuid, p_client uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from app.clients c where c.id = p_client and c.tenant_id = p_tenant
                 and c.status = 'active')
     and exists (select 1 from app.engagements e
                 where e.client_id = p_client and e.status = 'active'
                   and private.has_engagement_role(e.id, '{manager,preparer,reviewer,approver,model_validator}'));
$$;

grant execute on function private.try_uuid(text), private.can_upload(uuid, uuid) to authenticated;
revoke all on function private.try_uuid(text), private.can_upload(uuid, uuid) from public, anon;

create policy client_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'client-files'
              and owner_id = auth.uid()::text
              and private.can_upload(private.try_uuid((storage.foldername(name))[1]),
                                     private.try_uuid((storage.foldername(name))[2])));

-- Read only objects registered as evidence that the caller can see under app.evidence_files RLS.
-- The uploader can also read an object they have just uploaded, before it is registered.
create policy client_files_read on storage.objects for select to authenticated
  using (bucket_id = 'client-files' and (
           exists (select 1 from app.evidence_files ef
                   where ef.storage_bucket = objects.bucket_id and ef.storage_path = objects.name)
           or (owner_id = auth.uid()::text
               and private.can_upload(private.try_uuid((storage.foldername(name))[1]),
                                      private.try_uuid((storage.foldername(name))[2])))));
-- No update or delete policy: stored files are immutable. Retention purge runs as a privileged job.
