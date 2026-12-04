import type { PinterestPin } from "./pinterest.types.js";

/** Media reference bound to a successful extraction; never accepted from clients. */
export interface MediaReference {
  pinId: string;
  type: "image" | "video";
  mediaUrl: string;
  fallbackUrl?: string;
  title?: string;
}

export interface SelectionRecord {
  id: string;
  boardName?: string;
  /** Sanitized folder name used inside the ZIP. */
  zipFolderName: string;
  pins: Map<string, MediaReference>;
  createdAt: number;
  expiresAt: number;
}

export interface DownloadAttemptResult {
  pinId: string;
  status: "downloaded" | "failed";
  fileName?: string;
  errorCode?: string;
}

export interface ZipManifest {
  generatedAt: string;
  totalRequested: number;
  downloaded: number;
  failed: number;
  failures: Array<{ pinId: string; errorCode: string }>;
}

export interface DownloadedFile {
  pinId: string;
  tempPath: string;
  fileName: string;
}
