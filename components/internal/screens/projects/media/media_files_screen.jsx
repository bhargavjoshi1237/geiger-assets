"use client";

import React, { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Download, FolderOpen } from "lucide-react";

import { Badge } from "@geiger/ui/badge";
import { Button } from "@geiger/ui/button";
import { AssetPreview } from "@/components/internal/shared/asset_preview";
import { AssetThumbnail } from "@/components/internal/shared/asset_thumbnail";
import { FilterDropdown } from "@/components/internal/shared/filter_dropdown";
import { NotAvailable } from "@/components/internal/shared/not_available";
import { ListPagination, usePagination } from "@/components/internal/shared/pagination";
import {
  DataTable,
  EmptyState,
  LoadingArea,
  ScreenHeader,
  SearchInput,
  SectionCard,
  StatsBar,
  StatusPill,
  Toolbar,
} from "@/components/internal/shared/screen_kit";
import { MainScreenWrapper } from "@/components/internal/shared/screen_wrappers";
import { STATUS_FILTER_OPTIONS, STATUS_META, formatBytes, formatDate } from "@/components/internal/screens/projects/library/constants";
import { useWorkspaceUrl } from "@/lib/hooks/use-workspace-url";
import { assetFileUrl } from "@/lib/storage/client";
import { listAssets } from "@/lib/supabase/assets";
import { assetExtension } from "./shared";

const LIBRARY = "Asset Library";

const formatOf = (asset) => (assetExtension(asset) || asset.type).toUpperCase();

function MediaDetail({ asset, unavailable, onBack, onOpenInLibrary }) {
  const facts = [
    ["Format", formatOf(asset)],
    ["Dimensions", asset.dimensions],
    ["Size", formatBytes(asset.sizeBytes)],
    ["Folder", asset.folder || "root"],
    ["Updated", formatDate(asset.updatedAt)],
  ].filter(([, value]) => value);
  return (
    <MainScreenWrapper>
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <Button variant="ghost" size="icon-sm" onClick={onBack} aria-label="Back" className="h-8 w-8 shrink-0 text-text-secondary hover:bg-surface-active hover:text-foreground">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0">
            <h1 className="truncate text-xl font-semibold tracking-tight text-foreground">{asset.name}</h1>
            <StatusPill status={asset.status} map={STATUS_META} className="mt-1 text-[10px]" />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="outline" className="border-border bg-transparent text-muted-foreground hover:bg-surface-active hover:text-foreground" onClick={onOpenInLibrary}>
            <FolderOpen className="h-4 w-4" /> Open in library
          </Button>
          {asset.storageKey ? (
            <Button asChild className="bg-primary text-primary-foreground hover:bg-primary/90">
              <a href={assetFileUrl(asset.id, { download: true })}>
                <Download className="h-4 w-4" /> Download
              </a>
            </Button>
          ) : null}
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(280px,0.8fr)]">
        <AssetPreview asset={asset} />
        <div className="space-y-4">
          <SectionCard title="File details">
            <div className="space-y-2.5 text-sm">
              {facts.map(([label, value]) => (
                <div key={label} className="flex items-center justify-between gap-3">
                  <span className="text-text-secondary">{label}</span>
                  <span className="truncate font-medium text-foreground">{value}</span>
                </div>
              ))}
            </div>
          </SectionCard>
          <NotAvailable>{unavailable}</NotAvailable>
        </div>
      </div>
    </MainScreenWrapper>
  );
}

/**
 * One kind of media in the project: a list, and a page per file with its real
 * preview and stored details. `matches` picks the assets (keep it at module
 * level), `noun` names them and `unavailable` says what isn't built yet.
 */
export function MediaFilesScreen({ projectId, title, description, matches, icon, noun, unavailable }) {
  const { openAssetInTab } = useWorkspaceUrl();
  const [assets, setAssets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [format, setFormat] = useState("all");
  const [status, setStatus] = useState("all");
  const [openId, setOpenId] = useState(null);

  useEffect(() => {
    let alive = true;
    listAssets(projectId).then((rows) => {
      if (!alive) return;
      setAssets((rows ?? []).filter(matches));
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [projectId, matches]);

  const formats = useMemo(() => [...new Set(assets.map(formatOf))].sort(), [assets]);
  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return assets.filter(
      (a) =>
        (format === "all" || formatOf(a) === format) &&
        (status === "all" || a.status === status) &&
        (!needle || `${a.name} ${a.format} ${(a.tags || []).join(" ")}`.toLowerCase().includes(needle)),
    );
  }, [assets, search, format, status]);
  const pager = usePagination(filtered, { resetKey: `${search}|${format}|${status}` });

  const open = openId ? assets.find((a) => a.id === openId) : null;
  if (open) {
    return (
      <MediaDetail
        asset={open}
        unavailable={unavailable}
        onBack={() => setOpenId(null)}
        onOpenInLibrary={() => openAssetInTab(open.id, LIBRARY)}
      />
    );
  }

  const stats = [
    { label: title, value: String(assets.length), footer: "in this project" },
    { label: "Approved", value: String(assets.filter((a) => a.status === "approved").length), footer: "signed off" },
    { label: "Storage", value: formatBytes(assets.reduce((sum, a) => sum + (a.sizeBytes || 0), 0)), footer: "current files" },
  ];

  const columns = [
    {
      key: "name",
      header: "Name",
      render: (a) => (
        <div className="flex items-center gap-3">
          <AssetThumbnail asset={a} className="h-9 w-14 shrink-0" />
          <div className="min-w-0">
            <p className="max-w-[260px] truncate text-sm font-medium text-foreground">{a.name}</p>
            <p className="text-xs text-text-secondary">{[a.dimensions, formatBytes(a.sizeBytes)].filter(Boolean).join(" · ")}</p>
          </div>
        </div>
      ),
    },
    {
      key: "format",
      header: "Format",
      render: (a) => <Badge className="border border-border bg-surface-card px-1.5 py-0 text-[10px] text-text-secondary">{formatOf(a)}</Badge>,
    },
    { key: "status", header: "Status", render: (a) => <StatusPill status={a.status} map={STATUS_META} /> },
    {
      key: "modified",
      header: "Modified",
      className: "text-xs text-text-secondary hidden lg:table-cell",
      headClassName: "hidden lg:table-cell",
      render: (a) => formatDate(a.updatedAt),
    },
  ];

  return (
    <MainScreenWrapper>
      <ScreenHeader title={title} description={description} />
      <StatsBar stats={stats} />
      <NotAvailable>{unavailable}</NotAvailable>
      <Toolbar>
        <div className="flex flex-wrap items-center gap-2">
          <FilterDropdown
            value={format}
            onValueChange={setFormat}
            options={[{ value: "all", label: "All formats" }, ...formats.map((f) => ({ value: f, label: f }))]}
            height="h-9"
          />
          <FilterDropdown value={status} onValueChange={setStatus} options={STATUS_FILTER_OPTIONS} height="h-9" />
        </div>
        <SearchInput value={search} onChange={setSearch} placeholder={`Search ${noun} by name or tag…`} />
      </Toolbar>
      {loading ? (
        <LoadingArea panel size={56} />
      ) : (
        <div className="space-y-5">
          <DataTable
            columns={columns}
            data={pager.pageItems}
            getRowKey={(a) => a.id}
            onRowClick={(a) => setOpenId(a.id)}
            empty={
              <div className="rounded-xl border border-border bg-surface-subtle">
                <EmptyState
                  icon={icon}
                  title={assets.length ? `No ${noun} match` : `No ${noun} yet`}
                  description={assets.length ? "Try clearing search or filters." : "Upload some in the Asset Library."}
                />
              </div>
            }
          />
          <ListPagination {...pager} itemLabel={noun} />
        </div>
      )}
    </MainScreenWrapper>
  );
}
