import type {
  JobStatus,
  SatelliteImage,
  SatelliteKind,
  SatelliteTool,
} from "api-server-api";

export interface SatelliteRow {
  owner: string;
  name: string;
  kind: SatelliteKind;
  filesWritable: boolean;
  description: string | null;
  host: string | null;
  maxConcurrent: number;
  tools: SatelliteTool[];
  draining: boolean;
  lastSeenAt: Date | null;
  incarnation: string;
  createdAt: Date;
}

export interface JobRow {
  owner: string;
  satellite: string;
  sequence: number;
  agentId: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the Session whose call started the Job, where
   * its outcome goes back; null when no Session was known. */
  sessionId: string | null;
  tool: string;
  args: Record<string, unknown>;
  status: JobStatus;
  isError: boolean;
  exitCode: number | null;
  output: string | null;
  images: SatelliteImage[];
  truncated: boolean;
  reason: string | null;
  cancelRequested: boolean;
  cancelSentAt: Date | null;
  deliveredAt: Date | null;
  wokeAt: Date | null;
  awaitedUntil: Date | null;
  startedAt: Date | null;
  endedAt: Date | null;
  createdAt: Date;
}

export const TERMINAL_STATUSES: readonly JobStatus[] = [
  "done",
  "interrupted",
  "cancelled",
];

export function isTerminal(status: JobStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}
