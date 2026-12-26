import { NextResponse } from "next/server";

import { rateLimit } from "@/lib/media/ratelimit";
import { openGallery } from "@/lib/supabase/gallery_server";
import { recordVisitorAction, resolveVisitor } from "@/lib/supabase/gallery_visitors";
import { visitorAddress } from "@/lib/supabase/page_access";

export const runtime = "nodejs";

const TOKEN_RE = /^[A-Za-z0-9]{16,64}$/;

/**
 * Everything a visitor does on a public gallery: arriving, giving their
 * details, favourites, download requests and the view trail.
 *
 * Visitors have no database access, so this runs the same access check as the
 * page and writes for them. The random token their browser keeps is their
 * identity; the gallery and project always come from the address.
 */
export async function POST(request, { params }) {
  if (!rateLimit(`gallery-visitor:${visitorAddress(request)}`, { limit: 300 }).ok) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  const { slug } = await params;
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  if (!TOKEN_RE.test(String(body?.token ?? ""))) return NextResponse.json({ error: "Bad request" }, { status: 400 });

  const opened = await openGallery(slug);
  if (!opened || opened.problem) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const visitor = await resolveVisitor(opened.gallery, body.token);
  const result = visitor && (await recordVisitorAction(opened.gallery, visitor, body));
  if (!result) return NextResponse.json({ error: "Couldn't save that." }, { status: 500 });
  if (result.error) return NextResponse.json(result, { status: 400 });
  return NextResponse.json(result);
}
