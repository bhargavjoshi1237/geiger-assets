-- Public page access
--
-- Rules behind the pages outsiders open: galleries, share links and upload links.
--   * Gallery and share-link passwords are stored hashed. Existing ones are hashed here.
--   * Password tries are counted (assets.access_attempts), so the server can stop a run of wrong ones.
--   * Shared links are read by the server only; the three lookup functions no longer answer the browser.
--   * A gallery address belongs to one gallery across the whole suite. A second one gets a short suffix.
--   * The member list gives names and emails only for people in the project's organisation.
--
-- Push this right after the matching code is live: the older code reads share links from the browser and compares
-- passwords itself. SUPABASE_SERVICE_ROLE_KEY must be set.
--
-- @down can't bring back the original passwords. Hashed ones stay hashed, so protected pages stay closed until someone
-- sets a new password.

-- @up
create extension if not exists pgcrypto;

-- Password tries, counted per page and per visitor. Only the server uses this table.
create table if not exists assets.access_attempts (
  key text primary key,
  count integer not null default 0,
  resets_at timestamptz not null
);
create index if not exists access_attempts_resets_idx on assets.access_attempts (resets_at);
alter table assets.access_attempts enable row level security;
revoke all on assets.access_attempts from public, anon, authenticated;
grant select, insert, update, delete on assets.access_attempts to service_role;

-- Counts one try and says whether it is still within the limit.
create or replace function assets.take_attempt(p_key text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from assets.access_attempts where resets_at < now() - interval '1 day';
  insert into assets.access_attempts as a (key, count, resets_at)
  values (p_key, 1, now() + make_interval(secs => p_window_seconds))
  on conflict (key) do update set
    count = case when a.resets_at <= now() then 1 else a.count + 1 end,
    resets_at = case when a.resets_at <= now() then excluded.resets_at else a.resets_at end
  returning a.count into v_count;
  return v_count <= p_limit;
end;
$$;

-- Gives a try back once the password turned out to be right.
create or replace function assets.refund_attempt(p_key text)
returns void
language sql
set search_path = ''
as $$
  update assets.access_attempts set count = greatest(count - 1, 0) where key = p_key;
$$;

revoke all on function assets.take_attempt(text, integer, integer) from public, anon, authenticated;
revoke all on function assets.refund_attempt(text) from public, anon, authenticated;
grant execute on function assets.take_attempt(text, integer, integer) to service_role;
grant execute on function assets.refund_attempt(text) to service_role;

-- pgcrypto sits in "extensions" on Supabase and in "public" elsewhere, so both are searched.
create or replace function assets.hash_page_password()
returns trigger
language plpgsql
set search_path = extensions, public
as $$
begin
  if new.password_hash <> '' and new.password_hash !~ '^\$2[abxy]?\$\d\d\$' then
    new.password_hash = crypt(new.password_hash, gen_salt('bf', 10));
  end if;
  return new;
end;
$$;

create or replace function assets.page_password_matches(p_hash text, p_attempt text)
returns boolean
language sql
stable
set search_path = extensions, public
as $$
  select case
    when p_hash ~ '^\$2[abxy]?\$\d\d\$' then p_hash = crypt(coalesce(p_attempt, ''), p_hash)
    else p_hash = coalesce(p_attempt, '')
  end;
$$;

revoke all on function assets.page_password_matches(text, text) from public, anon, authenticated;
grant execute on function assets.page_password_matches(text, text) to service_role;

drop trigger if exists hash_page_password on assets.galleries;
create trigger hash_page_password before insert or update of password_hash on assets.galleries
  for each row execute function assets.hash_page_password();
drop trigger if exists hash_page_password on assets.share_links;
create trigger hash_page_password before insert or update of password_hash on assets.share_links
  for each row execute function assets.hash_page_password();

update assets.galleries set password_hash = password_hash where password_hash <> '' and password_hash !~ '^\$2[abxy]?\$\d\d\$';
update assets.share_links set password_hash = password_hash where password_hash <> '' and password_hash !~ '^\$2[abxy]?\$\d\d\$';

-- Shared links: the server opens them now.
revoke all on function assets.shared_link_content(text, text) from public, anon, authenticated;
revoke all on function assets.resolve_share_link(text) from public, anon, authenticated;
revoke all on function assets.touch_share_link(text) from public, anon, authenticated;
grant execute on function assets.touch_share_link(text) to service_role;

create or replace function assets.count_share_download(p_id uuid)
returns void
language sql
set search_path = ''
as $$
  update assets.share_links set download_count = download_count + 1 where id = p_id;
$$;
revoke all on function assets.count_share_download(uuid) from public, anon, authenticated;
grant execute on function assets.count_share_download(uuid) to service_role;

-- Gallery addresses have no project in them, so one address must lead to one gallery.
create or replace function assets.unique_gallery_slug()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(new.slug, '') = '' or (tg_op = 'UPDATE' and new.slug = old.slug) then
    return new;
  end if;
  while exists (select 1 from assets.galleries g where g.slug = new.slug and g.id <> new.id and g.deleted_at is null) loop
    new.slug = left(regexp_replace(new.slug, '-[0-9a-f]{4}$', ''), 55) || '-' || substr(md5(random()::text), 1, 4);
  end loop;
  return new;
end;
$$;
revoke all on function assets.unique_gallery_slug() from public, anon, authenticated;

drop trigger if exists unique_gallery_slug on assets.galleries;
create trigger unique_gallery_slug before insert or update of slug on assets.galleries
  for each row execute function assets.unique_gallery_slug();

-- Order numbers are handed out by the checkout, which runs on the server.
revoke all on function assets.store_next_order_number(uuid) from public, anon, authenticated;
grant execute on function assets.store_next_order_number(uuid) to service_role;

-- Someone with a role here who isn't in the project's organisation is listed without a name or email.
create or replace function assets.rbac_list_members(p_project_id uuid)
returns table (
  user_id uuid,
  email text,
  name text,
  avatar_url text,
  role_id uuid,
  role_key text,
  role_name text,
  status text,
  granted_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_project_id is null or auth.uid() is null or not exists (
    select 1 from assets.role_grants g
     where g.project_id = p_project_id and g.user_id = auth.uid() and g.status = 'active' and g.deleted_at is null
  ) then
    return;
  end if;

  return query
  select
    g.user_id,
    coalesce(u.email, '')::text,
    coalesce(
      nullif(u.raw_user_meta_data ->> 'full_name', ''),
      nullif(u.raw_user_meta_data ->> 'name', ''),
      split_part(coalesce(u.email, ''), '@', 1)
    )::text,
    nullif(u.raw_user_meta_data ->> 'avatar_url', '')::text,
    g.role_id,
    r.key::text,
    r.name::text,
    g.status::text,
    g.created_at
  from assets.role_grants g
  join public.projects p on p.id = g.project_id
  join public.roles r on r.id = g.role_id
  left join auth.users u on u.id = g.user_id and (
    g.user_id = auth.uid()
    or (p.organization_id is null and p.created_by = g.user_id)
    or exists (select 1 from public.organizations o where o.id = p.organization_id and o.owner = g.user_id)
    or exists (select 1 from public.organization_users ou where ou.organization = p.organization_id and ou."user" = g.user_id)
  )
  where g.project_id = p_project_id
    and g.deleted_at is null
  order by r.sort, coalesce(u.email, '');
end;
$$;

revoke all on function assets.rbac_list_members(uuid) from public, anon;
grant execute on function assets.rbac_list_members(uuid) to authenticated;
revoke all on function assets.rbac_org_candidates(uuid) from public, anon;
grant execute on function assets.rbac_org_candidates(uuid) to authenticated;

-- @down
create or replace function assets.rbac_list_members(p_project_id uuid)
returns table (
  user_id uuid,
  email text,
  name text,
  avatar_url text,
  role_id uuid,
  role_key text,
  role_name text,
  status text,
  granted_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, assets, auth
as $$
begin
  if p_project_id is null or auth.uid() is null then
    return;
  end if;

  -- Only a member of the project may read its roster.
  if not exists (
    select 1 from assets.role_grants g
     where g.project_id = p_project_id
       and g.user_id = auth.uid()
       and g.status = 'active'
       and g.deleted_at is null
  ) then
    return;
  end if;

  return query
  select
    g.user_id,
    coalesce(u.email, '')::text,
    coalesce(
      nullif(u.raw_user_meta_data ->> 'full_name', ''),
      nullif(u.raw_user_meta_data ->> 'name', ''),
      split_part(coalesce(u.email, ''), '@', 1)
    )::text,
    nullif(u.raw_user_meta_data ->> 'avatar_url', '')::text,
    g.role_id,
    r.key::text,
    r.name::text,
    g.status::text,
    g.created_at
  from assets.role_grants g
  join public.roles r on r.id = g.role_id
  left join auth.users u on u.id = g.user_id
  where g.project_id = p_project_id
    and g.deleted_at is null
  order by r.sort, coalesce(u.email, '');
end;
$$;

grant execute on function assets.rbac_list_members(uuid) to anon, authenticated;
grant execute on function assets.rbac_org_candidates(uuid) to anon, authenticated;

grant execute on function assets.store_next_order_number(uuid) to anon, authenticated, service_role;
grant execute on function assets.touch_share_link(text) to anon, authenticated, service_role;
grant execute on function assets.resolve_share_link(text) to anon, authenticated, service_role;
grant execute on function assets.shared_link_content(text, text) to anon, authenticated, service_role;
drop function if exists assets.count_share_download(uuid);

drop trigger if exists unique_gallery_slug on assets.galleries;
drop function if exists assets.unique_gallery_slug();
drop trigger if exists hash_page_password on assets.share_links;
drop trigger if exists hash_page_password on assets.galleries;
drop function if exists assets.hash_page_password();
drop function if exists assets.page_password_matches(text, text);
drop function if exists assets.refund_attempt(text);
drop function if exists assets.take_attempt(text, integer, integer);
drop table if exists assets.access_attempts;
