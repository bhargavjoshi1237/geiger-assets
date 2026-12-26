// What outside visitors do in a gallery, written on their behalf by
// app/g/[slug]/visitor/route.js. The staff side of the same tables is
// ./gallery_audience.
//
// Server-only by construction: ./server reads next/headers. Nothing here
// throws; a failed write is logged and returned as null.

import { createServiceSupabase } from "./server";
import { loadGalleryAssets } from "./gallery_server";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const text = (value, max) => String(value ?? "").trim().slice(0, max);

async function db() {
  return (await createServiceSupabase()).schema("assets");
}

function failed(scope, error) {
  if (error) console.error(`[gallery_visitors.${scope}]`, error.message);
  return Boolean(error);
}

/** The visitor behind a browser token, created on first sight. */
export async function resolveVisitor(gallery, token) {
  const visitors = (await db()).from("gallery_visitors");
  const find = () =>
    visitors.select("id, name, email").eq("gallery_id", gallery.id).eq("token", token).is("deleted_at", null).maybeSingle();

  const { data: known, error } = await find();
  if (failed("resolve", error)) return null;
  if (known) return known;

  const { data: created, error: createError } = await visitors
    .insert({ project_id: gallery.projectId, gallery_id: gallery.id, token })
    .select("id, name, email")
    .single();
  if (!createError) return created;
  // Two requests from the same new browser can race; the other one's row is the visitor.
  if (createError.code === "23505") return (await find()).data ?? null;
  failed("create", createError);
  return null;
}

async function logEvent(sb, gallery, visitor, kind, assetId = null) {
  const { error } = await sb.from("gallery_events").insert({
    project_id: gallery.projectId,
    gallery_id: gallery.id,
    visitor_id: visitor.id,
    asset_id: assetId,
    kind,
  });
  failed("event", error);
}

const actions = {
  async hello(sb, gallery, visitor) {
    const [{ data: favorites, error }] = await Promise.all([
      sb.from("gallery_favorites").select("asset_id").eq("visitor_id", visitor.id).is("deleted_at", null),
      sb.from("gallery_visitors").update({ last_seen_at: new Date().toISOString() }).eq("id", visitor.id),
      logEvent(sb, gallery, visitor, "view"),
    ]);
    if (failed("hello", error)) return null;
    return { visitor: { name: visitor.name, email: visitor.email ?? "" }, favorites: favorites.map((f) => f.asset_id) };
  },

  async identify(sb, gallery, visitor, body) {
    const email = text(body.email, 254);
    if (!EMAIL_RE.test(email)) return { error: "Enter a valid email address." };
    const { error } = await sb.from("gallery_visitors").update({ name: text(body.name, 200), email }).eq("id", visitor.id);
    return failed("identify", error) ? null : { ok: true };
  },

  async favorite(sb, gallery, visitor, { assetId, on }) {
    if (!gallery.allowFavorites) return { error: "Favorites are off for this gallery." };
    const { error } = on
      ? await sb.from("gallery_favorites").insert({
          project_id: gallery.projectId,
          gallery_id: gallery.id,
          visitor_id: visitor.id,
          asset_id: assetId,
        })
      : await sb
          .from("gallery_favorites")
          .update({ deleted_at: new Date().toISOString() })
          .eq("visitor_id", visitor.id)
          .eq("asset_id", assetId)
          .is("deleted_at", null);
    // Already a favorite is fine.
    if (error && error.code !== "23505") return failed("favorite", error) ? null : {};
    if (!error) await logEvent(sb, gallery, visitor, on ? "favorite" : "unfavorite", assetId);
    return { ok: true };
  },

  async request(sb, gallery, visitor, body) {
    if (gallery.downloadMode !== "request") return { error: "This gallery doesn't take download requests." };
    const { data: favorites } = await sb
      .from("gallery_favorites")
      .select("asset_id")
      .eq("visitor_id", visitor.id)
      .is("deleted_at", null);
    const assetIds = (favorites ?? []).map((f) => f.asset_id);
    const { error } = await sb.from("gallery_download_requests").insert({
      project_id: gallery.projectId,
      gallery_id: gallery.id,
      visitor_id: visitor.id,
      scope: assetIds.length ? "selection" : "gallery",
      asset_ids: assetIds,
      message: text(body.message, 2000),
    });
    if (failed("request", error)) return null;
    await logEvent(sb, gallery, visitor, "request");
    return { ok: true };
  },

  async item_view(sb, gallery, visitor, { assetId }) {
    await logEvent(sb, gallery, visitor, "item_view", assetId);
    return { ok: true };
  },

  async download(sb, gallery, visitor, { assetId }) {
    await logEvent(sb, gallery, visitor, "download", assetId);
    return { ok: true };
  },
};

const NEEDS_ASSET = new Set(["favorite", "item_view", "download"]);

/** Run one visitor action. Returns the reply, `{ error }` when it isn't allowed, or null when it couldn't be saved. */
export async function recordVisitorAction(gallery, visitor, body) {
  const run = Object.hasOwn(actions, body.action) ? actions[body.action] : null;
  if (!run) return { error: "Unknown action." };
  if (NEEDS_ASSET.has(body.action)) {
    const items = await loadGalleryAssets(gallery);
    if (!items.some((row) => row.asset?.id === body.assetId)) return { error: "That isn't in this gallery." };
  }
  return run(await db(), gallery, visitor, body);
}
