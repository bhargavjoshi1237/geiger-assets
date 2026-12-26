"use client";

import React from "react";
import { File } from "lucide-react";

import { MediaFilesScreen } from "../media_files_screen";
import { isDesignAsset } from "../shared";

export function DesignRawScreen({ projectId }) {
  return (
    <MediaFilesScreen
      projectId={projectId}
      title="Design & Raw Files"
      description="Find and download editable sources, camera RAW files and fonts."
      matches={isDesignAsset}
      icon={File}
      noun="design files"
      unavailable="Exporting from a source file, linking Figma or Sketch files, and reading the fonts a design uses aren't available yet."
    />
  );
}

export default DesignRawScreen;
