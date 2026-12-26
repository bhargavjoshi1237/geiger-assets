"use client";

import React from "react";
import { Music } from "lucide-react";

import { MediaFilesScreen } from "../media_files_screen";
import { isAudioAsset } from "../shared";

export function AudioScreen({ projectId }) {
  return (
    <MediaFilesScreen
      projectId={projectId}
      title="Audio"
      description="Play, find and download the audio in this project."
      matches={isAudioAsset}
      icon={Music}
      noun="audio files"
      unavailable="Transcripts and cutting clips aren't available yet."
    />
  );
}

export default AudioScreen;
