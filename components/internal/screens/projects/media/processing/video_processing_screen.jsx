"use client";

import React from "react";
import { Clapperboard } from "lucide-react";

import { UnavailableScreen } from "@/components/internal/shared/not_available";

export function VideoProcessingScreen() {
  return (
    <UnavailableScreen
      title="Video Processing"
      description="Trimming, converting and streaming versions of your videos."
      icon={Clapperboard}
      heading="Video processing isn't available yet"
    >
      Geiger Assets stores and plays videos as you upload them. Export the versions you need from your video editor and upload them here.
    </UnavailableScreen>
  );
}

export default VideoProcessingScreen;
