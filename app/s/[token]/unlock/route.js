import { NextResponse } from "next/server";

import { PASSWORD_STATUS, rememberUnlock, tryPagePassword } from "@/lib/supabase/page_access";
import { openShare } from "@/lib/supabase/share_server";

/** Password check for a protected shared link, with the same rules as a gallery's. */
export async function POST(request, { params }) {
  const { token } = await params;
  let password = "";
  try {
    ({ password } = await request.json());
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const opened = await openShare(token);
  if (!opened) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!opened.problem) return NextResponse.json({ ok: true });

  const { link, passwordHash } = opened;
  const outcome = await tryPagePassword({ kind: "share", id: link.id, passwordHash, attempt: password, request });
  if (outcome !== "ok") return NextResponse.json({ error: outcome }, { status: PASSWORD_STATUS[outcome] });
  return rememberUnlock(NextResponse.json({ ok: true }), "share", link.id, passwordHash);
}
