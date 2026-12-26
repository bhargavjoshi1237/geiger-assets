// Where this app lives on the web. Shared by the browser and the server, so it
// must stay free of "use client" and of server-only imports.

export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || "";

/** This app's public address for `fallbackOrigin`, always with the base path and never with it twice. */
export function appUrl(fallbackOrigin = "") {
  const origin = (process.env.NEXT_PUBLIC_APP_URL || fallbackOrigin).replace(/\/+$/, "");
  if (!origin) return "";
  return BASE_PATH && !origin.endsWith(BASE_PATH) ? `${origin}${BASE_PATH}` : origin;
}

/** Server side: the address to build links on while answering `request`. */
export function requestAppUrl(request) {
  return appUrl(new URL(request.url).origin);
}
