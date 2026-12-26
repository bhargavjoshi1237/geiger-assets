// What an outside visitor gets from a shared link (/s/<token>). Visitors have
// no database access, so every route under it starts with openShare() here.
//
// Server-only by construction: ./server reads next/headers.

import { createServiceSupabase } from "./server";
import { PUBLIC_ASSET_COLUMNS, publicAsset } from "./gallery_shape";
import { isUnlocked } from "./page_access";

async function db() {
  return (await createServiceSupabase()).schema("assets");
}

/**
 * A live link and whether this visitor may see it: `{ link, passwordHash, problem }`, where a null problem means yes.
 * Null when the link is missing, revoked or expired.
 */
export async function openShare(token) {
  if (!token) return null;
  const { data: row, error } = await (await db())
    .from("share_links")
    .select("*")
    .eq("token", token)
    .eq("status", "active")
    .is("deleted_at", null)
    .maybeSingle();
  if (error) console.error("[share_server.open]", error.message);
  if (!row || (row.expires_at && new Date(row.expires_at) <= new Date())) return null;
  const passwordHash = row.password_hash ?? "";
  return {
    link: {
      id: row.id,
      token: row.token,
      projectId: row.project_id,
      name: row.name,
      subjectType: row.subject_type,
      subjectId: row.subject_id,
      isPublic: row.visibility === "public" && !passwordHash,
      allowDownload: row.allow_download,
      expiresAt: row.expires_at,
    },
    passwordHash,
    problem: (await isUnlocked("share", row.id, passwordHash)) ? null : "password",
  };
}

// The link's asset rows, in the order of its collection.
async function sharedRows(sb, link, columns, assetId) {
  if (link.subjectType === "collection") {
    let q = sb
      .from("collection_assets")
      .select(`asset:asset_id!inner(${columns}), collection:collection_id!inner(id)`)
      .eq("collection_id", link.subjectId)
      .eq("asset.project_id", link.projectId)
      .is("asset.deleted_at", null)
      .is("collection.deleted_at", null)
      .order("position", { ascending: true });
    if (assetId) q = q.eq("asset_id", assetId);
    const { data, error } = await q;
    if (error) console.error("[share_server.collection]", error.message);
    return (data ?? []).map((row) => row.asset);
  }
  if (assetId && assetId !== link.subjectId) return [];
  const { data, error } = await sb
    .from("assets")
    .select(columns)
    .eq("id", link.subjectId)
    .eq("project_id", link.projectId)
    .is("deleted_at", null);
  if (error) console.error("[share_server.asset]", error.message);
  return data ?? [];
}

/** What the page shows: `{ title, assets }`. */
export async function loadShared(link) {
  const sb = await db();
  const [rows, collection] = await Promise.all([
    sharedRows(sb, link, PUBLIC_ASSET_COLUMNS),
    link.subjectType === "collection"
      ? sb.from("collections").select("name").eq("id", link.subjectId).is("deleted_at", null).maybeSingle()
      : null,
    sb.rpc("touch_share_link", { p_token: link.token }),
  ]);
  const heldBack = await heldBackIds(sb, rows.map((row) => row.id));
  const assets = rows.map((row) => ({ ...publicAsset(row), heldBack: heldBack.has(row.id) }));
  return { title: (collection ? collection.data?.name : assets[0]?.name) || link.name, assets };
}

// Files that are sold or locked elsewhere are only shown small here. When that can't be checked, they are held back.
async function heldBackIds(sb, ids) {
  const { data, error } = await sb.rpc("held_back_assets", { p_assets: ids });
  if (error) console.error("[share_server.heldBack]", error.message);
  return new Set(error ? ids : data);
}

/** The storage row behind one of the link's files, or null when it isn't on the link or is held back. */
export async function loadSharedFile(link, assetId, columns) {
  const sb = await db();
  const [row] = await sharedRows(sb, link, columns, assetId);
  return row && !(await heldBackIds(sb, [row.id])).size ? row : null;
}

export async function countShareDownload(linkId) {
  const { error } = await (await db()).rpc("count_share_download", { p_id: linkId });
  if (error) console.error("[share_server.countDownload]", error.message);
}
