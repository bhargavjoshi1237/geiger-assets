if (typeof window !== "undefined") {
  throw new Error("lib/storage/download_response is server-only.");
}

// Sends a stored file to someone who isn't a signed-in member: buyers, gallery
// and share-link visitors, fans, and the public delivery address. Each caller
// decides whether the visitor may have the file.
//
// Visitors never see where a file is stored. S3 files get a signed URL that
// runs out; pool files are streamed, because the pool's own address keeps
// working for ever.

import { NextResponse } from "next/server";
import sharp from "sharp";
import { attachment, isStorageConfigured, proxyStreamResponse } from "@/lib/storage/service";
import { backendForRef, refFromAssetRow } from "@/lib/storage/backends/index.js";
import { fetchRemoteFile } from "@/lib/storage/remote";
import { s3Config } from "@/lib/s3/config";
import { mergeSteps, parseTransformPath, runTransform } from "@/lib/image/transform";

/** The columns a download needs from assets.assets. */
export const DOWNLOAD_COLUMNS =
  "id,name,type,original_filename,mime_type,size_bytes,thumbnail_url,storage_key,pool_file_id,pool_url";

// A streamed file has to finish within the function's time limit, so past this
// size a link that expires by itself is used when the pool has one.
const LARGE_FILE_BYTES = 100 * 1024 * 1024;

// Files that only exist at another address are read whole before they are passed on.
const REMOTE_FILE_BYTES = 50 * 1024 * 1024;

// The biggest edge of an on-page picture. Without download rights it also stays well under the original's size.
const PREVIEW_EDGE = 1600;
const LIMITED_PREVIEW_EDGE = 1280;

const RESIZABLE = /^image\/(jpeg|png|webp|avif|tiff|gif|heic|heif)$/i;
const FORMAT_EXT = { jpg: "jpg", webp: "webp", png: "png" };

export async function streamToBuffer(body) {
  if (!body) return null;
  if (typeof body.arrayBuffer === "function") return Buffer.from(await body.arrayBuffer());
  if (typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }
  if (typeof body[Symbol.asyncIterator] === "function") {
    const chunks = [];
    for await (const chunk of body) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  }
  return null;
}

function renamed(filename, ext) {
  const base = String(filename || "download").replace(/\.[a-z0-9]{1,5}$/i, "");
  return `${base}.${ext}`;
}

async function renditionResponse(ref, row, { maxEdge, format, filename }) {
  const got = await backendForRef(ref).getStream(ref);
  const buffer = await streamToBuffer(got?.stream);
  if (!buffer) return null;
  const target = FORMAT_EXT[format] || "jpg";
  const segment = maxEdge ? `w_${maxEdge},h_${maxEdge},c_fit,f_${target},q_90` : `f_${target},q_92`;
  const plan = mergeSteps(parseTransformPath([segment]));
  const out = await runTransform(buffer, plan, {});
  return new Response(out.bytes, {
    headers: {
      "Content-Type": out.contentType,
      "Content-Length": String(out.bytes.length),
      "Content-Disposition": attachment(renamed(filename, out.ext)),
      "Cache-Control": "private, no-store",
    },
  });
}

/** A picture of `row` to look at on a page. `fullSize` allows one as large as a small original. */
export async function imagePreviewResponse(row, { fullSize = false } = {}) {
  const ref = refFromAssetRow(row);
  const size = Number(row.size_bytes) || 0;
  if (!ref || !isStorageConfigured() || !RESIZABLE.test(row.mime_type || "") || size > LARGE_FILE_BYTES) {
    return NextResponse.json({ error: "no_preview" }, { status: 404 });
  }
  try {
    const got = await backendForRef(ref).getStream(ref);
    const buffer = await streamToBuffer(got?.stream);
    const image = sharp(buffer, { limitInputPixels: 100_000_000 });
    const { width, height } = await image.metadata();
    const edge = fullSize ? PREVIEW_EDGE : Math.min(LIMITED_PREVIEW_EDGE, Math.max(512, Math.round(Math.max(width, height) * 0.6)));
    const bytes = await image.rotate().resize(edge, edge, { fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
    return new Response(bytes, {
      headers: {
        "Content-Type": "image/webp",
        "Content-Length": String(bytes.length),
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    console.error("[download.preview]", err?.message);
    return NextResponse.json({ error: "no_preview" }, { status: 502 });
  }
}

/**
 * The stored file behind `row`, or null when it has none or it can't be read.
 * `ttl` is how long an S3 link lives, in seconds.
 */
export async function visitorFileResponse(row, { request, download = false, cacheControl = "private, no-store", ttl } = {}) {
  const ref = refFromAssetRow(row);
  if (!ref || !isStorageConfigured()) return null;
  const filename = row.original_filename || row.name || "download";
  const backend = backendForRef(ref);

  let url = null;
  if (ref.backend === "s3" && s3Config().presignedReads) url = await backend.signRead(ref, { download, filename, ttl });
  if (ref.backend === "pool" && Number(row.size_bytes) > LARGE_FILE_BYTES) url = await backend.temporaryRead(ref);
  if (url) return NextResponse.redirect(url, { status: 307, headers: { "Cache-Control": cacheControl } });

  return proxyStreamResponse(ref.key, { filename, download, request, ref, cacheControl });
}

/**
 * The "save this file" response for `row`. `maxEdge` asks for a downscaled
 * image and `format` for a converted one; anything that isn't a raster image,
 * or can't be converted, falls back to the original unless `strict`. Assets that
 * only exist as a remote URL are fetched and passed on as a download.
 */
export async function assetDownloadResponse(row, { maxEdge = null, format = "original", strict = false, request } = {}) {
  const filename = row.original_filename || row.name || "download";
  const ref = refFromAssetRow(row);

  if (ref && isStorageConfigured()) {
    const convert = FORMAT_EXT[format] && !(row.mime_type || "").includes(format === "jpg" ? "jpeg" : format);
    if ((maxEdge || convert) && RESIZABLE.test(row.mime_type || "")) {
      try {
        const resized = await renditionResponse(ref, row, { maxEdge, format, filename });
        if (resized) return resized;
      } catch (err) {
        console.error("[download.rendition]", err?.message);
      }
      // A buyer who paid for a smaller size must not be handed the original.
      if (maxEdge || strict) return NextResponse.json({ error: "Couldn't prepare this file. Try again shortly." }, { status: 502 });
    }
    const file = await visitorFileResponse(row, { request, download: true, ttl: 300 });
    return file || NextResponse.json({ error: "This file can't be read right now." }, { status: 502 });
  }

  if (!row.thumbnail_url) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const remote = await fetchRemoteFile(row.thumbnail_url, { maxBytes: REMOTE_FILE_BYTES });
  if (remote.error) {
    console.error("[download.remote]", remote.error);
    return NextResponse.json({ error: "This file can't be read right now." }, { status: 502 });
  }
  return new Response(remote.bytes, {
    headers: {
      "Content-Type": remote.contentType || row.mime_type || "application/octet-stream",
      "Content-Disposition": attachment(filename),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
