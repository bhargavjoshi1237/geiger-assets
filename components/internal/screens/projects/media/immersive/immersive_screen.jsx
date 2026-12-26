"use client";

import React from "react";
import { Boxes } from "lucide-react";

import { MediaFilesScreen } from "../media_files_screen";
import { is3DAsset } from "../shared";

export function ImmersiveScreen({ projectId }) {
  return (
    <MediaFilesScreen
      projectId={projectId}
      title="3D & Immersive"
      description="Find and download the 3D models in this project."
      matches={is3DAsset}
      icon={Boxes}
      noun="3D models"
      unavailable="Turning a model in the browser, model checks and AR links aren't available yet. Download a model to open it in your 3D software."
    />
  );
}

export default ImmersiveScreen;
