"use client";

import React from "react";
import { Film } from "lucide-react";

import { MediaFilesScreen } from "../media_files_screen";
import { isVideoAsset } from "../shared";

export function VideoTranscriptsScreen({ projectId }) {
  return (
    <MediaFilesScreen
      projectId={projectId}
      title="Videos"
      description="Watch, find and download the videos in this project."
      matches={isVideoAsset}
      icon={Film}
      noun="videos"
      unavailable="Transcripts, captions and comments on a single frame aren't available yet."
    />
  );
}

export default VideoTranscriptsScreen;
