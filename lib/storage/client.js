"use client";

import { uniqueId } from "@/lib/utils";
import { normalizeQuality } from "@/lib/storage/presets";
import { makeThumbnails, optimizeImageForUpload } from "@/lib/storage/optimize-client";
import { runUploadTicket } from "@/lib/storage/ticket";
import { playgroundHandler } from "@/lib/playground/mode";

const BASE = process.env.NEXT_PUBLIC_BASE_PATH || "";
const PROXY_LIMIT = 4 * 1024 * 1024;

export const UPLOAD_PHASE_LABELS = {
  optimizing: "Optimizing image…",
  hashing: "Preparing file…",
  presign: "Requesting upload…",
  uploading: "Uploading…",
  committing: "Saving to library…",
  thumbnailing: "Generating preview…",
  done: "Done",
};

export const UPLOAD_ERROR_MESSAGES = {
  bad_input: "Couldn't read that file.",
  invalid_url: "That isn't a valid http(s) link.",
  blocked_url: "That host can't be imported from.",
  too_many_redirects: "That link redirects too many times.",
  empty_file: "That link returned an empty file.",
  timeout: "The source took too long to respond.",
  fetch_failed: "Couldn't download from that link.",
  cancelled: "Upload cancelled.",
  too_large: "That file exceeds the size limit.",
  storage_full: "Storage is full — free space or try a smaller file.",
  unsupported_type: "That file type isn't supported.",
  type_mismatch: "That file's contents don't match its type — it may have been renamed.",
  version_locked: "This version was approved and is locked. Reopen its review to replace the file.",
  rate_limited: "Too many uploads at once — wait a minute and try again.",
  storage_unconfigured: "Storage isn't configured on the server.",
  unauthorized: "You're signed out — sign in and try again.",
  forbidden: "You don't have permission to upload here.",
  not_found: "Upload target not found.",
  not_committed: "Upload finished but couldn't be saved.",
  no_url: "Couldn't start the upload.",
  upload_failed: "Upload failed — check your connection and retry.",
  proxy_failed: "Upload failed on the server path.",
  commit_failed: "Upload finished but couldn't be saved.",
  server: "Something went wrong — try again.",
};

function api(path) {
  return `${BASE}${path}`;
}

function httpToCode(status) {
  if (status === 413) return "too_large";
  if (status === 507) return "storage_full";
  if (status === 415) return "unsupported_type";
  if (status === 422) return "type_mismatch";
  if (status === 423) return "version_locked";
  if (status === 429) return "rate_limited";
  if (status === 503) return "storage_unconfigured";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "not_committed";
  return "server";
}

async function sha256Hex(file) {
  try {
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch (e) {
    console.error("[storage.sha256]", e);
    return null;
  }
}

function putViaXhr(url, file, contentType, onProgress, signal) {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url, true);
    xhr.setRequestHeader("Content-Type", contentType || "application/octet-stream");

    if (signal) {
      if (signal.aborted) return resolve(false);
      signal.addEventListener("abort", () => xhr.abort(), { once: true });
    }
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && typeof onProgress === "function") {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300);
    xhr.onerror = () => resolve(false);
    xhr.onabort = () => resolve(false);
    xhr.send(file);
  });
}

// `proxy` streams the bytes through this origin (for canvas editing); pass a
// `version` token with it, since proxied responses are cached as immutable.
export function assetFileUrl(assetId, { download, format, proxy, version } = {}) {
  if (!assetId) return "";
  const qp = new URLSearchParams();
  if (download) qp.set("download", "1");
  if (format) qp.set("format", format);
  if (proxy) qp.set("proxy", "1");
  if (proxy && version) qp.set("v", String(version));
  const qs = qp.toString();
  return api(`/api/assets/${assetId}/file${qs ? `?${qs}` : ""}`);
}

export async function signAssetUrls(keys) {
  const playground = playgroundHandler("signAssetUrls");
  if (playground) return playground(keys);

  try {
    if (!Array.isArray(keys) || keys.length === 0) return {};
    const res = await fetch(api("/api/storage/sign"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keys }),
    });
    if (!res.ok) {
      console.error("[storage.sign]", res.status);
      return null;
    }
    const data = await res.json();
    return data.urls || {};
  } catch (e) {
    console.error("[storage.sign]", e);
    return null;
  }
}

export async function deleteAssetFile(assetId) {
  const playground = playgroundHandler("deleteAssetFile");
  if (playground) return playground(assetId);

  try {
    if (!assetId) return false;
    const res = await fetch(api("/api/storage/object"), {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assetId }),
    });
    if (!res.ok) {
      console.error("[storage.delete]", res.status);
      return false;
    }
    return true;
  } catch (e) {
    console.error("[storage.delete]", e);
    return false;
  }
}

export const REMOTE_IMPORT_MAX_BYTES = PROXY_LIMIT;

export async function importAssetFromUrl(url, {
  projectId,
  uploadJobId,
  name,
  status,
  folder,
  tags,
  quality,
  onError,
  signal,
} = {}) {
  const playground = playgroundHandler("importAssetFromUrl");
  if (playground) return playground(url, { projectId, name, status, folder, tags });

  const fail = (code, message) => {
    try {
      onError?.(code);
    } catch {
    }
    console.error("[storage.remote]", message);
    return null;
  };

  if (!url || !projectId || !uploadJobId) return fail("bad_input", "bad input");
  try {
    const res = await fetch(api("/api/storage/remote"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        uploadJobId,
        url,
        name,
        status,
        folder,
        tags,
        quality: quality && quality !== "original" ? quality : undefined,
      }),
      signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) return fail(data?.error || httpToCode(res.status), `remote import failed (${res.status})`);
    if (!data?.asset) return fail("not_committed", "remote import returned no asset");
    return data.asset;
  } catch (e) {
    if (e?.name === "AbortError" || signal?.aborted) return fail("cancelled", "cancelled");
    return fail("server", e?.message || "remote import failed");
  }
}

export async function uploadAsset(file, { projectId, assetId, name, type, status, folder, tags, quality, uploadJobId: jobId, onProgress, onPhase, onError, signal } = {}) {
  const playground = playgroundHandler("uploadAsset");
  if (playground) {
    return playground(file, { projectId, assetId, name, type, status, folder, tags, onProgress, onPhase, onError, signal });
  }

  const phase = (p) => {
    try {
      onPhase?.(p);
    } catch {
    }
  };
  const fail = (code, message) => {
    try {
      onError?.(code);
    } catch {
    }
    console.error("[storage.upload]", message);
    return null;
  };
  const report = (p) => {
    if (typeof onProgress === "function") onProgress(p);
  };

  async function proxyUpload({ uploadJobId, file: target, filename, contentType, checksum, quality: preset }) {
    phase("uploading");
    const form = new FormData();
    form.append("file", target, filename);
    form.append("projectId", projectId);
    form.append("uploadJobId", uploadJobId);
    if (assetId) form.append("assetId", assetId);
    if (name) form.append("name", name);
    if (type) form.append("type", type);
    if (status) form.append("status", status);
    if (folder) form.append("folder", folder);
    if (checksum) form.append("checksum", checksum);
    if (tags) form.append("tags", JSON.stringify(tags));
    if (preset && preset !== "original") form.append("quality", preset);
    try {
      const proxyRes = await fetch(
        api(`/api/storage/upload?projectId=${encodeURIComponent(projectId)}`),
        { method: "POST", body: form, signal },
      );
      if (!proxyRes.ok) return fail(httpToCode(proxyRes.status), `proxy upload failed (${proxyRes.status})`);
      report(92);
      return commit({ uploadJobId, key: null, filename, checksum, fromProxy: proxyRes, source: target });
    } catch (e) {
      if (e?.name === "AbortError" || signal?.aborted) return fail("cancelled", "cancelled");
      return fail("proxy_failed", e?.message || "proxy upload failed");
    }
  }

  // Preview failures do not fail the original upload.
  async function attachThumbnail(asset, source) {
    if (!asset?.id) return asset;
    try {
      phase("thumbnailing");
      const thumbs = await makeThumbnails(source);
      if (!thumbs) return asset;
      const form = new FormData();
      form.append("assetId", asset.id);
      if (thumbs.preview) form.append("file", thumbs.preview, "thumb.webp");
      if (thumbs.mini) form.append("mini", thumbs.mini, "mini.webp");
      const res = await fetch(api("/api/storage/thumbnail"), { method: "POST", body: form, signal });
      if (!res.ok) return asset;
      const data = await res.json().catch(() => null);
      return {
        ...asset,
        ...(data?.thumbnailUrl ? { thumbnailUrl: data.thumbnailUrl } : {}),
        ...(data?.miniThumbnailUrl ? { miniThumbnailUrl: data.miniThumbnailUrl } : {}),
      };
    } catch {
      return asset;
    }
  }

  async function commit({ uploadJobId, key, filename, checksum, fromProxy, quality: preset, parts, response, providerKey, source }) {
    phase("committing");
    if (fromProxy) {
      if (typeof onProgress === "function") onProgress(100);
      const data = await fromProxy.json().catch(() => null);
      const asset = await attachThumbnail(data?.asset ?? null, source);
      phase("done");
      return asset;
    }
    const commitRes = await fetch(api("/api/storage/commit"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uploadJobId, key, assetId, checksum,
        name: name || filename,
        type, status, folder, tags, quality: preset,
        parts, response, providerKey,
      }),
      signal,
    });
    if (!commitRes.ok) return fail(httpToCode(commitRes.status), `commit failed (${commitRes.status})`);
    report(100);
    const data = await commitRes.json().catch(() => null);
    const asset = await attachThumbnail(data?.asset ?? null, source);
    phase("done");
    return asset;
  }

  try {
    if (!(file instanceof Blob) || !projectId) return fail("bad_input", "bad input");
    if (signal?.aborted) return fail("cancelled", "cancelled");

    const preset = normalizeQuality(quality);

    let optimized = file;
    if (preset !== "original") {
      phase("optimizing");
      optimized = await optimizeImageForUpload(file, preset);
    }

    // A caller-prepared job row (e.g. a Drive import) keeps its source/metadata;
    // the server only fills in the storage columns.
    const uploadJobId = jobId || uniqueId();
    const filename = optimized.name || file.name || "file";
    const contentType = optimized.type || file.type || "application/octet-stream";
    const sizeBytes = optimized.size;

    phase("hashing");
    report(2);
    const checksum = await sha256Hex(optimized);

    phase("presign");
    const urlRes = await fetch(api("/api/storage/upload-url"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, assetId, filename, contentType, sizeBytes, uploadJobId, quality: preset }),
      signal,
    });
    if (!urlRes.ok) return fail(httpToCode(urlRes.status), `upload-url failed (${urlRes.status})`);
    const { url, key, mode, ticket, uploadRef, backend } = await urlRes.json();
    if (!key) return fail("no_url", "no key");

    // Pool tickets carry their own transfer description; the S3 presigned and
    // proxy paths below stay exactly as they were.
    if (backend === "pool" && mode && ticket) {
      phase("uploading");
      let result;
      try {
        result = await runUploadTicket({
          ticket, mode, file: optimized,
          onProgress: (p) => report(8 + Math.round(p * 84)),
        });
      } catch (e) {
        if (signal?.aborted) return fail("cancelled", "cancelled");
        return fail("upload_failed", e?.message || "pool ticket upload failed");
      }
      report(92);
      return commit({
        uploadJobId, key, filename, checksum, quality: preset, source: optimized,
        parts: result.parts, response: result.response, providerKey: result.providerKey,
      });
    }

    if (mode === "proxy" || !url) {
      if (optimized.size > PROXY_LIMIT) return fail("too_large", "file exceeds the proxy size ceiling");
      return proxyUpload({ uploadJobId, file: optimized, filename, contentType, checksum, quality: preset });
    }

    report(8);
    phase("uploading");
    const direct = await putViaXhr(url, optimized, contentType, (p) => {
      report(8 + Math.round(p * 0.8));
    }, signal);

    if (!direct && optimized.size <= PROXY_LIMIT && !signal?.aborted) {
      return proxyUpload({ uploadJobId, file: optimized, filename, contentType, checksum, quality: preset });
    }
    if (!direct) {
      if (signal?.aborted) return fail("cancelled", "cancelled");
      return fail("upload_failed", "direct upload failed");
    }

    report(92);
    return commit({ uploadJobId, key, filename, checksum, quality: preset, source: optimized });
  } catch (e) {
    if (e?.name === "AbortError" || signal?.aborted) return fail("cancelled", "cancelled");
    console.error("[storage.upload]", e);
    try {
      onError?.("server");
    } catch {
    }
    return null;
  }
}
