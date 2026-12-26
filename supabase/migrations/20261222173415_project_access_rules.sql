-- Project access rules
--
-- 88 tables still carried the demo rule "<table>_demo_all", open to anyone holding the public key: files, API keys,
-- share links, store orders, licences and the rest. Each now belongs to the members of its project.
--   * Tables without a project_id follow the row they hang off (a version follows its asset, and so on).
--   * Rows saved without a project are no longer visible to anyone but the server.
--   * Public pages (galleries, creator pages, file delivery, the store, the REST API) read through the server, which
--     needs SUPABASE_SERVICE_ROLE_KEY. Shared links read through shared_link_content().
--
-- Set that key on the deployment first, then push this together with the matching code. Without the key, public
-- galleries, delivery links and the REST API stop answering.

-- @up

-- The migration ledger was writable with the public key.
revoke all on assets.geiger_migrations from anon, authenticated;
alter table assets.geiger_migrations enable row level security;

-- A project's members, except people whose Assets access was taken away. No grant yet means they haven't opened it.
create or replace function assets.can_access_project(p_project uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_project_member(p_project) and (
    not exists (
      select 1 from assets.role_grants g where g.project_id = p_project and g.user_id = auth.uid()
    )
    or exists (
      select 1 from assets.role_grants g
       where g.project_id = p_project and g.user_id = auth.uid() and g.status = 'active' and g.deleted_at is null
    )
  );
$$;

revoke all on function assets.can_access_project(uuid) from public, anon;
grant execute on function assets.can_access_project(uuid) to authenticated, service_role;

-- Every open table that has a project_id.
do $$
declare
  t text;
begin
  for t in
    select p.tablename
      from pg_policies p
      join information_schema.columns c
        on c.table_schema = p.schemaname and c.table_name = p.tablename and c.column_name = 'project_id'
     where p.schemaname = 'assets' and p.policyname = p.tablename || '_demo_all'
  loop
    execute format('drop policy %I on assets.%I', t || '_demo_all', t);
    execute format('drop policy if exists %I on assets.%I', t || '_member_all', t);
    execute format(
      'create policy %I on assets.%I for all to authenticated
         using (assets.can_access_project(project_id)) with check (assets.can_access_project(project_id))',
      t || '_member_all', t);
  end loop;
end $$;

-- Tables that belong to a parent row. The inner query follows the parent's own rules.
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('approval_decisions', 'approval_reviews', 'review_id'),
      ('approval_review_items', 'approval_reviews', 'review_id'),
      ('asset_versions', 'assets', 'asset_id'),
      ('duplicate_members', 'duplicate_groups', 'group_id'),
      ('upload_submissions', 'upload_portals', 'portal_id')
    ) as v(child, parent, fk)
  loop
    execute format('drop policy if exists %I on assets.%I', r.child || '_demo_all', r.child);
    execute format('drop policy if exists %I on assets.%I', r.child || '_member_all', r.child);
    execute format(
      'create policy %I on assets.%I for all to authenticated
         using (exists (select 1 from assets.%I p where p.id = %I.%I))
         with check (exists (select 1 from assets.%I p where p.id = %I.%I))',
      r.child || '_member_all', r.child, r.parent, r.child, r.fk, r.parent, r.child, r.fk);
  end loop;
end $$;

-- These two join a row to an asset, and both ends must be the caller's, or a foreign file could be pulled in.
drop policy if exists collection_assets_demo_all on assets.collection_assets;
drop policy if exists collection_assets_member_all on assets.collection_assets;
create policy collection_assets_member_all on assets.collection_assets
  for all to authenticated
  using (exists (select 1 from assets.collections c where c.id = collection_id))
  with check (
    exists (select 1 from assets.collections c where c.id = collection_id)
    and exists (select 1 from assets.assets a where a.id = asset_id)
  );

drop policy if exists asset_relationships_demo_all on assets.asset_relationships;
drop policy if exists asset_relationships_member_all on assets.asset_relationships;
create policy asset_relationships_member_all on assets.asset_relationships
  for all to authenticated
  using (exists (select 1 from assets.assets a where a.id = asset_id))
  with check (
    exists (select 1 from assets.assets a where a.id = asset_id)
    and exists (select 1 from assets.assets a where a.id = related_asset_id)
  );

-- Signed-out visitors could list who works on which project.
drop policy if exists role_grants_read on assets.role_grants;
create policy role_grants_read on assets.role_grants
  for select to authenticated
  using (deleted_at is null and (user_id = (select auth.uid()) or assets.can_access_project(project_id)));

-- What a shared link shows its visitor: a title and preview details, never where the files are stored.
-- Null when the link is missing, revoked, expired, or the password is wrong.
create or replace function assets.shared_link_content(p_token text, p_password text default '')
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'name', case s.subject_type
      when 'collection' then (select c.name from assets.collections c where c.id = s.subject_id and c.deleted_at is null)
      else (select a.name from assets.assets a where a.id = s.subject_id and a.deleted_at is null)
    end,
    'assets', coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'id', a.id, 'name', a.name, 'type', a.type, 'format', a.format, 'color', a.color,
                 'thumbnail_url', a.thumbnail_url
               ) order by ca.position, a.name)
        from assets.assets a
        left join assets.collection_assets ca
          on s.subject_type = 'collection' and ca.asset_id = a.id and ca.collection_id = s.subject_id
       where a.deleted_at is null
         and a.project_id is not distinct from s.project_id
         and (ca.collection_id is not null or (s.subject_type <> 'collection' and a.id = s.subject_id))
    ), '[]'::jsonb)
  )
    from assets.share_links s
   where s.token = p_token
     and s.deleted_at is null
     and s.status = 'active'
     and (s.expires_at is null or s.expires_at > now())
     and coalesce(s.password_hash, '') in ('', coalesce(p_password, ''))
   limit 1;
$$;

revoke all on function assets.shared_link_content(text, text) from public;
grant execute on function assets.shared_link_content(text, text) to anon, authenticated, service_role;

-- Stop here if any table is still open to signed-out visitors.
do $$
declare
  left_open text;
begin
  select string_agg(tablename || '.' || policyname, ', ') into left_open
    from pg_policies
   where schemaname = 'assets' and ('anon' = any (roles) or 'public' = any (roles));
  if left_open is not null then
    raise exception 'Still open to signed-out visitors: %', left_open;
  end if;
end $$;

-- @down

-- This reopens the tables to anyone holding the public key.
drop function if exists assets.shared_link_content(text, text);

do $$
declare
  t text;
begin
  for t in
    select tablename from pg_policies where schemaname = 'assets' and policyname = tablename || '_member_all'
  loop
    execute format('drop policy %I on assets.%I', t || '_member_all', t);
    execute format(
      'create policy %I on assets.%I for all to anon, authenticated using (true) with check (true)', t || '_demo_all', t);
  end loop;
end $$;

drop policy if exists role_grants_read on assets.role_grants;
create policy role_grants_read on assets.role_grants
  for select to anon, authenticated using (deleted_at is null);

drop function if exists assets.can_access_project(uuid);

alter table assets.geiger_migrations disable row level security;
grant select, insert, update, delete on assets.geiger_migrations to anon, authenticated;
