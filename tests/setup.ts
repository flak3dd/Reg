/**
 * Global vitest setup — stub heavy browser automation deps so unit tests
 * do not load playwright-extra (multi-GB OOM / worker crash on Node 26).
 */
import { vi } from 'vitest';

// Hard-login defaults for unit tests (never use DEV_ALLOW_DEFAULT_PASSWORD in prod)
if (!process.env.LOGIN_PASSWORD) {
  process.env.DEV_ALLOW_DEFAULT_PASSWORD = process.env.DEV_ALLOW_DEFAULT_PASSWORD || '1';
  process.env.LOGIN_PASSWORD = 'autonomai';
}

vi.mock('playwright-extra', () => ({
  chromium: {
    use: vi.fn(),
    launch: vi.fn(async () => ({
      newContext: vi.fn(async () => ({
        addInitScript: vi.fn(),
        newPage: vi.fn(async () => ({})),
        close: vi.fn(),
      })),
      close: vi.fn(),
    })),
  },
}));

vi.mock('puppeteer-extra-plugin-stealth', () => ({
  default: function StealthPlugin() {
    return {};
  },
}));

vi.mock('playwright', () => ({
  chromium: {
    launch: vi.fn(),
  },
}));

// Snapshot IPROYAL_ENDPOINTS env before tests mutate it, so restored state survives.
globalThis.__IPROYAL_ENV_ORIG__ = globalThis.__IPROYAL_ENV_ORIG__ || { ...process.env };

