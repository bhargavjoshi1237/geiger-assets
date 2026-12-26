// Passwords on public pages (galleries and share links): checking a try, limiting
// how many can be made, and remembering a visitor who got it right.
//
// Server-only by construction: ./server reads next/headers.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

import { createServiceSupabase } from "./server";

const WINDOW_SECONDS = 15 * 60;
const VISITOR_TRIES = 10;
const PAGE_TRIES = 100;
const UNLOCK_SECONDS = 60 * 60 * 12;

function cookieName(kind, id) {
  return `geiger_${kind}_unlock_${id}`;
}

// Tied to the stored password, so changing the password closes every page it had opened.
function unlockValue(kind, id, passwordHash) {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) return "";
  return createHmac("sha256", secret).update(`unlock:${kind}:${id}:${passwordHash}`).digest("base64url");
}

/** Whether this browser already entered the page's current password. */
export async function isUnlocked(kind, id, passwordHash) {
  if (!passwordHash) return true;
  const expected = Buffer.from(unlockValue(kind, id, passwordHash));
  const given = Buffer.from((await cookies()).get(cookieName(kind, id))?.value ?? "");
  return expected.length > 0 && expected.length === given.length && timingSafeEqual(expected, given);
}

/** Remember on `response` that this browser entered the current password. */
export function rememberUnlock(response, kind, id, passwordHash) {
  response.cookies.set(cookieName(kind, id), unlockValue(kind, id, passwordHash), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: UNLOCK_SECONDS,
  });
  return response;
}

export function visitorAddress(request) {
  const forwarded = request.headers.get("x-forwarded-for") || request.headers.get("x-real-ip") || "";
  return forwarded.split(",")[0].trim() || "unknown";
}

/** Check one password try. Returns "ok", "wrong", "limited", or "error" when it can't be checked. */
export async function tryPagePassword({ kind, id, passwordHash, attempt, request }) {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error("[page_access] SUPABASE_SERVICE_ROLE_KEY is not set, so protected pages can't be opened.");
    return "error";
  }
  const db = (await createServiceSupabase()).schema("assets");
  const visitor = createHash("sha256").update(visitorAddress(request)).digest("hex").slice(0, 32);
  const counters = [
    { key: `${kind}:${id}:${visitor}`, limit: VISITOR_TRIES },
    { key: `${kind}:${id}`, limit: PAGE_TRIES },
  ];

  for (const { key, limit } of counters) {
    const { data: within, error } = await db.rpc("take_attempt", {
      p_key: key,
      p_limit: limit,
      p_window_seconds: WINDOW_SECONDS,
    });
    if (error) {
      console.error("[page_access.takeAttempt]", error.message);
      return "error";
    }
    if (!within) return "limited";
  }

  const { data: matches, error } = await db.rpc("page_password_matches", {
    p_hash: passwordHash,
    p_attempt: String(attempt ?? "").slice(0, 200),
  });
  if (error) {
    console.error("[page_access.passwordMatches]", error.message);
    return "error";
  }
  if (!matches) return "wrong";
  await Promise.all(counters.map(({ key }) => db.rpc("refund_attempt", { p_key: key })));
  return "ok";
}

export const PASSWORD_STATUS = { wrong: 401, limited: 429, error: 503 };
