import { getServerUrl, getSessionToken } from './auth';
import { MobileSummary, RegoStatusDto, PayStatusDto, LogEntryDto } from './types';

export class ApiError extends Error {
  status: number;
  data: any;

  constructor(message: string, status: number, data?: any) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const baseUrl = await getServerUrl();
  const token = await getSessionToken();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-client': 'iphone',
    ...(options.headers as Record<string, string>),
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const url = `${baseUrl}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
  
  const response = await fetch(url, {
    ...options,
    headers,
  });

  if (!response.ok) {
    let errorData: any;
    try {
      errorData = await response.json();
    } catch {
      errorData = await response.text();
    }
    throw new ApiError(
      typeof errorData === 'object' && errorData?.message ? errorData.message : `HTTP ${response.status}`,
      response.status,
      errorData
    );
  }

  return (await response.json()) as T;
}

export const mobileApi = {
  /**
   * Home tab summary: returns high-level system state in one round trip
   */
  async getMobileSummary(): Promise<MobileSummary> {
    return request<MobileSummary>('/api/mobile/summary');
  },

  /**
   * Rego tab live status & metrics
   */
  async getRegoStatus(): Promise<RegoStatusDto> {
    return request<RegoStatusDto>('/api/mobile/rego/status');
  },

  /**
   * Start Rego batch worker
   */
  async startRego(): Promise<{ success: boolean; message?: string }> {
    return request<{ success: boolean; message?: string }>('/api/mobile/rego/start', {
      method: 'POST',
    });
  },

  /**
   * Stop Rego batch worker
   */
  async stopRego(): Promise<{ success: boolean; message?: string }> {
    return request<{ success: boolean; message?: string }>('/api/mobile/rego/stop', {
      method: 'POST',
    });
  },

  /**
   * Pay tab status (cards queue and last4-only outcomes)
   */
  async getPayStatus(mode: string = 'checkout'): Promise<PayStatusDto> {
    return request<PayStatusDto>(`/api/mobile/pay/status?mode=${encodeURIComponent(mode)}`);
  },

  /**
   * Authorize pending 3DS / checkout flow
   */
  async authorizePayment(id: string, approved: boolean = true): Promise<{ success: boolean }> {
    return request<{ success: boolean }>('/api/mobile/pay/authorize', {
      method: 'POST',
      body: JSON.stringify({ id, approved }),
    });
  },

  /**
   * Emergency stop Pay processing
   */
  async stopPay(): Promise<{ success: boolean }> {
    return request<{ success: boolean }>('/api/mobile/pay/stop', {
      method: 'POST',
    });
  },

  /**
   * Fetch paginated operational logs (cursor-based)
   */
  async getLogs(source?: string, cursor?: string): Promise<{ entries: LogEntryDto[]; nextCursor?: string }> {
    const params = new URLSearchParams();
    if (source && source !== 'all') params.append('source', source);
    if (cursor) params.append('cursor', cursor);

    const query = params.toString();
    return request<{ entries: LogEntryDto[]; nextCursor?: string }>(
      `/api/mobile/logs${query ? `?${query}` : ''}`
    );
  },

  /**
   * Operator login
   */
  async login(password: string): Promise<{ token: string; user?: string }> {
    return request<{ token: string; user?: string }>('/api/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },
};
