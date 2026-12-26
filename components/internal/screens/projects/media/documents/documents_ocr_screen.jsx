"use client";

import React from "react";
import { FileText } from "lucide-react";

import { MediaFilesScreen } from "../media_files_screen";
import { isDocumentAsset } from "../shared";

export function DocumentsOcrScreen({ projectId }) {
  return (
    <MediaFilesScreen
      projectId={projectId}
      title="Documents"
      description="Read, find and download the documents in this project."
      matches={isDocumentAsset}
      icon={FileText}
      noun="documents"
      unavailable="Reading the text inside documents (OCR), searching it, and extracting pages aren't available yet. Search covers names and tags."
    />
  );
}

export default DocumentsOcrScreen;
