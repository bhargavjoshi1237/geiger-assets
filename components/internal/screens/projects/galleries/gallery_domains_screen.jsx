"use client";

import React, { useEffect, useState } from "react";
import { Globe, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@geiger/ui/button";
import { NotAvailable, UnavailableScreen } from "@/components/internal/shared/not_available";
import { DataTable, LoadingArea, ScreenHeader } from "@/components/internal/shared/screen_kit";
import { MainScreenWrapper } from "@/components/internal/shared/screen_wrappers";
import { deleteGalleryDomain, listGalleryDomains } from "@/lib/supabase/galleries";
import { formatDate } from "./constants";

const TITLE = "Gallery Domains";
const DESCRIPTION = "Serve galleries from your own branded address.";

/** Galleries can't be served from another address yet. Domains saved earlier are listed so they can be removed. */
export function GalleryDomainsScreen({ projectId }) {
  const [domains, setDomains] = useState(null);

  useEffect(() => {
    let alive = true;
    listGalleryDomains(projectId).then((rows) => {
      if (alive) setDomains(rows ?? []);
    });
    return () => {
      alive = false;
    };
  }, [projectId]);

  const remove = async (domain) => {
    if (!(await deleteGalleryDomain(domain.id))) return toast.error("Couldn't remove the domain.");
    setDomains((rows) => rows.filter((d) => d.id !== domain.id));
    toast.success(`${domain.hostname} removed.`);
  };

  if (!domains) return <LoadingArea panel size={56} />;
  if (!domains.length) {
    return (
      <UnavailableScreen title={TITLE} description={DESCRIPTION} icon={Globe} heading="Your own domain isn't available yet">
        Galleries open at their Geiger address. Copy it from the gallery&apos;s Share button.
      </UnavailableScreen>
    );
  }

  const columns = [
    { key: "hostname", header: "Hostname", render: (d) => <span className="text-sm font-medium text-foreground">{d.hostname}</span> },
    { key: "added", header: "Added", className: "text-xs text-text-secondary", render: (d) => formatDate(d.createdAt) },
    {
      key: "actions",
      header: "",
      align: "right",
      render: (d) => (
        <Button variant="ghost" size="icon-sm" aria-label={`Remove ${d.hostname}`} onClick={() => remove(d)}>
          <Trash2 className="h-4 w-4" />
        </Button>
      ),
    },
  ];
  return (
    <MainScreenWrapper>
      <ScreenHeader title={TITLE} description={DESCRIPTION} />
      <NotAvailable>
        Your own domain isn&apos;t available yet, so galleries don&apos;t open at the addresses below. Share a gallery&apos;s Geiger address instead.
      </NotAvailable>
      <DataTable columns={columns} data={domains} getRowKey={(d) => d.id} />
    </MainScreenWrapper>
  );
}

export default GalleryDomainsScreen;
