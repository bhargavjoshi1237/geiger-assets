"use client";

import React from "react";
import { FileOutput } from "lucide-react";

import { Button } from "@geiger/ui/button";
import { useWorkspaceUrl } from "@/lib/hooks/use-workspace-url";
import { UnavailableScreen } from "@/components/internal/shared/not_available";

export function RenditionsScreen() {
  const { setTab } = useWorkspaceUrl();
  return (
    <UnavailableScreen
      title="Renditions & Formats"
      description="Sets of ready-made sizes and formats for each file."
      icon={FileOutput}
      heading="Saved rendition sets aren't available yet"
      action={
        <Button className="bg-primary text-primary-foreground hover:bg-primary/90" onClick={() => setTab("Asset Library")}>
          Open the Asset Library
        </Button>
      }
    >
      You can already get an image in another format: open its menu in the Asset Library and choose Download as WebP, JPG or PNG.
    </UnavailableScreen>
  );
}

export default RenditionsScreen;
