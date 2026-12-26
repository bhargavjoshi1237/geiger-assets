import { NextResponse } from "next/server";

import { requestAppUrl } from "@/lib/app_url";
import { createCheckout, previewCheckout } from "@/lib/commerce/server";
import { openGallery } from "@/lib/supabase/gallery_server";

export const runtime = "nodejs";

/**
 * Start checkout for a gallery cart.
 *
 * The same access check as the page runs first, so a gated gallery can't be
 * bought from. The cart is re-priced server-side from the catalogue — the
 * browser only says *what* it wants, never what it costs. Responds with the
 * URL to send the buyer to: Stripe Checkout, or the order page (pay by invoice,
 * or a free order that's already complete). With `preview: true`
 * it only prices the cart (and checks the discount code) and creates nothing.
 */
export async function POST(request, { params }) {
  const { slug } = await params;
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const opened = await openGallery(slug);
  if (!opened || opened.problem) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { gallery } = opened;

  if (body?.preview) {
    const preview = await previewCheckout({ gallery, body });
    if (preview.error) return NextResponse.json({ error: preview.error }, { status: preview.status || 400 });
    return NextResponse.json(preview);
  }

  const result = await createCheckout({ gallery, body, origin: requestAppUrl(request) });
  if (result.error) return NextResponse.json({ error: result.error }, { status: result.status || 400 });
  return NextResponse.json({ url: result.url, orderId: result.orderId });
}
