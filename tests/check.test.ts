import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import {
  genSequentialPlate,
  getNextPlate,
  recordHit,
  resetCheckState,
  platesSource,
  currentIndex,
  gotoWithRetry,
} from '../src/check.js';

vi.mock('fs');

describe('check.ts', () => {
  beforeEach(() => {
    resetCheckState();
    platesSource.length = 0;
    vi.clearAllMocks();
    vi.mocked(fs.existsSync).mockReturnValue(false);
    vi.mocked(fs.readFileSync).mockReturnValue('[]');
    vi.mocked(fs.writeFileSync).mockImplementation(() => {});
    vi.mocked(fs.appendFileSync).mockImplementation(() => {});
  });

  describe('genSequentialPlate', () => {
    it('generates the first plate as 1AAA000', () => {
      expect(genSequentialPlate()).toBe('1AAA000');
    });

    it('increments the suffix and currentIndex', () => {
      genSequentialPlate();
      expect(currentIndex).toBe(1);
      expect(genSequentialPlate()).toBe('1AAA001');
    });

    it('rolls over letters after 999 suffixes', () => {
      resetCheckState();
      for (let i = 0; i < 1000; i++) {
        genSequentialPlate();
      }
      expect(genSequentialPlate()).toBe('1AAB000');
    });
  });

  describe('getNextPlate', () => {
    it('returns plates from the source list when available', async () => {
      platesSource.push('1ABC123', '1DEF456');
      expect(await getNextPlate()).toBe('1ABC123');
      expect(await getNextPlate()).toBe('1DEF456');
      expect(currentIndex).toBe(2);
    });

    it('falls back to sequential generation when source is exhausted', async () => {
      platesSource.length = 0;
      resetCheckState();
      expect(await getNextPlate()).toBe('1AAA000');
      expect(await getNextPlate()).toBe('1AAA001');
    });
  });

  describe('recordHit', () => {
    it('writes hit data and appends plate text', () => {
      recordHit('1ABC123', 'Payment Due');
      expect(fs.writeFileSync).toHaveBeenCalled();
      expect(fs.appendFileSync).toHaveBeenCalled();
      const writeArgs = vi.mocked(fs.writeFileSync).mock.calls[0];
      expect(writeArgs[1]).toContain('1ABC123');
      expect(writeArgs[1]).toContain('Payment Due');
    });
  });

  describe('gotoWithRetry', () => {
    it('returns true on first successful navigation', async () => {
      const page = {
        goto: vi.fn().mockResolvedValue(undefined),
      } as any;
      expect(await gotoWithRetry(page, 'https://example.com')).toBe(true);
      expect(page.goto).toHaveBeenCalledTimes(1);
    });

    it('retries and returns true after a transient failure', async () => {
      const page = {
        goto: vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(undefined),
        reload: vi.fn().mockResolvedValue(undefined),
        waitForTimeout: vi.fn().mockResolvedValue(undefined),
      } as any;
      expect(await gotoWithRetry(page, 'https://example.com')).toBe(true);
      expect(page.goto).toHaveBeenCalledTimes(2);
    });

    it('throws after exhausting retries', async () => {
      const page = {
        goto: vi.fn().mockRejectedValue(new Error('timeout')),
        reload: vi.fn().mockResolvedValue(undefined),
        waitForTimeout: vi.fn().mockResolvedValue(undefined),
      } as any;
      await expect(gotoWithRetry(page, 'https://example.com')).rejects.toThrow('timeout');
      expect(page.goto).toHaveBeenCalledTimes(3);
    });
  });
});
