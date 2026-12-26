"use client";

import { appUrl } from "./app_url";

export function appOrigin() {
  return appUrl(typeof window === "undefined" ? "" : window.location.origin);
}

export function galleryShareUrl(slug) {
  return slug ? `${appOrigin()}/g/${slug}` : "";
}

export function portalShareUrl(slug) {
  return slug ? `${appOrigin()}/u/${slug}` : "";
}

export function collectionShareUrl(id) {
  return id ? `${appOrigin()}/c/${id}` : "";
}
