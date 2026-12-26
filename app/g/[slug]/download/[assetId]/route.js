import { NextResponse } from "next/server";

import { gallerySellsFile } from "@/lib/commerce/server";
import { loadGalleryDownload, openGallery } from "@/lib/supabase/gallery_server";
import { DOWNLOAD_COLUMNS, assetDownloadResponse } from "@/lib/storage/download_response";

export const runtime = "nodejs";
export const maxDuration = 300;

function notFound() {
  return NextResponse.json({ error: "not_found" }, { status: 404 });
}

/**
 * Download one asset from a gallery whose download mode is "open".
 *
 * Runs the same access check as the page itself (visibility, publish state,
 * expiry and the password cookie), then confirms the asset really belongs to
 * this gallery — so the route can't be used to pull arbitrary project assets.
 * A file the gallery sells is only handed over through a paid order.
 * The response itself (signed redirect or streamed attachment) is shared with
 * the store's paid-download route.
 */
export async function GET(request, { params }) {
  const { slug, assetId } = await params;
  const opened = await openGallery(slug);
  // A gated gallery answers exactly like a missing one, as the page does.
  if (!opened || opened.problem) return notFound();
  const { gallery } = opened;
  if (gallery.downloadMode !== "open") {
    return NextResponse.json({ error: "downloads_disabled" }, { status: 403 });
  }

  const row = await loadGalleryDownload(gallery, assetId, DOWNLOAD_COLUMNS);
  if (!row) return notFound();
  if (await gallerySellsFile(gallery, assetId)) return NextResponse.json({ error: "for_sale" }, { status: 403 });
  return assetDownloadResponse(row, { request });
}
