/**
 * @regoops/api-client
 * Shared types, DTO contracts, and constants for mobile & web clients.
 * Invariant: Never include full PAN or CVV fields in mobile contracts.
 */

export interface MobileSummary {
  rego: {
    status: 'idle' | 'running' | 'paused' | 'error';
    currentPlate?: string;
    hitsCount: number;
    queuedCount: number;
    workerPid?: number;
  };
  checkout: {
    status: 'idle' | 'running' | 'waiting_card' | 'error';
    activePlate?: string;
    pendingAuthorize: boolean;
    authorizedCount: number;
  };
  bpoint: {
    status: 'idle' | 'running' | 'error';
    queueLength: number;
  };
  ppsr: {
    status: 'idle' | 'ready' | 'error';
    totalChecked: number;
  };
  proxy: {
    enabled: boolean;
    healthy: boolean;
    latencyMs?: number;
  };
  attentionInbox: AttentionItem[];
}

export interface AttentionItem {
  id: string;
  level: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  timestamp: string;
  actionRoute?: string;
  requiresFaceId?: boolean;
}

export interface RegoStatusDto {
  status: 'idle' | 'running' | 'error';
  current_plate: string;
  hits: number;
  total_checked: number;
  rate_per_min: number;
  recent_hits: Array<{
    plate: string;
    timestamp: string;
    amount?: string;
    screenshotUrl?: string;
  }>;
}

export interface PayStatusDto {
  mode: 'checkout' | 'bpoint' | 'direct' | 'flow';
  active_plate?: string;
  waiting_for_card: boolean;
  cards_queue_count: number;
  recent_outcomes: Array<{
    id: string;
    card_last4: string; // Last 4 digits only (Strict Security Invariant)
    bin?: string; // 6-digit BIN prefix (e.g. "401200")
    bin_info?: string; // e.g. "Visa Debit (AU)"
    brand?: 'visa' | 'mastercard' | 'unknown';
    target: string;
    outcome: 'APPROVED' | 'DECLINED' | 'TIMEOUT' | 'ERROR';
    timestamp: string;
    transaction_date?: string;
    details?: string;
  }>;
}

export interface LogEntryDto {
  id: string;
  source: 'vin' | 'plates' | 'checkout' | 'bpoint';
  timestamp: string;
  level: 'info' | 'success' | 'warning' | 'error';
  message: string;
  metadata?: Record<string, any>;
}

export interface ServerConnectionConfig {
  baseUrl: string;
  isTailscale: boolean;
  token?: string;
  lastConnected?: string;
}
