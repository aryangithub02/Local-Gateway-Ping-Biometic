export type WorkbenchTab = 'inspector' | 'simulator' | 'files' | 'commands';

export interface AdmsLogEntry {
  id: string;
  timestamp: string;
  method: string;
  url: string;
  path: string;
  endpoint: string;
  clientIp: string;
  deviceSerial: string | null;
  contentType: string;
  headers: Record<string, string | string[]>;
  redactedHeaderKeys: string[];
  query: Record<string, unknown>;
  rawBody: unknown;
  rawBodyByteLength: number;
  parsedBody: unknown;
  body: unknown;
  authFieldLocations: {inHeaders: string[]; inQuery: string[]; inBody: string[]};
  statusCode: number | null;
  responseStatus: number | null;
  responseBody: unknown;
  durationMs: number | null;
}

export interface ServerInfo {
  standaloneHost: string;
  standalonePort: number;
  previewPort: number;
  nodeVersion: string;
  bodyLimit: string;
}

export interface ProjectFileItem {
  path: string;
  content: string;
  sizeBytes: number;
}

export interface SimulatorPreset {
  id: string;
  label: string;
  description: string;
  method: 'GET' | 'POST';
  path: string;
  query: string;
  contentType: 'none' | 'text/plain' | 'application/json' | 'application/x-www-form-urlencoded';
  body: string;
  includeSensitiveHeaders: boolean;
}

export interface SimulatorResult {
  requestUrl: string;
  method: string;
  status: number;
  statusText: string;
  durationMs: number;
  responseBody: string;
  timestamp: string;
}
