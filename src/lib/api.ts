export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let inMemoryAdminToken = '';

export function setAdminToken(token: string): void {
  inMemoryAdminToken = token.trim();
}

export function getAdminToken(): string {
  return inMemoryAdminToken;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryAdminToken) {
    headers.set('Authorization', `Bearer ${inMemoryAdminToken}`);
  }

  const response = await fetch(path, {
    ...options,
    headers,
  });

  if (!response.ok) {
    let message = `Request failed (HTTP ${response.status})`;
    let code: string | undefined;
    try {
      const payload = (await response.json()) as {message?: string; error?: string; code?: string};
      message = payload.message || payload.error || message;
      code = payload.code;
    } catch {
      // Keep fallback message.
    }
    throw new ApiError(message, response.status, code);
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('text/csv')) {
    return (await response.text()) as unknown as T;
  }
  return (await response.json()) as T;
}

export async function downloadCsv(path: string, filename: string): Promise<void> {
  const csv = await apiRequest<string>(path);
  const blob = new Blob([csv], {type: 'text/csv;charset=utf-8;'});
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export async function downloadJson(path: string, filename: string): Promise<void> {
  const data = await apiRequest<unknown>(path);
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
