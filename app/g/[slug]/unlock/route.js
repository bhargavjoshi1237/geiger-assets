import { NextResponse } from "next/server";

import { openGallery } from "@/lib/supabase/gallery_server";
import { PASSWORD_STATUS, rememberUnlock, tryPagePassword } from "@/lib/supabase/page_access";

/**
 * Password check for a protected gallery.
 *
 * The compare happens on the server, so the stored password never travels to
 * the client. A match sets a signed httpOnly cookie that every route under
 * /g/<slug> checks on the next request. Wrong tries are limited.
 */
export async function POST(request, { params }) {
  const { slug } = await params;
  let password = "";
  try {
    ({ password } = await request.json());
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const opened = await openGallery(slug);
  if (!opened || (opened.problem && opened.problem !== "password")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!opened.problem) return NextResponse.json({ ok: true });

  const { gallery, passwordHash } = opened;
  const outcome = await tryPagePassword({ kind: "gallery", id: gallery.id, passwordHash, attempt: password, request });
  if (outcome !== "ok") return NextResponse.json({ error: outcome }, { status: PASSWORD_STATUS[outcome] });
  return rememberUnlock(NextResponse.json({ ok: true }), "gallery", gallery.id, passwordHash);
}
