-- Public delivery rules
--
-- What the public delivery address (/d/...) may hand out. A file is delivered only when delivery is on for it and
-- assets.delivery_block() finds nothing against it:
--   for_sale     it is sold in a gallery store
--   locked       it is on a members-only or paid creator post, or attached to a direct message
--   unconfirmed  delivery came on by itself (the old upload default) and the file is shown on a page that doesn't
--                offer it. Turning delivery off and on again for the file confirms it.
--
-- New uploads no longer arrive with delivery on. The project switch "Deliver new assets by default" is turned off for
-- everybody, because it used to start on; anyone who wants it can turn it back on.
--
-- Safe to apply before or after the matching code. Until it is applied, that code answers 404 on /d/ addresses.

-- @up
alter table assets.assets add column if not exists delivery_enabled_at timestamptz;
comment on column assets.assets.delivery_enabled_at is
  'When someone turned delivery on for this file. Null when it only came on through the upload default.';

-- Runs once: a second run finds the new column default and leaves later choices alone.
do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'assets' and table_name = 'delivery_settings'
       and column_name = 'delivery_default_enabled' and column_default = 'true'
  ) then
    update assets.delivery_settings
       set delivery_default_enabled = false,
           metadata = metadata || '{"deliveryDefaultWasOn": true}'::jsonb
     where delivery_default_enabled;
    alter table assets.delivery_settings alter column delivery_default_enabled set default false;
  end if;
end $$;

create or replace function assets.stamp_delivery_enabled()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not new.delivery_enabled then
    new.delivery_enabled_at = null;
  elsif not old.delivery_enabled then
    new.delivery_enabled_at = now();
  end if;
  return new;
end;
$$;

drop trigger if exists stamp_delivery_enabled on assets.assets;
create trigger stamp_delivery_enabled
  before update of delivery_enabled on assets.assets
  for each row execute function assets.stamp_delivery_enabled();

-- Why a file may not be served publicly, or null when it may. Runs with the caller's own access, so members can only
-- ask about files they can already see.
create or replace function assets.delivery_block(p_asset uuid)
returns text
language sql
stable
set search_path = ''
as $$
  with shown as (
    -- Galleries that show the file, through their own list or their collection. Taken-down ones count as "shown".
    select g.id, g.commerce, g.deleted_at
      from assets.galleries g
     where (g.source_kind <> 'collection' and exists (
              select 1 from assets.gallery_items i where i.gallery_id = g.id and i.asset_id = p_asset and i.deleted_at is null))
        or (g.source_kind = 'collection' and exists (
              select 1 from assets.collection_assets c where c.collection_id = g.collection_id and c.asset_id = p_asset))
        or g.cover_asset_id = p_asset
  )
  select case
    when exists (
      select 1 from shown s
       where s.deleted_at is null
         and s.commerce ->> 'enabled' = 'true'
         and (s.commerce #>> '{unlock,enabled}' = 'true'
              or coalesce(s.commerce #>> array['assetPrices', p_asset::text, 'notForSale'], 'false') <> 'true')
    ) then 'for_sale'
    when exists (
      select 1 from assets.ppv_posts p
       where p.deleted_at is null and p.visibility <> 'public' and (p.asset_id = p_asset or p_asset = any (p.asset_ids))
    ) or exists (
      select 1 from assets.paid_messages m where m.deleted_at is null and m.attachment_asset_id = p_asset
    ) then 'locked'
    when a.delivery_enabled_at is null and (
      exists (select 1 from shown)
      or exists (select 1 from assets.ppv_posts p where p.asset_id = p_asset or p_asset = any (p.asset_ids))
      or exists (select 1 from assets.post_bundles b where b.cover_asset_id = p_asset)
      or exists (
        select 1 from assets.share_links l
         where not l.allow_download
           and ((l.subject_type <> 'collection' and l.subject_id = p_asset)
                or (l.subject_type = 'collection' and exists (
                      select 1 from assets.collection_assets c where c.collection_id = l.subject_id and c.asset_id = p_asset)))
      )
    ) then 'unconfirmed'
  end
  from assets.assets a
  where a.id = p_asset;
$$;

revoke all on function assets.delivery_block(uuid) from public, anon;
grant execute on function assets.delivery_block(uuid) to authenticated, service_role;

-- Of these files, the ones a visitor may only see small: they are sold or locked somewhere.
create or replace function assets.held_back_assets(p_assets uuid[])
returns setof uuid
language sql
stable
set search_path = ''
as $$
  select a from unnest(p_assets) as a where assets.delivery_block(a) in ('for_sale', 'locked');
$$;

revoke all on function assets.held_back_assets(uuid[]) from public, anon, authenticated;
grant execute on function assets.held_back_assets(uuid[]) to service_role;

-- @down
drop function if exists assets.held_back_assets(uuid[]);
drop function if exists assets.delivery_block(uuid);
drop trigger if exists stamp_delivery_enabled on assets.assets;
drop function if exists assets.stamp_delivery_enabled();

alter table assets.delivery_settings alter column delivery_default_enabled set default true;
update assets.delivery_settings
   set delivery_default_enabled = true, metadata = metadata - 'deliveryDefaultWasOn'
 where metadata ? 'deliveryDefaultWasOn';

alter table assets.assets drop column if exists delivery_enabled_at;
