import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { FingerprintRotation, resetFingerprintRotation, getFingerprintRotation, type FingerprintProfile } from '../src/fingerprint.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testDataDir = path.join(__dirname, 'data_test');
const fpFile = path.join(testDataDir, 'fp_profiles.json');

describe('FingerprintRotation', () => {
  beforeEach(() => {
    resetFingerprintRotation();
    fs.mkdirSync(testDataDir, { recursive: true });
    if (fs.existsSync(fpFile)) fs.unlinkSync(fpFile);
  });

  afterEach(() => {
    resetFingerprintRotation();
    try { fs.rmSync(testDataDir, { recursive: true, force: true }); } catch {}
  });

  it('generates profiles with consistent structure', () => {
    const r = new FingerprintRotation(testDataDir);
    const profiles = r.generateProfiles(3);
    expect(profiles).toHaveLength(3);
    for (const p of profiles) {
      expect(p.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(p.userAgent).toContain('Chrome');
      expect(p.platform).toMatch(/^(Win32|MacIntel|Linux x86_64)$/);
      expect(p.webglVendor).toContain('Google Inc.');
      expect(p.webglRenderer).toContain('ANGLE');
      expect(p.timezone).toMatch(/^\w+\/\w+$/);
      expect(p.locale).toMatch(/^\w{2}(-\w{2})?$/);
      expect(p.languages).toHaveLength(4);
      expect(p.geo).toHaveProperty('latitude');
      expect(p.geo).toHaveProperty('longitude');
      expect(p.screenWidth).toBeGreaterThan(0);
      expect(p.screenHeight).toBeGreaterThan(0);
      expect(p.hardwareConcurrency).toBeGreaterThanOrEqual(4);
      expect(p.hardwareConcurrency).toBeLessThanOrEqual(16);
      expect(p.deviceMemory).toBeGreaterThanOrEqual(4);
      expect(p.deviceMemory).toBeLessThanOrEqual(16);
      expect(p.maxTouchPoints).toBe(0);
      expect(p.connectionType).toMatch(/^(wifi|4g|ethernet)$/);
      expect(p.connectionRtt).toBeGreaterThanOrEqual(50);
      expect(p.connectionRtt).toBeLessThanOrEqual(200);
      expect(p.connectionDownlink).toBeGreaterThanOrEqual(5);
      expect(p.connectionDownlink).toBeLessThanOrEqual(50);
      expect(p.canvasSeed).toBeGreaterThan(0);
      expect(p.audioSeed).toBeGreaterThan(0);
      expect(p.hasBattery).toBe(false);
      expect(p.plugins.length).toBeGreaterThanOrEqual(2);
      expect(p.plugins.length).toBeLessThanOrEqual(3);
      expect(p.plugins).toEqual(expect.any(Array));
      for (const plugin of p.plugins) {
        expect(plugin).toHaveProperty('name');
        expect(plugin).toHaveProperty('filename');
        expect(plugin).toHaveProperty('description');
      }
      expect(p.fonts).toHaveLength(0);
      expect(p.mobile).toBe(false);
    }
  });

  it('next() rotates through profiles', () => {
    const r = new FingerprintRotation(testDataDir);
    r.generateProfiles(5);
    const first = r.next();
    const second = r.next();
    expect(first.id).not.toBe(second.id);
  });

  it('persists profiles to disk and reloads them', () => {
    const r = new FingerprintRotation(testDataDir);
    r.generateProfiles(4);
    // Don't call next() here — just save the initial set
    r.save();

    // New instance should load what we saved
    const r2 = new FingerprintRotation(testDataDir);
    expect(r2.count).toBe(4);
    // Both should have same first profile
    const fp1 = r.profiles[0];
    const fp2 = r2.profiles[0];
    expect(fp2.id).toBe(fp1.id);
  });

  it('reset() resets the rotation index', () => {
    const r = new FingerprintRotation(testDataDir);
    r.generateProfiles(3);
    r.next();
    r.next();
    expect((r as any).index).toBe(2);
    r.reset();
    expect((r as any).index).toBe(0);
  });

  it('export() returns sanitized profiles', () => {
    const r = new FingerprintRotation(testDataDir);
    r.generateProfiles(2);
    const exported = r.export();
    expect(exported.profiles).toHaveLength(2);
    expect(exported.index).toBe(0);
    expect(exported.count).toBe(2);
    for (const p of exported.profiles) {
      expect(p).toHaveProperty('id');
      expect(p).toHaveProperty('userAgent');
      expect(p).toHaveProperty('platform');
    }
  });

  it('generateMobile() produces a mobile profile', () => {
    const r = new FingerprintRotation(testDataDir);
    const mp = r.generateMobile(42);
    expect(mp.mobile).toBe(true);
    expect(mp.userAgent).toContain('iPhone');
    expect(mp.platform).toBe('MacIntel');
    expect(mp.screenWidth).toBe(375);
    expect(mp.screenHeight).toBe(667);
    expect(mp.maxTouchPoints).toBeGreaterThan(0);
    expect(mp.hasBattery).toBe(true);
    expect(mp.plugins).toHaveLength(0);
  });

  it('same seed produces deterministic profile', () => {
    const r1 = new FingerprintRotation(testDataDir);
    const r2 = new FingerprintRotation(testDataDir);
    const p1 = r1.generateOne(123);
    const p2 = r2.generateOne(123);
    expect(p1.id).toBe(p2.id);
    expect(p1.userAgent).toBe(p2.userAgent);
    expect(p1.platform).toBe(p2.platform);
    expect(p1.webglVendor).toBe(p2.webglVendor);
    expect(p1.webglRenderer).toBe(p2.webglRenderer);
    expect(p1.timezone).toBe(p2.timezone);
    expect(p1.locale).toBe(p2.locale);
    expect(p1.languages).toEqual(p2.languages);
    expect(p1.geo).toEqual(p2.geo);
    expect(p1.screenWidth).toBe(p2.screenWidth);
    expect(p1.screenHeight).toBe(p2.screenHeight);
    expect(p1.hardwareConcurrency).toBe(p2.hardwareConcurrency);
    expect(p1.deviceMemory).toBe(p2.deviceMemory);
    expect(p1.canvasSeed).toBe(p2.canvasSeed);
  });

  it('profile platform is consistent with UA', () => {
    const r = new FingerprintRotation(testDataDir);
    for (let i = 0; i < 20; i++) {
      const p = r.generateOne(i);
      const ua = p.userAgent;
      let expectedPlatform: FingerprintProfile['platform'];
      if (ua.includes('Macintosh') || ua.includes('Mac OS X')) {
        expectedPlatform = 'MacIntel';
      } else if (ua.includes('Linux')) {
        expectedPlatform = 'Linux x86_64';
      } else {
        expectedPlatform = 'Win32';
      }
      expect(p.platform).toBe(expectedPlatform);
    }
  });

  it('getFingerprintRotation() singleton works', () => {
    resetFingerprintRotation();
    const r1 = getFingerprintRotation(testDataDir);
    const r2 = getFingerprintRotation(testDataDir);
    expect(r1).toBe(r2);
    r1.generateProfiles(3);
    // Both reference same instance
    expect(r1.count).toBe(3);
    expect(r2.count).toBe(3);
    resetFingerprintRotation();
    // After reset, new instance loads from file (which has 3 profiles)
    const r3 = getFingerprintRotation(testDataDir);
    expect(r3.count).toBe(3);
  });
});
