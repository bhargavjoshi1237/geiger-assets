// The Postgres functions the data layer calls, re-implemented over the
// in-memory playground tables. Passed to createMemoryClient as its `rpc` map
// (see ./handlers.js); each handler gets `{ db, args, user }` and returns the
// function's result.

const clone = (value) => JSON.parse(JSON.stringify(value ?? null));

function allows({ db, args: { p_permission: permission, p_project: projectId }, user }) {
  return db.table("role_grants").some((grant) => {
    if (grant.project_id !== projectId || grant.user_id !== user.id || grant.status !== "active" || grant.deleted_at != null) return false;
    const role = db.table("roles").find((item) => item.id === grant.role_id && item.deleted_at == null);
    return Boolean(role && (role.permissions?.includes("*") || role.permissions?.includes(permission)));
  });
}

function listMembers({ db, args: { p_project_id: projectId } }) {
  const roles = db.table("roles");
  const users = db.table("users");
  return db
    .table("role_grants")
    .filter((g) => g.project_id === projectId && g.status === "active" && g.deleted_at == null)
    .map((g) => {
      const user = users.find((u) => u.id === g.user_id) || {};
      const role = roles.find((r) => r.id === g.role_id) || {};
      return {
        user_id: g.user_id,
        email: user.email ?? "",
        name: user.name ?? "",
        avatar_url: user.avatar_url ?? "",
        role_id: g.role_id,
        role_key: role.key ?? "",
        role_name: role.name ?? "",
        status: g.status,
        granted_at: g.created_at,
      };
    });
}

function listCandidates({ db, args: { p_project_id: projectId } }) {
  const granted = new Set(
    db
      .table("role_grants")
      .filter((g) => g.project_id === projectId && g.deleted_at == null)
      .map((g) => g.user_id),
  );
  return db
    .table("users")
    .filter((u) => !granted.has(u.id))
    .map((u) => ({
      user_id: u.id,
      email: u.email,
      name: u.name,
      avatar_url: u.avatar_url ?? "",
      org_role: u.org_role ?? "member",
    }));
}

// Versions and approvals -------------------------------------------------------

const live = (rows, id) => rows.find((row) => row.id === id && row.deleted_at == null);

function restoreVersion({ db, args: { p_version: versionId } }) {
  const versions = db.table("asset_versions");
  const version = versions.find((v) => v.id === versionId);
  const asset = version && live(db.table("assets"), version.asset_id);
  if (!asset) return "not_found";
  const siblings = versions.filter((v) => v.asset_id === asset.id);
  if (siblings.some((v) => v.is_current && v.is_locked && v.id !== versionId)) return "locked";
  for (const v of siblings) v.is_current = v.id === versionId;
  for (const key of ["storage_key", "etag", "checksum", "mime_type", "size_bytes"]) if (version[key] != null) asset[key] = version[key];
  return null;
}

const CLOSED = new Set(["Approved", "Rejected", "Cancelled"]);

function canDecide({ db, args: { p_review: reviewId }, user }) {
  const review = live(db.table("approval_reviews"), reviewId);
  if (!review || CLOSED.has(review.status)) return false;
  const stage = review.stage_snapshot?.[review.current_stage];
  if (stage?.approverType === "member") return Boolean(stage.memberIds?.includes(user.id));
  if (!stage?.roleId) return true;
  return db
    .table("role_grants")
    .some((g) => g.project_id === review.project_id && g.user_id === user.id && g.role_id === stage.roleId && g.status === "active" && g.deleted_at == null);
}

function logDecision({ db, user }, review, decision, note = "") {
  const row = {
    id: globalThis.crypto.randomUUID(),
    review_id: review.id,
    stage_index: review.current_stage,
    stage_name: review.stage_snapshot?.[review.current_stage]?.name || `Stage ${review.current_stage + 1}`,
    decision,
    note,
    actor_id: user.id,
    actor_name: db.table("users").find((u) => u.id === user.id)?.name ?? "",
    created_at: new Date().toISOString(),
    metadata: {},
  };
  db.table("approval_decisions").push(row);
  return row;
}

function decideReview(ctx) {
  const { db, args, user } = ctx;
  const review = live(db.table("approval_reviews"), args.p_review);
  if (!review) return { error: "not_found" };
  if (CLOSED.has(review.status)) return { error: "closed" };
  if (!canDecide(ctx)) return { error: "not_approver" };

  const log = db.table("approval_decisions").filter((d) => d.review_id === review.id);
  const roundStart = log.reduce((at, d) => (["changes", "reopened"].includes(d.decision) && d.created_at > at ? d.created_at : at), "");
  const approvers = new Set(
    log.filter((d) => d.stage_index === review.current_stage && d.decision === "approved" && d.created_at > roundStart).map((d) => d.actor_id),
  );
  if (args.p_decision === "approved" && approvers.has(user.id)) return { error: "already_approved" };

  const decision = logDecision(ctx, review, args.p_decision, args.p_note);
  const now = new Date().toISOString();
  let finalized = false;
  if (args.p_decision === "rejected") Object.assign(review, { status: "Rejected", completed_at: now });
  else if (args.p_decision === "changes") review.status = "Changes Requested";
  else {
    const stages = review.stage_snapshot ?? [];
    const cleared = approvers.size + 1 >= Math.max(1, Number(stages[review.current_stage]?.minApprovals) || 1);
    finalized = cleared && review.current_stage + 1 >= stages.length;
    if (cleared && !finalized) review.current_stage += 1;
    Object.assign(review, { status: finalized ? "Approved" : "In Review", completed_at: finalized ? now : null });
  }
  if (finalized) {
    const pipeline = db.table("approval_pipelines").find((p) => p.id === review.pipeline_id);
    const ids = db
      .table("approval_review_items")
      .filter((i) => i.review_id === review.id && ["pending", "approved"].includes(i.decision))
      .map((i) => i.asset_id);
    if (pipeline?.auto_stamp_status !== false) for (const a of db.table("assets")) if (ids.includes(a.id)) a.status = "approved";
    if (pipeline?.auto_lock_version !== false) {
      for (const v of db.table("asset_versions")) if (v.is_current && ids.includes(v.asset_id)) Object.assign(v, { is_locked: true, review_id: review.id });
    }
  }
  return clone({ review, decision, finalized });
}

function reopenReview(ctx) {
  const review = live(ctx.db.table("approval_reviews"), ctx.args.p_review);
  if (!review) return null;
  logDecision(ctx, review, "reopened");
  const released = ctx.db.table("asset_versions").filter((v) => v.review_id === review.id && v.is_locked);
  for (const v of released) {
    v.is_locked = false;
    const asset = ctx.db.table("assets").find((a) => a.id === v.asset_id);
    if (asset?.status === "approved") asset.status = "review";
  }
  Object.assign(review, { status: "In Review", completed_at: null });
  return clone(review);
}

// assets.project_merge_settings(): shallow-merge a patch into the settings
// row's metadata bag, creating the row on first save.
function mergeSettings({ db, args: { p_project_id: projectId, p_patch: patch } }) {
  const rows = db.table("project_settings");
  const now = new Date().toISOString();
  let row = rows.find((r) => r.project_id === projectId && r.deleted_at == null);
  if (!row) {
    row = { id: globalThis.crypto.randomUUID(), project_id: projectId, created_at: now, deleted_at: null, metadata: {} };
    rows.unshift(row);
  }
  row.metadata = { ...(row.metadata || {}), ...(patch || {}) };
  row.updated_at = now;
  return clone(row);
}

export const playgroundRpc = {
  rbac_allows: allows,
  rbac_list_members: listMembers,
  rbac_org_candidates: listCandidates,
  rbac_ensure_membership: () => null,
  sync_project_team: () => 0,
  delivery_block: () => null,
  restore_asset_version: restoreVersion,
  can_decide_review: canDecide,
  decide_review_stage: decideReview,
  reopen_review: reopenReview,
  project_merge_settings: mergeSettings,
};
