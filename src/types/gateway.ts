export type NavSection =
  | 'overview'
  | 'devices'
  | 'virtual'
  | 'live'
  | 'events'
  | 'logs'
  | 'commands'
  | 'sync'
  | 'data'
  | 'service'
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
      eventOrigin?: 'physical' | 'simulated';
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
  deviceOrigin?: 'physical' | 'virtual';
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
  eventOrigin?: 'physical' | 'simulated';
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

export interface VirtualTestEmployee {
  id: string;
  name: string;
  department: string;
}

export interface VirtualDeviceItem {
  id: string;
  displayName: string;
  manufacturer: string;
  model: string;
  serialNumber: string;
  isSimulatedSerial: boolean;
  connectivity: string;
  firmwareVersion: string;
  protocolMode: 'synthetic-adms';
  protocolLabel: string;
  hardwareProtocolStatus: string;
  gatewayHost: string;
  gatewayPort: number;
  deviceIp: string;
  wifiNetworkName: string;
  wifiState: 'CONNECTED' | 'DISCONNECTED';
  networkFault: 'NONE' | 'WIFI_DISCONNECTED' | 'GATEWAY_UNREACHABLE' | 'TIMEOUT';
  authConfigRef: string;
  lifecycleState: 'STOPPED' | 'RUNNING';
  connectionState: 'DISCONNECTED' | 'CONNECTED' | 'ERROR';
  gatewayRegistrationDisabled: boolean;
  hasProvisionedKey: boolean;
  lastStamp: number;
  lastCommunicationAt: string | null;
  lastSuccessfulCommunicationAt: string | null;
  lastError: string | null;
  failureCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface VirtualCommLogItem {
  id: string;
  virtualDeviceId: string;
  deviceSerial: string;
  timestamp: string;
  source: string;
  destination: string;
  operation: string;
  method: string;
  endpoint: string;
  requestHeaders: Record<string, unknown>;
  requestPayload: string | null;
  responseStatus: number | null;
  responseBody: unknown;
  durationMs: number | null;
  success: boolean;
  errorMessage: string | null;
  scenario: string;
  gatewayEventId: string | null;
}

export interface VirtualAttendanceItem {
  id: string;
  virtualDeviceId: string;
  deviceSerial: string;
  employeeId: string;
  employeeName: string;
  direction: 'IN' | 'OUT';
  verificationMethod: string;
  eventTimestamp: string;
  stamp: string | null;
  source: string;
  payloadSent: string | null;
  gatewayEventId: string | null;
  httpStatus: number | null;
  duplicate: boolean;
  outcome: 'ACCEPTED' | 'DUPLICATE' | 'REJECTED' | 'NETWORK_ERROR';
  errorMessage: string | null;
  createdAt: string;
}

export interface VirtualCommandItem {
  id: string;
  virtualDeviceId: string;
  deviceSerial: string;
  commandType: string;
  status: 'QUEUED' | 'SENT' | 'ACKNOWLEDGED' | 'COMPLETED' | 'FAILED';
  payload: unknown;
  response: unknown;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VirtualPipelineEventItem {
  id: string;
  deviceSerial: string;
  status: string;
  deliveryStatus: string | null;
  eventOrigin: 'physical' | 'simulated';
  retryCount: number;
  deliveryAttempts: number;
  lastError: string | null;
  deliveryLastError: string | null;
  pingResponseReference: string | null;
  receivedAt: string;
  processedAt: string | null;
  deliveredAt: string | null;
}

export interface MockPingState {
  enabled: boolean;
  mode: string;
  available: boolean;
  baseUrl: string | null;
  requestCount: number;
}

export interface MockPingDeliveryItem {
  id: string;
  idempotencyKey: string | null;
  gatewayEventId: string | null;
  deviceSerial: string | null;
  source: string;
  payload: Record<string, unknown>;
  httpStatus: number;
  response: Record<string, unknown>;
  duplicate: boolean;
  receivedAt: string;
}

export interface VirtualDeviceDetailResponse {
  device: VirtualDeviceItem;
  communications: VirtualCommLogItem[];
  attendance: VirtualAttendanceItem[];
  commands: VirtualCommandItem[];
  pipeline: VirtualPipelineEventItem[];
  mockPing: MockPingState;
}

export interface DataExplorerFieldRule {
  type: 'text' | 'nullable_text' | 'enum' | 'integer' | 'loopback_host';
  label: string;
  maxLength?: number;
  values?: string[];
  min?: number;
  max?: number;
}

export interface DataExplorerTableMeta {
  name: string;
  label: string;
  description: string;
  primaryKey: string;
  columns: string[];
  editableColumns: Record<string, DataExplorerFieldRule>;
  rowCount: number;
}

export interface DataExplorerRowsResponse {
  table: Omit<DataExplorerTableMeta, 'rowCount'>;
  rows: Array<Record<string, unknown>>;
  total: number;
  limit: number;
  offset: number;
}

export interface ServiceStatusResponse {
  service: {
    supported: boolean;
    platform: string;
    serviceName: string;
    displayName: string;
    state: 'RUNNING' | 'STOPPED' | 'ERROR' | 'START_PENDING' | 'STOP_PENDING' | 'PAUSED' | 'UNKNOWN';
    mode: string;
    startupType: string;
    controlAvailable: boolean;
    reason: string | null;
  };
  health: {
    checkedAt: string;
    status: 'healthy' | 'degraded';
    uptimeSeconds: number;
    startedAt?: string;
    httpServer: {
      listening: boolean;
      host: string | null;
      port: number | null;
      localIps: Array<{interface: string; address: string}>;
    };
    database: {
      ok: boolean;
      status: string;
      driver: string;
      walMode: boolean;
      error: string | null;
    };
    workers: {
      eventWorker: {enabled: boolean; running: boolean; activeCount: number; restartsInWindow?: number};
      deliveryWorker: {enabled: boolean; running: boolean; activeCount: number; restartsInWindow?: number};
    };
    devices: {
      total: number;
      enabled: number;
      seenPreviously: number;
      unknown: number;
      lastCommunicationAt: string | null;
    };
    queue: {
      pendingProcessing: number | null;
      processingFailed: number | null;
      pendingDelivery: number | null;
      deliveryFailed: number | null;
      delivered: number | null;
      lastSuccessfulSyncAt: string | null;
    };
    resources: {
      memoryRssBytes: number;
      memoryHeapUsedBytes: number;
      cpuPercent: number | null;
      disk: {
        supported: boolean;
        status: 'ok' | 'warning' | 'critical' | 'unknown';
        totalBytes: number | null;
        freeBytes: number | null;
        availableBytes: number | null;
        usedPercent: number | null;
        minFreeBytes: number | null;
      };
    };
    warnings: string[];
    recovered: string[];
  };
  ping: {
    enabled: boolean;
    mode: string;
    configured: boolean;
    httpsRequired: boolean;
  };
  logging: {
    persistentFileLogging: boolean;
    retentionDays: number;
    maxFiles: number;
    logFiles: Array<{fileName: string; sizeBytes: number; updatedAt: string}>;
  };
}

export interface ServiceLogEntry {
  timestamp: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  component: string;
  message: string;
  meta?: Record<string, unknown>;
}

export interface ServiceLogsResponse {
  persistent: boolean;
  items: ServiceLogEntry[];
  files: Array<{fileName: string; sizeBytes: number; updatedAt: string}>;
}

export interface ServiceDiagnosticsResponse {
  checkedAt: string;
  overall: 'PASS' | 'WARN' | 'FAIL';
  checks: Array<{
    name: string;
    status: 'PASS' | 'WARN' | 'FAIL';
    detail: string;
  }>;
}

