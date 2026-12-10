/**
 * Advanced Anti-Detect Fingerprint Rotation System
 *
 * Manages realistic, consistent browser fingerprint profiles that rotate per session.
 * Each profile is a cohesive bundle: UA + platform + WebGL + canvas seed + audio seed
 * + timezone/locale + screen + hardware + connection + plugins + battery flag + fonts.
 *
 * Profiles are persisted to data/fp_profiles.json so the rotation state survives restarts.
 */
import * as fs from 'fs';
import * as path from 'path';

// ─── Fingerprint Profile ─────────────────────────────────────────────────────

export interface FingerprintProfile {
  /** Unique stable id for this profile (for diagnostics/exports) */
  id: string;
  /** Full desktop/mobile User-Agent string */
  userAgent: string;
  /** navigator.platform — must match UA OS */
  platform: 'Win32' | 'MacIntel' | 'Linux x86_64';
  /** WebGL vendor string (WebGLRenderingContext.LOCAL_VENDOR = 37445) */
  webglVendor: string;
  /** WebGL renderer string (WebGLRenderingContext.LOCAL_RENDERER = 37446) */
  webglRenderer: string;
  /** timezoneId — e.g. 'Australia/Sydney' */
  timezone: string;
  /** Accept-Language locale — e.g. 'en-AU' */
  locale: string;
  /** navigator.languages (shuffled per-session from a base set) */
  languages: string[];
  /** Geolocation { latitude, longitude } matching timezone/country */
  geo: { latitude: number; longitude: number };
  /** Screen dimensions (match viewport) */
  screenWidth: number;
  screenHeight: number;
  /** Hardware concurrency: 4–16 cores (realistic) */
  hardwareConcurrency: number;
  /** Device memory: 4–16 GB (realistic, rounded) */
  deviceMemory: number;
  /** maxTouchPoints: 0 for desktop, 1–5 for mobile */
  maxTouchPoints: number;
  /** Connection type: 'wifi' | '4g' | 'ethernet' */
  connectionType: 'wifi' | '4g' | 'ethernet';
  /** Effective RTT in ms */
  connectionRtt: number;
  /** Downlink in Mbps */
  connectionDownlink: number;
  /** Canvas noise seed (integer, used by injection script) */
  canvasSeed: number;
  /** Audio noise seed */
  audioSeed: number;
  /** Battery API present? most desktops: false */
  hasBattery: boolean;
  /** Plugins array (length + names) */
  plugins: { name: string; filename: string; description: string }[];
  /** Fonts to report when queried via document.fonts (empty => generic) */
  fonts: string[];
  /** Whether this is a mobile profile */
  mobile: boolean;
}

// ─── Pools ────────────────────────────────────────────────────────────────────
const UA_POOL = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
];

/** Mobile Safari UA for iPhone */
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

/** WebGL vendor/renderer combos matched to platform */
const WEBGL_COMBOS: Record<FingerprintProfile['platform'], { vendor: string; renderer: string }[]> = {
  Win32: [
    { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
    { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 580 Series Direct3D11 vs_5_0 ps_5_0, D3D11)' },
    { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  ],
  MacIntel: [
    { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
    { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon Pro 5300M Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  ],
  'Linux x86_64': [
    { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 580 Series Direct3D11 vs_5_0 ps_5_0, D3D11)' },
    { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  ],
};

/** Viewport pools (match screen dimensions) */
const VIEWPORT_POOL = [
  { width: 1920, height: 1080 },
  { width: 1536, height: 864 },
  { width: 1440, height: 900 },
  { width: 1366, height: 768 },
  { width: 1280, height: 720 },
];

/** Mobile viewport */
const MOBILE_VIEWPORT = { width: 375, height: 667 };

/** Timezone / locale / geo bundles */
const GEO_BUNDLES: Record<string, { timezone: string; locale: string; geo: { latitude: number; longitude: number } }> = {
  'Australia/Sydney': { timezone: 'Australia/Sydney', locale: 'en-AU', geo: { latitude: -33.8688, longitude: 151.2093 } },
  'America/New_York': { timezone: 'America/New_York', locale: 'en-US', geo: { latitude: 40.7128, longitude: -74.0060 } },
  'Europe/Berlin': { timezone: 'Europe/Berlin', locale: 'de-DE', geo: { latitude: 52.5200, longitude: 13.4050 } },
  'Europe/London': { timezone: 'Europe/London', locale: 'en-GB', geo: { latitude: 51.5074, longitude: -0.1278 } },
  'Asia/Tokyo': { timezone: 'Asia/Tokyo', locale: 'ja-JP', geo: { latitude: 35.6762, longitude: 139.6503 } },
};

/** Realistic plugin sets */
const PLUGIN_SETS: FingerprintProfile['plugins'][] = [
  [
    { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
    { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: 'Portable Document Format' },
    { name: 'Native Client', filename: 'internal-nacl-plugin', description: 'Native Client Application' },
  ],
  [
    { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
    { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: 'Portable Document Format' },
  ],
  [
    { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
    { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: 'Portable Document Format' },
    { name: 'Widevine Content Decryption Module', filename: 'internal-widevine-cdm', description: 'Widevine Content Decryption Module' },
  ],
];

/** Valid language tags consistent with locale pools */
const LANGUAGE_POOL = ['en-AU', 'en-GB', 'en-US', 'en'];

/** Deterministic PRNG (mulberry32) so the same seed always produces the same shuffle */
function mulberry32(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleArray<T>(arr: T[], rng: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function pickRandom<T>(arr: T[], rng: () => number): T {
  return arr[Math.floor(rng() * arr.length)];
}

/** Generate a deterministic id from a seed */
function idFromSeed(seed: number): string {
  const rng = mulberry32(seed);
  const hex = (n: number) => Math.floor(rng() * 16 ** n).toString(16).padStart(n, '0');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${[8, 9, 'a', 'b'][Math.floor(rng() * 4)]}${hex(3)}-${hex(12)}`;
}
// ─── Rotation Manager ────────────────────────────────────────────────────────

/** Generates and rotates fingerprint profiles. */
export class FingerprintRotation {
  private profiles: FingerprintProfile[] = [];
  private index = 0;
  private fpFile: string;
  private seedCounter = 0;

  constructor(fpDir?: string) {
    this.fpFile = path.join(fpDir || process.cwd(), 'data', 'fp_profiles.json');
    this.load();
  }

  /** Generate `n` fresh profiles, replacing any existing ones (and persisting). */
  generateProfiles(n: number = 12): FingerprintProfile[] {
    const out: FingerprintProfile[] = [];
    for (let i = 0; i < n; i++) {
      out.push(this.generateOne(++this.seedCounter));
    }
    this.profiles = out;
    this.index = 0;
    this.save();
    return out;
  }

  generateOne(seed: number): FingerprintProfile {
    const rng = mulberry32(seed);
    const ua = pickRandom(UA_POOL, rng);
    const isMac = ua.includes('Macintosh') || ua.includes('Mac OS X');
    const isLinux = ua.includes('Linux');
    const platform: FingerprintProfile['platform'] = isMac ? 'MacIntel' : isLinux ? 'Linux x86_64' : 'Win32';

    const webgl = pickRandom(WEBGL_COMBOS[platform], rng);
    const vp = pickRandom(VIEWPORT_POOL, rng);
    const geoBundle = pickRandom(Object.values(GEO_BUNDLES), rng);
    const languages = shuffleArray(LANGUAGE_POOL, rng);
    const plugins = pickRandom(PLUGIN_SETS, rng);
    const concurrency = Math.floor(rng() * 13) + 4; // 4–16
    const memory = Math.floor(rng() * 13) + 4; // 4–16 GB
    const connType = pickRandom(['wifi', '4g', 'ethernet'] as const, rng);
    const rtt = Math.floor(rng() * 151) + 50; // 50–200ms
    const downlink = parseFloat((rng() * 45 + 5).toFixed(1)); // 5–50 Mbps

    return {
      id: idFromSeed(seed),
      userAgent: ua,
      platform,
      webglVendor: webgl.vendor,
      webglRenderer: webgl.renderer,
      timezone: geoBundle.timezone,
      locale: geoBundle.locale,
      languages,
      geo: geoBundle.geo,
      screenWidth: vp.width,
      screenHeight: vp.height,
      hardwareConcurrency: concurrency,
      deviceMemory: memory,
      maxTouchPoints: 0,
      connectionType: connType,
      connectionRtt: rtt,
      connectionDownlink: downlink,
      canvasSeed: (seed * 2654435761) >>> 0,
      audioSeed: (seed * 40503 + 1) >>> 0,
      hasBattery: false,
      plugins,
      fonts: [],
      mobile: false,
    };
  }
  /** Return the next profile, rotating the index. Optionally pin to a country bundle. */
  next(geoBundle?: { timezone: string; locale: string; geo: { latitude: number; longitude: number } }): FingerprintProfile {
    if (this.profiles.length === 0) {
      this.profiles = this.generateProfiles(12);
      this.save();
    }
    let profile = this.profiles[this.index % this.profiles.length];
    this.index++;
    // If a geo bundle was requested (e.g. matching proxy country), re-generate on the fly
    if (geoBundle) {
      const seed = ++this.seedCounter;
      const rng = mulberry32(seed);
      profile = {
        ...profile,
        id: idFromSeed(seed),
        timezone: geoBundle.timezone,
        locale: geoBundle.locale,
        languages: shuffleArray(LANGUAGE_POOL, rng),
        geo: geoBundle.geo,
        canvasSeed: (seed * 2654435761) >>> 0,
        audioSeed: (seed * 40503 + 1) >>> 0,
      };
    }
    return profile;
  }

  /** Current profile count */
  get count(): number {
    return this.profiles.length;
  }

  /** Reset the rotation index (e.g. after a batch completes). */
  reset(): void {
    this.index = 0;
  }

  /** Export current state for diagnostics / dashboard. */
  export(): { profiles: FingerprintProfile[]; index: number; count: number } {
    return {
      profiles: this.profiles.map(p => ({ ...p })),
      index: this.index,
      count: this.count,
    };
  }

  /** Generate a mobile profile */
  generateMobile(seed: number): FingerprintProfile {
    const rng = mulberry32(seed);
    return {
      id: idFromSeed(seed),
      userAgent: MOBILE_UA,
      platform: 'MacIntel',
      webglVendor: 'Google Inc. (Intel)',
      webglRenderer: 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)',
      timezone: 'Australia/Sydney',
      locale: 'en-AU',
      languages: shuffleArray(LANGUAGE_POOL, rng),
      geo: { latitude: -33.8688, longitude: 151.2093 },
      screenWidth: MOBILE_VIEWPORT.width,
      screenHeight: MOBILE_VIEWPORT.height,
      hardwareConcurrency: Math.floor(rng() * 3) + 4, // 4–6
      deviceMemory: Math.floor(rng() * 4) + 4, // 4–7 GB
      maxTouchPoints: Math.floor(rng() * 4) + 1, // 1–4
      connectionType: pickRandom(['wifi', '4g', 'ethernet'] as const, rng),
      connectionRtt: Math.floor(rng() * 81) + 30, // 30–110ms
      connectionDownlink: parseFloat((rng() * 40 + 10).toFixed(1)), // 10–50
      canvasSeed: (seed * 2654435761) >>> 0,
      audioSeed: (seed * 40503 + 1) >>> 0,
      hasBattery: true,
      plugins: [],
      fonts: [],
      mobile: true,
    };
  }

  private load(): void {
    try {
      if (fs.existsSync(this.fpFile)) {
        const raw = fs.readFileSync(this.fpFile, 'utf-8');
        const data = JSON.parse(raw) as { profiles?: FingerprintProfile[]; index?: number };
        if (data.profiles && Array.isArray(data.profiles) && data.profiles.length > 0) {
          this.profiles = data.profiles;
          this.index = (data.index ?? 0) % this.profiles.length;
          this.seedCounter = this.profiles.length * 7; // ensure monotonic seed growth
          return;
        }
      }
    } catch {}
    // Generate fresh if file missing/corrupt/empty
    this.profiles = this.generateProfiles(12);
    this.save();
  }

  save(): void {
    try {
      fs.mkdirSync(path.dirname(this.fpFile), { recursive: true });
      fs.writeFileSync(this.fpFile, JSON.stringify({
        profiles: this.profiles.map(p => ({ ...p })),
        index: this.index,
        updated: Date.now(),
      }, null, 2), 'utf-8');
    } catch {}
  }
}

// Singleton
let gRotation: FingerprintRotation | null = null;

/** Get or create the shared rotation manager. Call once at startup. */
export function getFingerprintRotation(fpDir?: string): FingerprintRotation {
  if (!gRotation) {
    gRotation = new FingerprintRotation(fpDir);
  }
  return gRotation;
}

/** Reset the singleton (for tests). */
export function resetFingerprintRotation(): void {
  gRotation = null;
}


