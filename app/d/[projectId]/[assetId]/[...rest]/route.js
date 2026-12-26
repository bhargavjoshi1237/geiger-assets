import { NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase/server";
import { isStorageConfigured, proxyStreamResponse } from "@/lib/storage/service";
import { streamToBuffer, visitorFileResponse } from "@/lib/storage/download_response";
import { backendForRef, refFromAssetRow, writeBackend } from "@/lib/storage/backends/index.js";
import {
  canonicalFor,
  checkReferrer,
  derivativeKeyFor,
  mergeSteps,
  normalizePolicy,
  parseTransformPath,
  queryToCanonical,
  resolveFormat,
  resolveQuality,
  runTransform,
  splitRest,
  validatePlan,
} from "@/lib/image/transform";
import { verifyDeliverySignature } from "@/lib/delivery/signing";

export const runtime = "nodejs";

const IMMUTABLE = "public, max-age=31536000, immutable";
// Originals change with new versions, so they are deliberately not immutable.
// This also has to stay well under S3_SIGNED_URL_TTL so a cached redirect can
// never outlive the signed URL it points at.
const ORIGINAL_CACHE = "public, max-age=300";

// Files for sale, on locked posts, or never chosen for public delivery stay
// private; the database decides (see the public_delivery_rules migration). An
// unanswered question counts as private.
async function isDeliverable(sb, assetId) {
  const { data, error } = await sb.schema("assets").rpc("delivery_block", { p_asset: assetId });
  if (error) console.error("[delivery.block]", error.message);
  return !error && data === null;
}

// The row behind a delivery address, or null when it isn't delivered publicly.
async function loadAsset(id, projectId) {
  try {
    const sb = await createServiceSupabase();
    const { data, error } = await sb
      .schema("assets")
      .from("assets")
      .select("*")
      .eq("id", id)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) {
      console.error("[delivery.asset]", error.message);
      return null;
    }
    if (!data?.delivery_enabled || !data.storage_key || data.project_id !== projectId) return null;
    return (await isDeliverable(sb, id)) ? data : null;
  } catch (e) {
    console.error("[delivery.asset]", e?.message || e);
    return null;
  }
}

async function loadPolicy(projectId) {
  try {
    const sb = await createServiceSupabase();
    const { data, error } = await sb
      .schema("assets")
      .from("delivery_settings")
      .select("*")
      .eq("project_id", projectId)
      .maybeSingle();
    if (error) {
      console.error("[delivery.policy]", error.message);
      return null;
    }
    return normalizePolicy(data);
  } catch (e) {
    console.error("[delivery.policy]", e?.message || e);
    return null;
  }
}

export async function GET(request, { params }) {
  const { projectId, assetId, rest } = await params;
  if (!isStorageConfigured()) {
    return NextResponse.json({ error: "storage_unconfigured" }, { status: 503 });
  }

  const { segments, filename } = splitRest(rest);
  const url = new URL(request.url);

  // Query form is accepted and 308-redirects to the canonical path form.
  if (!segments.length) {
    const canonical = queryToCanonical(url.searchParams);
    if (canonical) {
      const sig = url.searchParams.get("sig");
      const dest = `${process.env.NEXT_PUBLIC_BASE_PATH || ""}/d/${projectId}/${assetId}/${canonical}/${filename}${sig ? `?sig=${encodeURIComponent(sig)}` : ""}`;
      return NextResponse.redirect(new URL(dest, request.url), { status: 308 });
    }
  }

  // A private, disabled, missing or foreign-project asset 404s.
  const asset = await loadAsset(assetId, projectId);
  if (!asset) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  // No saved policy means the defaults; one that couldn't be read means nothing
  // is served, because it may ask for signed addresses.
  const policy = await loadPolicy(projectId);
  if (!policy) return NextResponse.json({ error: "unavailable" }, { status: 503 });

  const referrerError = checkReferrer(request, policy);
  if (referrerError) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const canonical = canonicalFor(assetId, segments);
  const sig = url.searchParams.get("sig");
  if (policy.requireSignedUrls) {
    let secret = null;
    try {
      const sb = await createServiceSupabase();
      const { data } = await sb
        .schema("assets")
        .from("delivery_settings")
        .select("signing_secret")
        .eq("project_id", projectId)
        .maybeSingle();
      secret = data?.signing_secret || null;
    } catch {
      secret = null;
    }
    if (!verifyDeliverySignature({ projectId, assetId, canonical, filename, secret, signature: sig })) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
  }

  // No transforms: the original, through a link that expires or streamed.
  if (!segments.length) {
    const file = await visitorFileResponse(asset, { request, cacheControl: ORIGINAL_CACHE });
    return file || NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  // Everything below this line is the transform engine. The originals branch
  // has already returned, so this gate costs a disabled project one cheap
  // invocation and no sharp CPU, no storage read and no derivative write.
  if (!policy.transformsEnabled) {
    return NextResponse.json({ error: "transforms_disabled" }, { status: 403 });
  }

  let steps;
  try {
    steps = parseTransformPath(segments);
  } catch (e) {
    return NextResponse.json({ error: "bad_transform" }, { status: 400 });
  }
  const plan = mergeSteps(steps);
  const policyError = validatePlan(plan, policy);
  if (policyError) return NextResponse.json({ error: "transform_rejected" }, { status: 400 });

  // An overlay is a copy of that file, so it must be delivered publicly too.
  const overlays = new Map();
  for (const { kind, assetId: overlayId } of plan.overlays) {
    if (kind !== "asset" || overlays.has(overlayId)) continue;
    const overlay = await loadAsset(overlayId, projectId);
    if (!overlay) return NextResponse.json({ error: "overlay_not_found" }, { status: 404 });
    overlays.set(overlayId, refFromAssetRow(overlay));
  }

  const format = resolveFormat(plan, request.headers.get("accept"));
  const quality = resolveQuality(plan);
  // The storage key changes with every version, so a replaced file is redone.
  const cacheInput = `${canonical}::f_${format}::q_${quality}::${asset.storage_key}`;
  const key = derivativeKeyFor(assetId, cacheInput, format);

  // Cache hit: serve the stored derivative. Derivatives are cache objects
  // without asset rows: they are checked and written on the write backend, never
  // resolved from the original's row.
  const writeBe = writeBackend();
  const derivRef = { backend: writeBe.id, key };
  const hit = await writeBe.head(derivRef);
  if (hit) {
    const cached = await proxyStreamResponse(key, {
      filename,
      request,
      ref: { ...derivRef, ...(hit.fileId ? { fileId: hit.fileId } : {}) },
      cacheControl: IMMUTABLE,
    });
    if (cached) return cached;
  }

  const originalRef = refFromAssetRow(asset);
  const original = await backendForRef(originalRef).getStream(originalRef);
  const source = await streamToBuffer(original?.stream);
  if (!source) return NextResponse.json({ error: "not_found" }, { status: 404 });

  let result;
  try {
    result = await runTransform(source, plan, {
      accept: request.headers.get("accept"),
      loadOverlay: async (overlayId) => {
        const overlayRef = overlays.get(overlayId);
        const gotOverlay = await backendForRef(overlayRef).getStream(overlayRef);
        return streamToBuffer(gotOverlay?.stream);
      },
    });
  } catch (e) {
    console.error("[delivery.transform]", e?.message || e);
    return NextResponse.json({ error: "transform_failed" }, { status: 500 });
  }

  await writeBe.put({ key, body: result.bytes, contentType: result.contentType });

  return new Response(result.bytes, {
    headers: {
      "Content-Type": result.contentType,
      "Cache-Control": IMMUTABLE,
    },
  });
}
