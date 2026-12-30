export function formatTimestamp(value: string | null | undefined): string {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString(undefined, {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || bytes === 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export type SemanticTone = 'green' | 'amber' | 'red' | 'gray';

export function getToneClass(tone: SemanticTone): string {
  switch (tone) {
    case 'green':
      return 'text-emerald-400';
    case 'amber':
      return 'text-amber-400';
    case 'red':
      return 'text-rose-400';
    default:
      return 'text-zinc-400';
  }
}

export function getStatusTone(status: string | null | undefined): SemanticTone {
  if (!status) {
    return 'gray';
  }
  const norm = status.toUpperCase();
  if (
    ['HEALTHY', 'CONNECTED', 'RUNNING', 'DELIVERED', 'PROCESSED', 'ENABLED', 'AUTHENTICATED', 'PERSISTED', 'COMPLETED', 'OK', 'VERIFIED'].includes(
      norm,
    )
  ) {
    return 'green';
  }
  if (
    ['PENDING', 'PENDING_PROCESSING', 'PROCESSING', 'PENDING_DELIVERY', 'DELIVERING', 'QUEUED', 'SENT', 'ACKNOWLEDGED', 'SEEN_PREVIOUSLY', 'WARNING', 'MOCK', 'DUPLICATE', 'BYPASSED_DEV'].includes(
      norm,
    )
  ) {
    return 'amber';
  }
  if (
    ['FAILED', 'PROCESSING_FAILED', 'DELIVERY_FAILED', 'ERROR', 'DEGRADED', 'UNAVAILABLE', 'REJECTED', 'OFFLINE'].includes(
      norm,
    )
  ) {
    return 'red';
  }
  return 'gray';
}

export function humanizeStatus(status: string | null | undefined): string {
  if (!status) {
    return 'Not queued';
  }
  return status
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function formatJson(value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return '—';
  }
  if (typeof value === 'string') {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
