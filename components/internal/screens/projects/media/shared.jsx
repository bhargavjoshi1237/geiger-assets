"use client";

export function parseDimensions(dimensions) {
  if (!dimensions || typeof dimensions !== "string") return null;
  const match = dimensions.match(/(\d+)\s*[x×]\s*(\d+)/i);
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]) };
}

export function getOrientation(asset) {
  const parsed = parseDimensions(asset?.dimensions);
  if (!parsed) return "unknown";
  if (parsed.width > parsed.height) return "landscape";
  if (parsed.height > parsed.width) return "portrait";
  return "square";
}

export function orientationLabel(value) {
  if (value === "landscape") return "Landscape";
  if (value === "portrait") return "Portrait";
  if (value === "square") return "Square";
  return "Unknown";
}

export function assetExtension(asset) {
  const fromFormat = String(asset?.format || "").toLowerCase().replace(/^\./, "");
  if (fromFormat) return fromFormat;
  const name = String(asset?.name || "");
  const parts = name.split(".");
  if (parts.length > 1) return parts.pop().toLowerCase();
  return "";
}

export function isImageAsset(a) {
  return a?.type === "image";
}

export function isVideoAsset(a) {
  return a?.type === "video";
}

export function isAudioAsset(a) {
  return a?.type === "audio";
}

export function isDocumentAsset(a) {
  return a?.type === "document" || a?.type === "pdf";
}

export function is3DAsset(a) {
  return a?.type === "3d";
}

const DESIGN_EXTENSIONS = new Set([
  "psd", "psb", "ai", "eps", "indd", "fig", "sketch", "xd", "afdesign", "afphoto",
  "dng", "cr2", "cr3", "nef", "arw", "orf", "rw2", "raw", "svg", "otf", "ttf", "woff", "woff2",
]);

export function isDesignAsset(a) {
  if (!a) return false;
  if (a.type === "raw") return true;
  const ext = assetExtension(a);
  if (DESIGN_EXTENSIONS.has(ext)) return true;
  const fmt = String(a.format || "").toLowerCase();
  if (["psd", "ai", "figma", "sketch", "raw", "font"].includes(fmt)) return true;
  return false;
}

export { formatBytes, formatDate, formatDateTime } from "@/lib/format";
