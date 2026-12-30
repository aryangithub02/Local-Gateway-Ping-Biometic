export type NavSection =
  | 'overview'
  | 'devices'
  | 'live'
  | 'events'
  | 'logs'
  | 'commands'
  | 'sync'
  | 'settings';

export interface OverviewResponse {
  timestamp: string;
  system: {
    gatewayStatus: 'healthy' | 'degraded';
    environment: string;
    authEnabled: boolean;
    database: {
      status: 'connected' | 'unavailable';
      driver: string;
      walMode: boolean;
    };
    eventWorker: {
      enabled: boolean;
      running: boolean;
      activeCount: number;
    };
    deliveryWorker: {
      enabled: boolean;
      running: boolean;
      activeCount: number;
    };
    ping: {
      enabled: boolean;
      mode: string;
      configured: boolean;
      tokenConfigured: boolean;
      productionReady: boolean;
    };
  };
  devices: {
    total: number;
    enabled: number;
    disabled: number;
    seenPreviously: number;
    unknown: number;
  };
  events: {
    total: number;
    receivedToday: number;
    processed: number;
    pendingProcessing: number;
    processingFailed: number;
    pendingDelivery: number;
    delivered: number;
    deliveryFailed: number;
  };
  recentActivity: {
    communications: CommunicationLogItem[];
    events: Array<{
      id: string;
      deviceSerial: string | null;
      tableName: string | null;
      status: string;
      deliveryStatus: string | null;
      lastError: string | null;
      deliveryLastError: string | null;
      receivedAt: string;
      processedAt: string | null;
      deliveredAt: string | null;
    }>;
  };
}

export interface DeviceItem {
  deviceId: string;
  displayName: string | null;
  serialNumber: string | null;
  manufacturer: string | null;
  model: string | null;
  firmwareVersion: string | null;
  protocol: 'adms' | 'tcp' | 'unknown';
  networkConfig: {
    host: string | null;
    port: number | null;
    dhcpReservation: boolean | null;
    connectionTimeoutMs: number | null;
  };
  registrationStatus: 'ENABLED' | 'DISABLED';
  hasAuthConfigRef: boolean;
  connectivityStatus: 'DISABLED' | 'SEEN_PREVIOUSLY' | 'UNKNOWN';
  reachability: 'UNKNOWN';
  adapterVerificationStatus: string;
  lastCommunicationAt: string | null;
  lastSuccessfulUploadAt: string | null;
  lastCommunicationError: string | null;
  lastReceivedEventId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CommunicationLogItem {
  id: string;
  timestamp: string;
  deviceSerial: string | null;
  protocol: string;
  method: string;
  endpoint: string;
  url: string;
  clientIp: string | null;
  contentType: string | null;
  payloadBytes: number;
  authOutcome: string | null;
  persistenceOutcome: string | null;
  eventId: string | null;
  statusCode: number | null;
  durationMs: number | null;
  errorCategory: string | null;
  headers: Record<string, unknown>;
  query: Record<string, unknown>;
  payloadPreview: unknown;
  response: unknown;
}

export interface AttendanceEventListItem {
  id: string;
  deviceSerial: string | null;
  deviceId: string | null;
  endpoint: string;
  tableName: string | null;
  employeeUserId: string | null;
  attendanceTimestamp: string | null;
  verificationMethod: string | null;
  attendanceStatus: string | null;
  normalizedRecordCount: number;
  status: string;
  deliveryStatus: string | null;
  retryCount: number;
  maxRetries: number;
  deliveryAttempts: number;
  deliveryMaxAttempts: number;
  parserName: string | null;
  lastError: string | null;
  lastErrorCategory: string | null;
  deliveryLastError: string | null;
  deliveryLastErrorCategory: string | null;
  pingResponseReference: string | null;
  receivedAt: string;
  processedAt: string | null;
  deliveredAt: string | null;
}

export interface AttendanceEventDetail {
  id: string;
  deviceSerial: string | null;
  deviceId: string | null;
  endpoint: string;
  method: string;
  tableName: string | null;
  stamp: string | null;
  queryParams: Record<string, unknown>;
  contentType: string | null;
  rawPayload: unknown;
  payloadEncoding: string;
  payloadBytes: number;
  payloadHash: string | null;
  status: string;
  retryCount: number;
  maxRetries: number;
  lastError: string | null;
  lastErrorCategory: string | null;
  parserName: string | null;
  normalizedEvents: Array<Record<string, unknown>> | null;
  processingDurationMs: number | null;
  deliveryStatus: string | null;
  deliveryAttempts: number;
  deliveryMaxAttempts: number;
  deliveryNextRetryAt: string | null;
  deliveryLastError: string | null;
  deliveryLastErrorCategory: string | null;
  deliveredAt: string | null;
  pingResponseReference: string | null;
  receivedAt: string;
  updatedAt: string;
  processedAt: string | null;
}

export interface CommandCapability {
  commandType: string;
  label: string;
  description: string;
  category: string;
  disruptive: boolean;
  parameters: Array<{name: string; label: string; type: string; required: boolean}>;
  supportStatus: 'VERIFIED' | 'NOT_VERIFIED';
  executable: boolean;
  reason: string;
}

export interface DeviceCommandCapabilities {
  deviceId: string;
  serialNumber: string | null;
  model: string | null;
  protocol: string;
  registrationStatus: 'ENABLED' | 'DISABLED';
  verificationStatus: string;
  capabilities: string[];
  commands: CommandCapability[];
}

export interface DeviceCommandRecord {
  id: string;
  deviceId: string;
  deviceSerial: string | null;
  protocol: string;
  commandType: string;
  parameters: Record<string, unknown>;
  status: 'QUEUED' | 'SENT' | 'ACKNOWLEDGED' | 'COMPLETED' | 'FAILED' | 'UNSUPPORTED';
  verificationNote: string | null;
  requestedBy: string | null;
  responsePayload: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface GatewaySettings {
  identity: {
    gatewayName: string;
    siteLabel: string;
    environment: string;
    authEnabled: boolean;
    diagnosticsTokenConfigured: boolean;
  };
  database: {
    status: string;
    driver: string;
    journalMode: string | null;
    foreignKeys: boolean;
    busyTimeoutMs: number;
    isInMemory: boolean;
  };
  network: {
    host: string;
    port: number;
    bodyLimit: string;
  };
  ping: {
    enabled: boolean;
    mode: string;
    baseUrlConfigured: boolean;
    baseUrlHost: string | null;
    ingestPath: string;
    tokenConfigured: boolean;
    timeoutMs: number;
    httpsRequiredInProduction: boolean;
  };
  workers: {
    eventWorkerEnabled: boolean;
    eventPollIntervalMs: number;
    eventBatchSize: number;
    eventConcurrency: number;
    deliveryWorkerEnabled: boolean;
    deliveryPollIntervalMs: number;
    deliveryMaxRetries: number;
  };
  logging: {
    printRequests: boolean;
    retentionDays: number;
    refreshIntervalSeconds: number;
  };
  backup: {
    backupScheduleNote: string;
    backupsCount: number;
  };
}

export interface BackupsResponse {
  integrity: {ok: boolean; message: string};
  backups: Array<{fileName: string; sizeBytes: number; createdAt: string}>;
}
