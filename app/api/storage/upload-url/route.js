import { NextResponse } from "next/server";
import { requireProjectAccess } from "@/lib/storage/auth";
import { throttle } from "@/lib/storage/throttle";
import { issueUploadUrl } from "@/lib/storage/service";
import { isStorageConfigured } from "@/lib/storage/service";

export const runtime = "nodejs";

export async function POST(request) {
  if (!isStorageConfigured()) {
    return NextResponse.json({ error: "storage_unconfigured" }, { status: 503 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const { projectId, assetId, filename, contentType, sizeBytes, uploadJobId } = body ?? {};
  if (!projectId || !filename || !contentType || !sizeBytes || !uploadJobId) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const access = await requireProjectAccess({ projectId, action: "write" });
  if (access.response) return access.response;

  const limited = throttle("uploadUrl", access.userId);
  if (limited) return limited;

  const result = await issueUploadUrl({ projectId, assetId, filename, contentType, sizeBytes, uploadJobId });
  if (result.error === "too_large" || result.error === "storage_full") {
    const status = result.error === "storage_full" ? 507 : 413;
    return NextResponse.json({ error: result.error }, { status });
  }
  if (result.error === "unsupported_type") return NextResponse.json({ error: "unsupported_type" }, { status: 415 });
  if (result.error === "storage_unconfigured") return NextResponse.json({ error: "storage_unconfigured" }, { status: 503 });
  if (result.error === "version_locked") return NextResponse.json({ error: "version_locked" }, { status: 423 });
  if (result.error) return NextResponse.json({ error: result.error }, { status: 400 });
  return NextResponse.json(result);
}
