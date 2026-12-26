"use client";

import React, { useState } from "react";
import { ChevronLeft, ChevronRight, Download, FolderOpen, Layers, Link2Off } from "lucide-react";

import { EmptyState } from "@/components/internal/shared/screen_kit";
import { Badge } from "@geiger/ui/badge";
import { Button } from "@geiger/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@geiger/ui/dialog";

import { BASE_PATH } from "@/lib/app_url";
import { formatBytes } from "@/lib/format";
import { formatDate, initials } from "./constants";

/** The small picture every visitor may see, or the file's initials. */
function Thumb({ asset, className }) {
  if (asset.thumbnailUrl) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={asset.thumbnailUrl} alt={asset.name} className={className} />;
  }
  return (
    <span
      className="flex h-14 w-14 items-center justify-center rounded-xl text-base font-semibold text-text-secondary"
      style={asset.color ? { backgroundColor: `${asset.color}20` } : undefined}
      aria-hidden="true"
    >
      {initials(asset.name)}
    </span>
  );
}

function AssetTile({ asset, downloadHref, onOpen }) {
  return (
    <li className="overflow-hidden rounded-xl border border-border bg-surface-subtle">
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Open ${asset.name}`}
        className="flex aspect-[4/3] w-full items-center justify-center bg-surface-card transition-opacity hover:opacity-90"
      >
        <Thumb asset={asset} className="h-full w-full object-cover" />
      </button>
      <div className="flex items-center gap-2 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">{asset.name}</p>
          <p className="truncate text-xs text-text-secondary">
            {[asset.format || asset.type, asset.sizeBytes ? formatBytes(asset.sizeBytes) : ""].filter(Boolean).join(" · ")}
          </p>
        </div>
        {downloadHref ? (
          <Button asChild variant="ghost" size="icon" className="h-8 w-8 shrink-0 text-text-secondary hover:bg-surface-active hover:text-foreground">
            <a href={downloadHref} aria-label={`Download ${asset.name}`}>
              <Download className="h-4 w-4" />
            </a>
          </Button>
        ) : null}
      </div>
    </li>
  );
}

/** The file itself where the link allows it, otherwise a picture of it. */
function Preview({ asset, fileUrl, allowDownload }) {
  const [failed, setFailed] = useState(false);
  const media = "max-h-[70vh] w-auto max-w-full rounded-lg object-contain";
  const mime = asset.mimeType || "";
  const playable = allowDownload && !asset.heldBack && !failed;

  if (playable && mime.startsWith("video/")) {
    return <video src={`${fileUrl}?view=1`} poster={asset.thumbnailUrl || undefined} controls className={media} onError={() => setFailed(true)} />;
  }
  if (playable && mime.startsWith("audio/")) {
    return <audio src={`${fileUrl}?view=1`} controls className="w-full max-w-md" onError={() => setFailed(true)} />;
  }
  if (playable && mime === "application/pdf") {
    return <iframe src={`${fileUrl}?view=1`} title={asset.name} className="h-[70vh] w-full rounded-lg border border-border bg-white" />;
  }
  if (mime.startsWith("image/") && !asset.heldBack && !failed) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={fileUrl} alt={asset.name} className={media} onError={() => setFailed(true)} />;
  }
  return <Thumb asset={asset} className={media} />;
}

/** A missing, revoked and expired link all look the same to a visitor. */
export function SharedLinkUnavailable() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl items-center justify-center px-4">
      <div className="w-full max-w-md rounded-xl border border-border bg-surface-subtle">
        <EmptyState
          icon={Link2Off}
          title="This link isn't available"
          description="It may have expired, been revoked, or never existed. Ask whoever shared it for a new link."
        />
      </div>
    </main>
  );
}

/** The recipient's view of a shared link: the files, a larger preview of each, and downloads when the link allows them. */
export function SharedLinkView({ token, title, isCollection, allowDownload, expiresAt, assets }) {
  const [openIndex, setOpenIndex] = useState(null);
  const open = openIndex == null ? null : assets[openIndex];

  const fileUrl = (asset) => `${BASE_PATH}/s/${encodeURIComponent(token)}/file/${asset.id}`;
  const downloadHref = (asset) => (allowDownload && !asset.heldBack ? `${fileUrl(asset)}?download=1` : null);
  const step = (by) => setOpenIndex((i) => (i + by + assets.length) % assets.length);
  const someHeldBack = allowDownload && assets.some((asset) => asset.heldBack);

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-10">
      <header className="border-b border-border pb-6">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="neutral">
            {isCollection ? <Layers className="h-3 w-3" /> : <FolderOpen className="h-3 w-3" />}
            {isCollection ? "Collection" : "File"}
          </Badge>
          <Badge variant={allowDownload ? "info" : "neutral"}>
            <Download className="h-3 w-3" /> {allowDownload ? "Downloads allowed" : "View only"}
          </Badge>
        </div>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight text-foreground md:text-3xl">{title}</h1>
        <p className="mt-1 text-sm text-text-secondary">
          Shared with you via Geiger Assets
          {expiresAt ? ` · access ends ${formatDate(expiresAt)}` : ""}
        </p>
        {someHeldBack ? (
          <p className="mt-2 text-sm text-text-secondary">Files that are sold or members-only elsewhere can be viewed here but not downloaded.</p>
        ) : null}
      </header>

      {assets.length ? (
        <ul className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {assets.map((asset, index) => (
            <AssetTile key={asset.id} asset={asset} downloadHref={downloadHref(asset)} onOpen={() => setOpenIndex(index)} />
          ))}
        </ul>
      ) : (
        <div className="mt-6 rounded-xl border border-border bg-surface-subtle">
          <EmptyState icon={FolderOpen} title="Nothing to show" description="The files behind this link aren't available any more." />
        </div>
      )}

      <Dialog open={Boolean(open)} onOpenChange={(next) => (next ? null : setOpenIndex(null))}>
        {open ? (
          <DialogContent className="max-w-4xl bg-background">
            <DialogTitle className="truncate pr-8">{open.name}</DialogTitle>
            <div className="flex min-h-[200px] items-center justify-center">
              <Preview key={open.id} asset={open} fileUrl={fileUrl(open)} allowDownload={allowDownload} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-1">
                {assets.length > 1 ? (
                  <>
                    <Button variant="ghost" size="icon" aria-label="Previous file" onClick={() => step(-1)}>
                      <ChevronLeft className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" aria-label="Next file" onClick={() => step(1)}>
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                    <span className="text-xs tabular-nums text-text-tertiary">
                      {openIndex + 1} of {assets.length}
                    </span>
                  </>
                ) : null}
              </div>
              {downloadHref(open) ? (
                <Button asChild className="bg-primary text-primary-foreground hover:bg-primary/90">
                  <a href={downloadHref(open)}>
                    <Download className="h-4 w-4" /> Download
                  </a>
                </Button>
              ) : null}
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </main>
  );
}
