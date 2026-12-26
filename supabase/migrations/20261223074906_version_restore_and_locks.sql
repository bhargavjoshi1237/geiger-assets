-- Version restore and approval locks
--
-- Versions
--   * Each version remembers its own previews, so restoring one brings back its picture along with its file.
--   * restore_asset_version() switches the asset to an older version in one step, wherever that file is stored.
--   * While the current version is locked by an approval, the asset's file can't be replaced or restored over.
--
-- Approvals
--   * decide_review_stage() records decisions. Only the people a stage names (or who hold its role) may decide, and each
--     person counts once per round. A round starts when a review is created, sent back for changes or reopened.
--   * reopen_review(), or deleting the review, releases the versions it locked and puts those files back in review.
--   * A review's status, stage and sign-off log can't be written directly any more, except to cancel it.
--
-- Push with the matching code: the older code writes decisions straight to the tables, which stops working here.
-- Needs assets.can_access_project() from 20261222173415_project_access_rules.
--
-- @down drops the stored previews of older versions. Locks already set stay in the data but nothing checks them.

-- @up

-- Versions ----------------------------------------------------------------------------------------------------------

alter table assets.asset_versions add column if not exists thumbnail_url text not null default '';
alter table assets.asset_versions add column if not exists mini_thumbnail_url text not null default '';

update assets.asset_versions v
   set thumbnail_url = a.thumbnail_url, mini_thumbnail_url = a.mini_thumbnail_url
  from assets.assets a
 where a.id = v.asset_id and v.is_current and v.thumbnail_url = '' and a.thumbnail_url <> '';

create or replace function assets.sync_version_previews()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update assets.asset_versions
     set thumbnail_url = new.thumbnail_url, mini_thumbnail_url = new.mini_thumbnail_url
   where asset_id = new.id and is_current;
  return null;
end;
$$;

drop trigger if exists sync_version_previews on assets.assets;
create trigger sync_version_previews
  after update of thumbnail_url, mini_thumbnail_url on assets.assets
  for each row
  when (old.thumbnail_url is distinct from new.thumbnail_url or old.mini_thumbnail_url is distinct from new.mini_thumbnail_url)
  execute function assets.sync_version_previews();

create or replace function assets.guard_locked_file()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from assets.asset_versions v where v.asset_id = new.id and v.is_current and v.is_locked) then
    raise exception 'version_locked' using errcode = 'P0001',
      hint = 'This version was approved. Reopen its review to replace it.';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_locked_file on assets.assets;
create trigger guard_locked_file
  before update of storage_key, pool_file_id on assets.assets
  for each row
  when (old.storage_key is distinct from new.storage_key or old.pool_file_id is distinct from new.pool_file_id)
  execute function assets.guard_locked_file();

-- The lock itself belongs to the approval functions below, which run as the owner of this schema.
create or replace function assets.guard_version_lock()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') and (
    (tg_op = 'INSERT' and (new.is_locked or new.approved_at is not null))
    or (tg_op = 'UPDATE' and (
      (new.is_locked, new.approved_at, new.approved_by, new.review_id)
        is distinct from (old.is_locked, old.approved_at, old.approved_by, old.review_id)
    ))
  ) then
    raise exception 'Versions are locked by approving a review.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and old.is_locked and new.is_locked and (
    (new.storage_key, new.pool_file_id, new.is_current, new.asset_id)
      is distinct from (old.storage_key, old.pool_file_id, old.is_current, old.asset_id)
  ) then
    raise exception 'version_locked' using errcode = 'P0001',
      hint = 'This version was approved. Reopen its review to replace it.';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_version_lock on assets.asset_versions;
create trigger guard_version_lock before insert or update on assets.asset_versions
  for each row execute function assets.guard_version_lock();

-- Version history is kept; versions go away only with their asset.
revoke delete on assets.asset_versions from anon, authenticated;

-- Returns null when done, otherwise why not: 'not_found', 'no_file' or 'locked'.
create or replace function assets.restore_asset_version(p_version uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v assets.asset_versions;
begin
  select * into v from assets.asset_versions where id = p_version;
  if not found then return 'not_found'; end if;
  perform 1 from assets.assets where id = v.asset_id and deleted_at is null for update;
  if not found then return 'not_found'; end if;
  if v.is_current then return null; end if;
  if v.storage_key is null and v.pool_file_id is null then return 'no_file'; end if;
  if exists (select 1 from assets.asset_versions x where x.asset_id = v.asset_id and x.is_current and x.is_locked) then
    return 'locked';
  end if;

  update assets.asset_versions set is_current = false where asset_id = v.asset_id and is_current;
  update assets.asset_versions set is_current = true where id = v.id;
  update assets.assets a
     set storage_key = v.storage_key,
         storage_bucket = case
           when (v.pool_file_id is null) = (a.pool_file_id is null) then a.storage_bucket
           when v.pool_file_id is not null then 'pool:pool'
         end,
         storage_status = 'stored',
         pool_file_id = v.pool_file_id,
         pool_url = v.pool_url,
         etag = v.etag,
         checksum = v.checksum,
         mime_type = coalesce(v.mime_type, ''),
         size_bytes = coalesce(v.size_bytes, 0),
         original_filename = coalesce(nullif(regexp_replace(v.storage_key, '^.*/', ''), ''), a.original_filename),
         thumbnail_url = v.thumbnail_url,
         mini_thumbnail_url = v.mini_thumbnail_url
   where a.id = v.asset_id;
  return null;
end;
$$;

revoke all on function assets.restore_asset_version(uuid) from public, anon;
grant execute on function assets.restore_asset_version(uuid) to authenticated, service_role;

-- Approvals ---------------------------------------------------------------------------------------------------------

-- Whether the caller may decide the stage the review is waiting on.
create or replace function assets.can_decide_review(p_review uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select assets.can_access_project(r.project_id)
       and r.deleted_at is null
       and r.status not in ('Approved', 'Rejected', 'Cancelled')
       and case
         when s.stage ->> 'approverType' = 'member' then coalesce(s.stage -> 'memberIds', '[]'::jsonb) ? auth.uid()::text
         when coalesce(s.stage ->> 'roleId', '') <> '' then exists (
           select 1 from assets.role_grants g
            where g.project_id = r.project_id and g.user_id = auth.uid() and g.role_id::text = s.stage ->> 'roleId'
              and g.status = 'active' and g.deleted_at is null)
         else true
       end
      from assets.approval_reviews r
      cross join lateral (select r.stage_snapshot -> least(r.current_stage, jsonb_array_length(r.stage_snapshot) - 1) as stage) s
     where r.id = p_review
  ), false);
$$;

revoke all on function assets.can_decide_review(uuid) from public, anon;
grant execute on function assets.can_decide_review(uuid) to authenticated, service_role;

create or replace function assets.release_review_locks(p_review uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update assets.assets a set status = 'review'
   where a.status = 'approved'
     and exists (select 1 from assets.asset_versions v
                  where v.asset_id = a.id and v.is_current and v.is_locked and v.review_id = p_review);
  update assets.asset_versions set is_locked = false, approved_at = null, approved_by = null
   where review_id = p_review and is_locked;
end;
$$;

revoke all on function assets.release_review_locks(uuid) from public, anon, authenticated;

create or replace function assets.log_review_decision(
  p_review assets.approval_reviews, p_decision text, p_note text)
returns assets.approval_decisions
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row assets.approval_decisions;
begin
  insert into assets.approval_decisions (review_id, stage_index, stage_name, decision, note, actor_id, actor_name)
  select p_review.id, p_review.current_stage,
         coalesce(nullif(p_review.stage_snapshot -> p_review.current_stage ->> 'name', ''),
                  'Stage ' || (p_review.current_stage + 1)),
         p_decision, coalesce(p_note, ''), auth.uid(),
         coalesce(nullif(u.raw_user_meta_data ->> 'full_name', ''), nullif(u.raw_user_meta_data ->> 'name', ''),
                  split_part(coalesce(u.email, ''), '@', 1), '')
    from (select 1) one left join auth.users u on u.id = auth.uid()
  returning * into v_row;
  return v_row;
end;
$$;

revoke all on function assets.log_review_decision(assets.approval_reviews, text, text) from public, anon, authenticated;

-- Records the caller's decision and moves the review on. Returns { review, decision, finalized }, or { error } with
-- 'not_found', 'closed', 'not_approver' or 'already_approved'.
create or replace function assets.decide_review_stage(p_review uuid, p_decision text, p_note text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_review assets.approval_reviews;
  v_decision assets.approval_decisions;
  v_pipeline assets.approval_pipelines;
  v_round timestamptz;
  v_stages integer;
  v_required integer;
  v_given integer;
  v_finalized boolean := false;
begin
  if p_decision is null or p_decision not in ('approved', 'rejected', 'changes') then
    raise exception 'Unknown decision.' using errcode = '22023';
  end if;
  select * into v_review from assets.approval_reviews where id = p_review and deleted_at is null for update;
  if not found or not assets.can_access_project(v_review.project_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_review.status in ('Approved', 'Rejected', 'Cancelled') then return jsonb_build_object('error', 'closed'); end if;
  if not assets.can_decide_review(p_review) then return jsonb_build_object('error', 'not_approver'); end if;

  v_stages := jsonb_array_length(v_review.stage_snapshot);
  v_review.current_stage := least(v_review.current_stage, greatest(v_stages - 1, 0));
  select coalesce(max(d.created_at), '-infinity') into v_round
    from assets.approval_decisions d where d.review_id = p_review and d.decision in ('changes', 'reopened');

  if p_decision = 'approved' and exists (
    select 1 from assets.approval_decisions d
     where d.review_id = p_review and d.stage_index = v_review.current_stage and d.decision = 'approved'
       and d.actor_id = auth.uid() and d.created_at > v_round
  ) then
    return jsonb_build_object('error', 'already_approved');
  end if;

  v_decision := assets.log_review_decision(v_review, p_decision, p_note);

  if p_decision = 'rejected' then
    update assets.approval_reviews set status = 'Rejected', completed_at = now() where id = p_review;
  elsif p_decision = 'changes' then
    update assets.approval_reviews set status = 'Changes Requested' where id = p_review;
  else
    v_required := greatest(coalesce(
      nullif(regexp_replace(v_review.stage_snapshot -> v_review.current_stage ->> 'minApprovals', '\D', '', 'g'), '')::integer, 1), 1);
    select count(distinct d.actor_id) into v_given
      from assets.approval_decisions d
     where d.review_id = p_review and d.stage_index = v_review.current_stage and d.decision = 'approved' and d.created_at > v_round;
    v_finalized := v_given >= v_required and v_review.current_stage + 1 >= v_stages;
    update assets.approval_reviews
       set status = case when v_finalized then 'Approved' else 'In Review' end,
           current_stage = case when v_given >= v_required and not v_finalized then v_review.current_stage + 1 else v_review.current_stage end,
           completed_at = case when v_finalized then now() end
     where id = p_review;
  end if;

  if v_finalized then
    -- Items somebody marked rejected or for changes are not part of what was approved.
    select * into v_pipeline from assets.approval_pipelines where id = v_review.pipeline_id;
    if coalesce(v_pipeline.auto_stamp_status, true) then
      update assets.assets a set status = 'approved'
       where a.project_id = v_review.project_id
         and a.id in (select i.asset_id from assets.approval_review_items i
                       where i.review_id = p_review and i.decision in ('pending', 'approved'));
    end if;
    if coalesce(v_pipeline.auto_lock_version, true) then
      update assets.asset_versions v
         set is_locked = true, approved_at = now(), approved_by = auth.uid(), review_id = p_review
       where v.is_current
         and v.asset_id in (select i.asset_id from assets.approval_review_items i
                              join assets.assets a on a.id = i.asset_id and a.project_id = v_review.project_id
                             where i.review_id = p_review and i.decision in ('pending', 'approved'));
    end if;
  end if;

  return jsonb_build_object(
    'review', (select to_jsonb(r) from assets.approval_reviews r where r.id = p_review),
    'decision', to_jsonb(v_decision),
    'finalized', v_finalized);
end;
$$;

revoke all on function assets.decide_review_stage(uuid, text, text) from public, anon;
grant execute on function assets.decide_review_stage(uuid, text, text) to authenticated;

-- Sends a review back to the stage it stopped at. Returns the review, or null when there is none.
create or replace function assets.reopen_review(p_review uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_review assets.approval_reviews;
begin
  select * into v_review from assets.approval_reviews where id = p_review and deleted_at is null for update;
  if not found or not assets.can_access_project(v_review.project_id) then return null; end if;
  perform assets.log_review_decision(v_review, 'reopened', '');
  perform assets.release_review_locks(p_review);
  update assets.approval_reviews set status = 'In Review', completed_at = null where id = p_review returning * into v_review;
  return to_jsonb(v_review);
end;
$$;

revoke all on function assets.reopen_review(uuid) from public, anon;
grant execute on function assets.reopen_review(uuid) to authenticated;

create or replace function assets.guard_review()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('anon', 'authenticated') then return new; end if;
  if tg_op = 'INSERT' then
    -- The route comes from the saved pipeline. Without one, a single decision closes the review.
    select p.stages into new.stage_snapshot from assets.approval_pipelines p
     where p.id = new.pipeline_id and p.project_id = new.project_id and p.deleted_at is null;
    new.stage_snapshot := coalesce(new.stage_snapshot, '[]'::jsonb);
    new.current_stage := 0;
    new.completed_at := null;
    if new.status <> 'In Review' then new.status := 'Pending'; end if;
    return new;
  end if;
  if (new.current_stage, new.stage_snapshot, new.project_id) is distinct from (old.current_stage, old.stage_snapshot, old.project_id)
     or (new.status is distinct from old.status and not (new.status = 'Cancelled' and old.status not in ('Approved', 'Rejected')))
  then
    raise exception 'A review moves on through its approvers'' decisions.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_review on assets.approval_reviews;
create trigger guard_review before insert or update on assets.approval_reviews
  for each row execute function assets.guard_review();

create or replace function assets.release_deleted_review()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform assets.release_review_locks(new.id);
  return null;
end;
$$;

revoke all on function assets.release_deleted_review() from public, anon, authenticated;

drop trigger if exists release_deleted_review on assets.approval_reviews;
create trigger release_deleted_review after update of deleted_at on assets.approval_reviews
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function assets.release_deleted_review();

-- Item verdicts come from the people who may decide the stage, under their own name.
create or replace function assets.guard_review_item()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('anon', 'authenticated') then return new; end if;
  if tg_op = 'INSERT' then
    new.decision := 'pending';
    new.decided_by := null;
    new.decided_at := null;
  elsif new.review_id is distinct from old.review_id or new.asset_id is distinct from old.asset_id then
    raise exception 'A review''s items can''t be swapped.' using errcode = '42501';
  elsif new.decision is distinct from old.decision then
    if not assets.can_decide_review(new.review_id) then
      raise exception 'Only this stage''s approvers can decide.' using errcode = '42501';
    end if;
    new.decided_by := auth.uid();
  end if;
  return new;
end;
$$;

drop trigger if exists guard_review_item on assets.approval_review_items;
create trigger guard_review_item before insert or update on assets.approval_review_items
  for each row execute function assets.guard_review_item();

-- The sign-off log is written by the functions above and never edited.
revoke insert, update, delete on assets.approval_decisions from anon, authenticated;
revoke delete on assets.approval_reviews from anon, authenticated;

-- @down
grant insert, update, delete on assets.approval_decisions to authenticated;
grant delete on assets.approval_reviews to authenticated;
drop trigger if exists guard_review_item on assets.approval_review_items;
drop function if exists assets.guard_review_item();
drop trigger if exists release_deleted_review on assets.approval_reviews;
drop function if exists assets.release_deleted_review();
drop trigger if exists guard_review on assets.approval_reviews;
drop function if exists assets.guard_review();
drop function if exists assets.reopen_review(uuid);
drop function if exists assets.decide_review_stage(uuid, text, text);
drop function if exists assets.log_review_decision(assets.approval_reviews, text, text);
drop function if exists assets.release_review_locks(uuid);
drop function if exists assets.can_decide_review(uuid);

drop function if exists assets.restore_asset_version(uuid);
grant delete on assets.asset_versions to authenticated;
drop trigger if exists guard_version_lock on assets.asset_versions;
drop function if exists assets.guard_version_lock();
drop trigger if exists guard_locked_file on assets.assets;
drop function if exists assets.guard_locked_file();
drop trigger if exists sync_version_previews on assets.assets;
drop function if exists assets.sync_version_previews();
alter table assets.asset_versions drop column if exists mini_thumbnail_url;
alter table assets.asset_versions drop column if exists thumbnail_url;
