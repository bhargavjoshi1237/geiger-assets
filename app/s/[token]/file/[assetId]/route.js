import { NextResponse } from "next/server";

import { rateLimit } from "@/lib/media/ratelimit";
import { DOWNLOAD_COLUMNS, assetDownloadResponse, imagePreviewResponse, visitorFileResponse } from "@/lib/storage/download_response";
import { visitorAddress } from "@/lib/supabase/page_access";
import { countShareDownload, loadSharedFile, openShare } from "@/lib/supabase/share_server";

export const runtime = "nodejs";
export const maxDuration = 300;

function refused(error, status) {
  return NextResponse.json({ error }, { status });
}

/**
 * One file on a shared link.
 *
 *   ?download=1  the original, when the link allows downloads
 *   ?view=1      the original inline (video, audio, PDF), when the link allows downloads
 *   otherwise    a reduced-size picture of an image, which every link may show
 */
export async function GET(request, { params }) {
  if (!rateLimit(`share-file:${visitorAddress(request)}`, { limit: 240 }).ok) return refused("too_many_requests", 429);
  const { token, assetId } = await params;
  const opened = await openShare(token);
  if (!opened || opened.problem) return refused("not_found", 404);
  const { link } = opened;

  const query = new URL(request.url).searchParams;
  const download = query.get("download") === "1";
  const original = download || query.get("view") === "1";
  if (original && !link.allowDownload) return refused("downloads_disabled", 403);

  const row = await loadSharedFile(link, assetId, DOWNLOAD_COLUMNS);
  if (!row) return refused("not_found", 404);
  if (!original) return imagePreviewResponse(row, { fullSize: link.allowDownload });
  if (!download) return (await visitorFileResponse(row, { request })) || refused("unreadable", 502);

  const response = await assetDownloadResponse(row, { request });
  // Browsers fetch a big file in several parts; only its first one is a download.
  const range = request.headers.get("range");
  if (response.status < 400 && (!range || /^bytes=0-/.test(range))) await countShareDownload(link.id);
  return response;
}
