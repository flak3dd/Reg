#!/usr/bin/env node
/**
 * ==============================================================================
 * SPARK IMAGE TERMINAL — Interactive Multi-Generator Image Console
 * ==============================================================================
 * Connects directly to DGX Spark (:7860 Image Bridge, :8188 ComfyUI).
 * Dynamically interchange between 9+ Image Generation Models, configure
 * sampling steps, CFG guidance, resolutions, and LoRA uncensoring on the fly
 * with live progress polling, automatic busy-wait, and instant artifact saving.
 * ==============================================================================
 */

import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

// ANSI Color & Styling
const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  italic: '\x1b[3m',
  underline: '\x1b[4m',

  // Foreground
  black: '\x1b[30m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',

  // Bright Foreground
  brightGreen: '\x1b[92m',
  brightYellow: '\x1b[93m',
  brightBlue: '\x1b[94m',
  brightMagenta: '\x1b[95m',
  brightCyan: '\x1b[96m',
  brightWhite: '\x1b[97m',

  // Background
  bgDark: '\x1b[48;5;234m',
  bgEmerald: '\x1b[48;5;22m',
  bgBlue: '\x1b[48;5;18m',
};

// Curated Image Generators Catalog for DGX Spark & ComfyUI
const CURATED_IMAGE_MODELS = [
  {
    id: 'krea2-raw-fp8',
    name: 'Krea 2 RAW FP8 Hero (Build D)',
    category: 'Photorealism & Masterpiece',
    defaultSize: '1328x1328',
    defaultSteps: 24,
    defaultGuidance: 3.5,
    defaultLora: 0.75,
    desc: 'Cinematic 8K, Volumetric Lighting, Uncensor LoRA @ 0.75',
    speed: 'High Quality (~18s)',
  },
  {
    id: 'flux2-klein-9b',
    name: 'PornMaster FLUX.2 Klein 9B Turbo FP8',
    category: 'Analog / Cyberpunk / Turbo',
    defaultSize: '1024x1024',
    defaultSteps: 4,
    defaultGuidance: 1.0,
    defaultLora: null,
    desc: 'Lightning 4-step hyper-detailed analog retrofuturism & aesthetic',
    speed: 'Ultra Fast (~3.5s)',
  },
  {
    id: 'z-image-turbo-nsfw-nvfp4',
    name: 'Z-Image Turbo NVFP4 (Draft Sketches)',
    category: 'Rapid Drafting & Line Art',
    defaultSize: '1024x1024',
    defaultSteps: 8,
    defaultGuidance: 1.0,
    defaultLora: null,
    desc: 'Dynamic concept art, ink strokes, bold anime/cyberpunk sketches',
    speed: 'Very Fast (~4s)',
  },
  {
    id: 'qwen-image-2512-fp8',
    name: 'Qwen-Image 2512 FP8 (Typography & Art)',
    category: 'Instruction & Poster Design',
    defaultSize: '1024x1024',
    defaultSteps: 20,
    defaultGuidance: 4.0,
    defaultLora: null,
    desc: 'Superior instruction following, stylized posters, clean geometric fonts',
    speed: 'Balanced (~15s)',
  },
  {
    id: 'krea2-turbo',
    name: 'Krea 2 Turbo NVFP4',
    category: 'Rapid Photorealism',
    defaultSize: '1024x1024',
    defaultSteps: 10,
    defaultGuidance: 2.0,
    defaultLora: null,
    desc: 'Rapid photorealism with low step budget, sharp edge retention',
    speed: 'Fast (~6s)',
  },
  {
    id: 'dolphin-mistral-24b',
    name: 'Dolphin 3.0 Mistral-24B Diffusion',
    category: 'Agentic Expansion',
    defaultSize: '1024x1024',
    defaultSteps: 20,
    defaultGuidance: 4.0,
    defaultLora: null,
    desc: 'Zero-refusal LLM-guided prompt expansion + image generation',
    speed: 'Balanced (~16s)',
  },
  {
    id: 'illustrious-wai-nsfw',
    name: 'Illustrious WAI-NSFW SDXL',
    category: 'Anime & Illustrative',
    defaultSize: '1024x1024',
    defaultSteps: 25,
    defaultGuidance: 5.0,
    defaultLora: null,
    desc: 'High aesthetic anime, vibrant cel shading, completely unrestricted',
    speed: 'Standard (~14s)',
  },
  {
    id: 'pony-v6',
    name: 'Pony Diffusion V6 XL',
    category: 'Score Tagging & Stylized',
    defaultSize: '1024x1024',
    defaultSteps: 25,
    defaultGuidance: 6.0,
    defaultLora: null,
    desc: 'Deep tag compliance, source_anime score tagging, robust compositions',
    speed: 'Standard (~14s)',
  },
  {
    id: 'seedvr2-7b-fp8',
    name: 'SeedVR2 7B FP8 Upscaler',
    category: 'Latent & Pixel Upscale',
    defaultSize: '1536x1536',
    defaultSteps: 15,
    defaultGuidance: 2.5,
    defaultLora: null,
    desc: 'High-fidelity generative latent upscaler for existing images',
    speed: 'Heavy (~20s)',
  },
];

const PRESET_SIZES = [
  { label: 'Square (1:1 standard)', value: '1024x1024' },
  { label: 'Square HD (Krea Hero)', value: '1328x1328' },
  { label: 'Portrait (3:4 standard)', value: '896x1152' },
  { label: 'Landscape (4:3 standard)', value: '1152x896' },
  { label: 'Cinematic Widescreen (16:9)', value: '1344x768' },
  { label: 'Mobile Story (9:16)', value: '768x1344' },
];

class SparkImageTerminal {
  constructor(options = {}) {
    this.sparkAlias = options.alias || process.env.SPARK_SSH_ALIAS || 'flak3dd';
    this.imagePort = Number(options.port || 7860);
    this.comfyPort = 8188;

    this.activeModel = CURATED_IMAGE_MODELS[0];
    this.size = this.activeModel.defaultSize;
    this.steps = this.activeModel.defaultSteps;
    this.guidance = this.activeModel.defaultGuidance;
    this.loraStrength = this.activeModel.defaultLora;

    this.candidateHosts = ['127.0.0.1', '192.168.4.101', '100.94.45.77'];
    this.connectedHost = '127.0.0.1';
    this.tunnelProcess = null;
    this.autoOpen = true;
    this.history = [];
    this.lastImagePath = null;
    this.outputDir = path.resolve('/Users/adminuser/bitdeer/test_outputs');

    // Auto-detect mobile terminal screens (e.g. Termius, Blink Shell, Prompt)
    const cols = process.stdout.columns || 80;
    this.isMobile = Boolean(
      options.mobile ||
      process.argv.includes('--mobile') ||
      process.argv.includes('-m') ||
      cols < 65
    );

    this.rl = null;
  }

  // --- Network Helpers ---

  async ssh(cmd, timeoutMs = 12000) {
    try {
      const { stdout, stderr } = await execFileP(
        'ssh',
        ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=4', this.sparkAlias, cmd],
        { timeout: timeoutMs }
      );
      return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
    } catch (err) {
      return { ok: false, stdout: '', stderr: err.message };
    }
  }

  async probeEndpoint(host, port, timeoutMs = 1200) {
    return new Promise((resolve) => {
      const req = http.get(`http://${host}:${port}/health`, { timeout: timeoutMs }, (res) => {
        resolve({ ok: res.statusCode === 200, status: res.statusCode });
      });
      req.on('error', () => resolve({ ok: false, status: 0 }));
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, status: 0 });
      });
    });
  }

  async ensureConnection() {
    // 1. Direct probes on candidates
    for (const host of this.candidateHosts) {
      const res = await this.probeEndpoint(host, this.imagePort, 1000);
      if (res.ok) {
        this.connectedHost = host;
        return { ok: true, host };
      }
    }

    // 2. Open SSH auto-tunnel to Spark alias
    console.log(`${C.yellow}• Port ${this.imagePort} not directly listening on LAN. Establishing SSH tunnel via ${this.sparkAlias}...${C.reset}`);
    this.tunnelProcess = spawn(
      'ssh',
      [
        '-N',
        '-o', 'ExitOnForwardFailure=yes',
        '-o', 'ServerAliveInterval=30',
        '-L', `${this.imagePort}:127.0.0.1:${this.imagePort}`,
        '-L', `${this.comfyPort}:127.0.0.1:${this.comfyPort}`,
        this.sparkAlias,
      ],
      { stdio: 'ignore' }
    );

    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const res = await this.probeEndpoint('127.0.0.1', this.imagePort, 1000);
      if (res.ok) {
        this.connectedHost = '127.0.0.1';
        console.log(`${C.green}✔ SSH Tunnel connected (:7860, :8188 -> ${this.sparkAlias})${C.reset}`);
        return { ok: true, host: '127.0.0.1' };
      }
    }

    return { ok: false, host: '127.0.0.1' };
  }

  async getGpuInfo() {
    const res = await this.ssh(
      `nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu --format=csv,noheader,nounits 2>/dev/null || echo "FAIL"`
    );
    if (!res.ok || res.stdout.includes('FAIL')) return null;
    const parts = res.stdout.split(',').map((p) => p.trim());
    if (parts.length >= 5) {
      return {
        name: parts[0],
        vramUsedMb: Number(parts[1]),
        vramTotalMb: Number(parts[2]),
        gpuUtil: Number(parts[3]),
        tempC: Number(parts[4]),
      };
    }
    return null;
  }

  async getBridgeProgress() {
    return new Promise((resolve) => {
      const req = http.get(
        `http://${this.connectedHost}:${this.imagePort}/v1/progress`,
        { timeout: 1500 },
        (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => {
            try {
              resolve(JSON.parse(body));
            } catch {
              resolve(null);
            }
          });
        }
      );
      req.on('error', () => resolve(null));
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
    });
  }

  // --- UI Banner & Catalog ---

  async printBanner() {
    console.clear();
    const gpu = await this.getGpuInfo();

    if (this.isMobile) {
      console.log(`${C.brightMagenta}${C.bold}⚡ SPARK IMAGE STUDIO (Mobile)${C.reset}`);
      console.log(`${C.dim}──────────────────────────────────────────${C.reset}`);
      console.log(`  ${C.bold}Host:${C.reset}  ${C.cyan}${this.sparkAlias}${C.reset} (${this.connectedHost}:${this.imagePort})`);
      console.log(`  ${C.bold}Model:${C.reset} ${C.brightMagenta}${this.activeModel.name}${C.reset}`);
      console.log(`  ${C.bold}Param:${C.reset} ${this.size} · ${this.steps}st · CFG ${this.guidance}${this.loraStrength != null ? ` · LoRA ${this.loraStrength}` : ''}`);
      if (gpu) {
        console.log(`  ${C.bold}GPU:${C.reset}   ${gpu.name.slice(0, 16)} · ${(gpu.vramUsedMb / 1024).toFixed(1)}GB · ${gpu.gpuUtil}%`);
      }
      console.log(`${C.dim}──────────────────────────────────────────${C.reset}`);
      console.log(`${C.dim}Cmds: /m (models) · /size · /open · /exit${C.reset}\n`);
      return;
    }

    console.log(`${C.brightMagenta}${C.bold}`);
    console.log(`  ███████╗██████╗  █████╗ ██████╗ ██╗  ██╗    ██╗███╗   ███╗ █████╗  ██████╗ ███████╗`);
    console.log(`  ██╔════╝██╔══██╗██╔══██╗██╔══██╗██║ ██╔╝    ██║████╗ ████║██╔══██╗██╔════╝ ██╔════╝`);
    console.log(`  ███████╗██████╔╝███████║██████╔╝█████╔╝     ██║██╔████╔██║███████║██║  ███╗█████╗  `);
    console.log(`  ╚════██║██╔═══╝ ██╔══██║██╔══██╗██╔═██╗     ██║██║╚██╔╝██║██╔══██║██║   ██║██╔══╝  `);
    console.log(`  ███████║██║     ██║  ██║██║  ██║██║  ██╗    ██║██║ ╚═╝ ██║██║  ██║╚██████╔╝███████╗`);
    console.log(`  ╚══════╝╚═╝     ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝    ╚═╝╚═╝     ╚═╝╚═╝  ╚═╝ ╚═════╝ ╚══════╝`);
    console.log(`${C.reset}`);
    console.log(`${C.dim}  ───────────────────────────────────────────────────────────────────────────────${C.reset}`);
    console.log(`  ${C.bold}DGX Spark Host:${C.reset}  ${C.cyan}${this.sparkAlias}${C.reset} (${this.connectedHost}:${this.imagePort})`);
    console.log(`  ${C.bold}Active Model:${C.reset}    ${C.brightMagenta}${C.bold}${this.activeModel.name}${C.reset} [${C.yellow}${this.activeModel.id}${C.reset}]`);
    console.log(`  ${C.bold}Parameters:${C.reset}      ${C.brightWhite}${this.size}${C.reset} · ${C.cyan}${this.steps} steps${C.reset} · ${C.yellow}CFG ${this.guidance}${C.reset}${this.loraStrength != null ? ` · ${C.brightGreen}LoRA ${this.loraStrength}${C.reset}` : ''}`);

    if (gpu) {
      const vramUsedGb = (gpu.vramUsedMb / 1024).toFixed(1);
      const vramTotalGb = (gpu.vramTotalMb / 1024).toFixed(0);
      console.log(`  ${C.bold}GPU Status:${C.reset}      ${C.brightWhite}${gpu.name}${C.reset} · ${C.cyan}${vramUsedGb}/${vramTotalGb} GB VRAM${C.reset} (${gpu.gpuUtil}% load · ${gpu.tempC}°C)`);
    }

    console.log(`${C.dim}  ───────────────────────────────────────────────────────────────────────────────${C.reset}`);
    console.log(`  ${C.dim}Commands: ${C.cyan}/m${C.dim} (select model) · ${C.cyan}/size${C.dim} · ${C.cyan}/steps${C.dim} · ${C.cyan}/cfg${C.dim} · ${C.cyan}/lora${C.dim} · ${C.cyan}/open${C.dim} (view last) · ${C.cyan}/gpu${C.dim} · ${C.cyan}/exit${C.reset}\n`);
  }

  async showModelSelector() {
    if (this.isMobile) {
      console.log(`\n${C.bold}${C.cyan}── SELECT GENERATOR ──${C.reset}`);
      CURATED_IMAGE_MODELS.forEach((m, idx) => {
        const isCur = m.id === this.activeModel.id;
        const mark = isCur ? `${C.brightMagenta}▶${C.reset}` : ' ';
        console.log(`${mark} [${idx + 1}] ${C.bold}${m.name}${C.reset}`);
        console.log(`      ${C.dim}${m.defaultSize} · ${m.speed}${C.reset}`);
      });
      console.log(`  [${CURATED_IMAGE_MODELS.length + 1}] Custom Model ID\n`);
    } else {
      console.log(`\n${C.bold}${C.cyan}╔═══════════════════════════════════════════════════════════════════════════════╗${C.reset}`);
      console.log(`${C.bold}${C.cyan}║                    DGX SPARK IMAGE GENERATOR CATALOG                          ║${C.reset}`);
      console.log(`${C.bold}${C.cyan}╚═══════════════════════════════════════════════════════════════════════════════╝${C.reset}\n`);

      CURATED_IMAGE_MODELS.forEach((m, idx) => {
        const isCurrent = m.id === this.activeModel.id;
        const marker = isCurrent ? `${C.brightMagenta}▶ [ACTIVE]${C.reset}` : `  [${idx + 1}]     `;
        console.log(
          `${marker} ${C.bold}${C.white}${m.name.padEnd(38)}${C.reset} ${C.yellow}${m.category.padEnd(24)}${C.reset} ${C.green}${m.speed}${C.reset}`
        );
        console.log(`          ${C.dim}ID: ${m.id} | Default: ${m.defaultSize} · ${m.defaultSteps} steps · CFG ${m.defaultGuidance}${C.reset}`);
        console.log(`          ${C.dim}↳ ${m.desc}${C.reset}\n`);
      });

      console.log(`  [${CURATED_IMAGE_MODELS.length + 1}]      ${C.bold}Custom Served Model ID${C.reset} ${C.dim}(Manually enter custom workflow or model tag)${C.reset}\n`);
    }

    const answer = await this.rl.question(
      `${C.brightYellow}Select image generator (1-${CURATED_IMAGE_MODELS.length + 1}) or press Enter to keep current: ${C.reset}`
    );
    const sel = answer.trim();
    if (!sel) {
      console.log(`${C.dim}Kept ${this.activeModel.name}.${C.reset}\n`);
      return;
    }

    const num = parseInt(sel, 10);
    if (num >= 1 && num <= CURATED_IMAGE_MODELS.length) {
      this.activeModel = CURATED_IMAGE_MODELS[num - 1];
      this.size = this.activeModel.defaultSize;
      this.steps = this.activeModel.defaultSteps;
      this.guidance = this.activeModel.defaultGuidance;
      this.loraStrength = this.activeModel.defaultLora;
      console.log(`\n${C.brightGreen}✔ Switched generator to: ${C.bold}${this.activeModel.name}${C.reset}`);
      console.log(`${C.dim}  Defaults applied: ${this.size} | ${this.steps} steps | CFG ${this.guidance}${C.reset}\n`);
    } else if (num === CURATED_IMAGE_MODELS.length + 1 || sel.includes('/') || sel.includes('-')) {
      let customId = sel;
      if (num === CURATED_IMAGE_MODELS.length + 1) {
        customId = (await this.rl.question(`${C.cyan}Enter custom model ID: ${C.reset}`)).trim();
      }
      if (customId) {
        this.activeModel = {
          id: customId,
          name: customId,
          category: 'Custom Model',
          defaultSize: '1024x1024',
          defaultSteps: 20,
          defaultGuidance: 3.5,
          defaultLora: null,
          desc: 'Custom served model',
          speed: 'Custom',
        };
        console.log(`\n${C.brightGreen}✔ Switched generator to custom model: ${C.bold}${customId}${C.reset}\n`);
      }
    } else {
      console.log(`${C.red}Invalid selection.${C.reset}\n`);
    }
  }

  async showSizeSelector() {
    console.log(`\n${C.bold}${C.cyan}Select Resolution:${C.reset}`);
    PRESET_SIZES.forEach((s, idx) => {
      const isCur = s.value === this.size ? ` ${C.brightGreen}(active)${C.reset}` : '';
      console.log(`  [${idx + 1}] ${C.white}${s.value.padEnd(12)}${C.reset} ${C.dim}${s.label}${C.reset}${isCur}`);
    });
    console.log(`  [7] Custom Dimensions (e.g. 1200x800)\n`);

    const sel = (await this.rl.question(`${C.brightYellow}Choose size (1-7) or press Enter: ${C.reset}`)).trim();
    if (!sel) return;
    const n = parseInt(sel, 10);
    if (n >= 1 && n <= PRESET_SIZES.length) {
      this.size = PRESET_SIZES[n - 1].value;
      console.log(`${C.brightGreen}✔ Size set to ${this.size}${C.reset}\n`);
    } else if (n === 7 || sel.includes('x')) {
      const custom = n === 7 ? (await this.rl.question(`${C.cyan}Enter WxH: ${C.reset}`)).trim() : sel;
      if (/^\d{3,4}x\d{3,4}$/.test(custom)) {
        this.size = custom;
        console.log(`${C.brightGreen}✔ Size set to ${this.size}${C.reset}\n`);
      } else {
        console.log(`${C.red}Invalid format. Expected e.g. 1024x1024${C.reset}\n`);
      }
    }
  }

  // --- Generation Dispatcher & Live Progress ---

  async generate(prompt) {
    if (!prompt.trim()) return;

    if (!fs.existsSync(this.outputDir)) {
      fs.mkdirSync(this.outputDir, { recursive: true });
    }

    console.log(`\n${C.brightMagenta}🎨 Dispatching image generation to DGX Spark...${C.reset}`);
    console.log(`  ${C.dim}Model:    ${C.reset}${C.bold}${this.activeModel.name}${C.reset}`);
    console.log(`  ${C.dim}Size:     ${C.reset}${this.size} · ${C.cyan}${this.steps} steps${C.reset} · ${C.yellow}CFG ${this.guidance}${C.reset}`);
    console.log(`  ${C.dim}Prompt:   ${C.italic}"${prompt}"${C.reset}\n`);

    const payload = {
      prompt,
      model: this.activeModel.id,
      n: 1,
      size: this.size,
      steps: this.steps,
      guidance: this.guidance,
      response_format: 'b64_json',
    };
    if (this.loraStrength != null) {
      payload.lora_strength = this.loraStrength;
    }

    const payloadStr = JSON.stringify(payload);
    const t0 = Date.now();
    let pollInterval = null;
    let isDone = false;

    // Background live progress poller
    const startPoller = () => {
      pollInterval = setInterval(async () => {
        if (isDone) return;
        const prog = await this.getBridgeProgress();
        if (prog) {
          const pct = Math.min(100, Math.max(0, prog.progress || 0));
          const status = prog.status || 'generating';
          const el = ((Date.now() - t0) / 1000).toFixed(1);
          const barLen = this.isMobile ? 10 : 24;
          const filled = Math.round((pct / 100) * barLen);
          const bar = '█'.repeat(filled) + '░'.repeat(barLen - filled);
          const statusText = this.isMobile ? `(${el}s)` : `| Elapsed: ${el}s | Status: ${status}`;
          process.stdout.write(
            `\r  ${C.cyan}⚡ [${bar}] ${pct.toFixed(0)}%${C.reset} ${C.dim}${statusText}${C.reset}   `
          );
        }
      }, 800);
    };

    startPoller();

    try {
      const result = await new Promise((resolve, reject) => {
        const req = http.request(
          `http://${this.connectedHost}:${this.imagePort}/v1/images/generations`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payloadStr),
            },
            timeout: 300000,
          },
          (res) => {
            let body = '';
            res.on('data', (c) => (body += c));
            res.on('end', () => {
              try {
                const data = JSON.parse(body);
                resolve({ status: res.statusCode, data, raw: body });
              } catch (err) {
                resolve({ status: res.statusCode, data: null, raw: body });
              }
            });
          }
        );

        req.on('error', (err) => reject(err));
        req.on('timeout', () => {
          req.destroy();
          reject(new Error('Generation request timed out (300s)'));
        });

        req.write(payloadStr);
        req.end();
      });

      isDone = true;
      clearInterval(pollInterval);
      const totalSec = ((Date.now() - t0) / 1000).toFixed(2);
      process.stdout.write('\r' + ' '.repeat(80) + '\r'); // clear line

      if (result.data && result.data.data && result.data.data[0]?.b64_json) {
        const b64 = result.data.data[0].b64_json;
        const buf = Buffer.from(b64, 'base64');
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const safeModelTag = this.activeModel.id.replace(/[^a-zA-Z0-9_-]/g, '_');
        const filename = `${safeModelTag}_${timestamp}.png`;
        const filePath = path.join(this.outputDir, filename);

        fs.writeFileSync(filePath, buf);
        this.lastImagePath = filePath;
        this.history.push({ prompt, path: filePath, model: this.activeModel.id, time: totalSec });

        const sizeKb = (buf.length / 1024).toFixed(1);

        console.log(`${C.brightGreen}${C.bold}╔═══════════════════════════════════════════════════════════════════════════╗${C.reset}`);
        console.log(`${C.brightGreen}${C.bold}║                      ✨ IMAGE GENERATED SUCCESSFULLY                      ║${C.reset}`);
        console.log(`${C.brightGreen}${C.bold}╚═══════════════════════════════════════════════════════════════════════════╝${C.reset}`);
        console.log(`  ${C.bold}Artifact:${C.reset}   ${C.brightCyan}${filePath}${C.reset}`);
        console.log(`  ${C.bold}Details:${C.reset}    ${C.brightWhite}${this.size}${C.reset} · ${sizeKb} KB · ${C.yellow}${totalSec}s generation time${C.reset}`);
        console.log(`  ${C.bold}Preview:${C.reset}    Run ${C.cyan}/open${C.reset} or execute: ${C.dim}open "${filePath}"${C.reset}\n`);

        if (this.autoOpen && process.platform === 'darwin') {
          spawn('open', [filePath], { stdio: 'ignore', detached: true });
        }
      } else {
        const errMsg = result.data?.detail || result.data?.error?.message || result.raw || 'Unknown error';
        console.log(`\n${C.red}❌ Image generation failed (HTTP ${result.status}): ${errMsg}${C.reset}\n`);
      }
    } catch (err) {
      isDone = true;
      clearInterval(pollInterval);
      process.stdout.write('\r' + ' '.repeat(80) + '\r');
      console.log(`\n${C.red}❌ Connection or Bridge Error: ${err.message}${C.reset}\n`);
    }
  }

  // --- Main REPL Execution Loop ---

  async run() {
    this.rl = readline.createInterface({ input, output });

    process.on('SIGINT', () => {
      this.cleanup();
      process.exit(0);
    });

    console.log(`${C.dim}Connecting to DGX Spark Image Bridge...${C.reset}`);
    await this.ensureConnection();
    await this.printBanner();

    while (true) {
      const promptLabel = `${C.brightMagenta}⚡ [${this.activeModel.id.slice(0, 16)}|${this.size}]${C.reset} ${C.bold}🎨 Prompt > ${C.reset}`;
      let line = '';
      try {
        line = await this.rl.question(promptLabel);
      } catch {
        break;
      }

      const inputTrimmed = line.trim();
      if (!inputTrimmed) continue;

      if (inputTrimmed.startsWith('/')) {
        const parts = inputTrimmed.slice(1).split(/\s+/);
        const cmd = parts[0].toLowerCase();
        const argStr = parts.slice(1).join(' ').trim();

        switch (cmd) {
          case 'exit':
          case 'quit':
          case 'q':
            this.cleanup();
            console.log(`${C.dim}Session closed.${C.reset}`);
            process.exit(0);

          case 'm':
          case 'model':
          case 'models':
            if (argStr) {
              const num = parseInt(argStr, 10);
              if (num >= 1 && num <= CURATED_IMAGE_MODELS.length) {
                this.activeModel = CURATED_IMAGE_MODELS[num - 1];
                this.size = this.activeModel.defaultSize;
                this.steps = this.activeModel.defaultSteps;
                this.guidance = this.activeModel.defaultGuidance;
                this.loraStrength = this.activeModel.defaultLora;
                console.log(`${C.brightGreen}✔ Switched to: ${this.activeModel.name}${C.reset}\n`);
              } else {
                const found = CURATED_IMAGE_MODELS.find(
                  (m) => m.id.toLowerCase().includes(argStr.toLowerCase()) || m.name.toLowerCase().includes(argStr.toLowerCase())
                );
                if (found) {
                  this.activeModel = found;
                  this.size = this.activeModel.defaultSize;
                  this.steps = this.activeModel.defaultSteps;
                  this.guidance = this.activeModel.defaultGuidance;
                  this.loraStrength = this.activeModel.defaultLora;
                  console.log(`${C.brightGreen}✔ Switched to: ${this.activeModel.name}${C.reset}\n`);
                } else {
                  console.log(`${C.red}Model not found. Type /m to view list.${C.reset}\n`);
                }
              }
            } else {
              await this.showModelSelector();
            }
            break;

          case 'size':
            if (argStr) {
              this.size = argStr;
              console.log(`${C.brightGreen}✔ Resolution set to ${this.size}${C.reset}\n`);
            } else {
              await this.showSizeSelector();
            }
            break;

          case 'steps':
            if (argStr && !isNaN(Number(argStr))) {
              this.steps = Math.max(1, Math.min(100, Number(argStr)));
              console.log(`${C.brightGreen}✔ Sampling steps set to ${this.steps}${C.reset}\n`);
            } else {
              console.log(`${C.yellow}Usage: /steps <1-100> (Current: ${this.steps})${C.reset}\n`);
            }
            break;

          case 'cfg':
          case 'guidance':
            if (argStr && !isNaN(Number(argStr))) {
              this.guidance = Math.max(0.1, Math.min(20.0, Number(argStr)));
              console.log(`${C.brightGreen}✔ CFG guidance set to ${this.guidance}${C.reset}\n`);
            } else {
              console.log(`${C.yellow}Usage: /cfg <1.0-20.0> (Current: ${this.guidance})${C.reset}\n`);
            }
            break;

          case 'lora':
            if (argStr) {
              if (argStr.toLowerCase() === 'off' || argStr.toLowerCase() === 'none') {
                this.loraStrength = null;
                console.log(`${C.yellow}LoRA disabled.${C.reset}\n`);
              } else if (!isNaN(Number(argStr))) {
                this.loraStrength = Number(argStr);
                console.log(`${C.brightGreen}✔ LoRA strength set to ${this.loraStrength}${C.reset}\n`);
              }
            } else {
              console.log(`${C.yellow}Usage: /lora <0.0-1.5|off> (Current: ${this.loraStrength ?? 'none'})${C.reset}\n`);
            }
            break;

          case 'open':
            if (this.lastImagePath && fs.existsSync(this.lastImagePath)) {
              console.log(`${C.cyan}Opening ${this.lastImagePath}...${C.reset}\n`);
              spawn('open', [this.lastImagePath]);
            } else {
              console.log(`${C.yellow}No image generated yet in this session.${C.reset}\n`);
            }
            break;

          case 'gpu': {
            const gpu = await this.getGpuInfo();
            if (gpu) {
              console.log(`\n${C.bold}NVIDIA GB10 GPU Status:${C.reset}`);
              console.log(`  Name:        ${gpu.name}`);
              console.log(`  VRAM:        ${(gpu.vramUsedMb / 1024).toFixed(2)} GB / ${(gpu.vramTotalMb / 1024).toFixed(0)} GB (${((gpu.vramUsedMb / gpu.vramTotalMb) * 100).toFixed(1)}%)`);
              console.log(`  Utilization: ${gpu.gpuUtil}%`);
              console.log(`  Temperature: ${gpu.tempC}°C\n`);
            } else {
              console.log(`${C.red}Failed to query GPU info via SSH.${C.reset}\n`);
            }
            break;
          }

          case 'status': {
            const probe = await this.probeEndpoint(this.connectedHost, this.imagePort);
            const prog = await this.getBridgeProgress();
            console.log(`\n${C.bold}DGX Spark Image Bridge Health:${C.reset}`);
            console.log(`  Endpoint (:7860): ${probe.ok ? C.green + '✔ ONLINE' : C.red + '❌ OFFLINE'}${C.reset}`);
            console.log(`  Bridge State:     ${prog ? prog.status : 'unknown'}\n`);
            break;
          }

          case 'c':
          case 'clear':
            await this.printBanner();
            break;

          case 'help':
          case '?':
            console.log(`\n${C.bold}Available Studio Commands:${C.reset}`);
            console.log(`  ${C.cyan}/m, /model [num|name]${C.reset}   List or switch image generators`);
            console.log(`  ${C.cyan}/size [WxH]${C.reset}             Select preset or custom resolution`);
            console.log(`  ${C.cyan}/steps <n>${C.reset}              Adjust sampling step count`);
            console.log(`  ${C.cyan}/cfg <n>${C.reset}                Adjust prompt guidance scale`);
            console.log(`  ${C.cyan}/lora <strength|off>${C.reset}   Set uncensoring LoRA strength`);
            console.log(`  ${C.cyan}/open${C.reset}                   Open last generated image in macOS Preview`);
            console.log(`  ${C.cyan}/gpu${C.reset}                    Inspect NVIDIA GB10 VRAM & load`);
            console.log(`  ${C.cyan}/status${C.reset}                 Check bridge health & queue progress`);
            console.log(`  ${C.cyan}/c, /clear${C.reset}              Clear screen and redisplay banner`);
            console.log(`  ${C.cyan}/exit, /quit${C.reset}            Exit terminal session\n`);
            break;

          default:
            console.log(`${C.red}Unknown command: /${cmd}. Type /help for options.${C.reset}\n`);
            break;
        }
        continue;
      }

      // Generate Image
      await this.generate(inputTrimmed);
    }
  }

  cleanup() {
    if (this.tunnelProcess) {
      try {
        this.tunnelProcess.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }
}

// CLI Execution
const terminal = new SparkImageTerminal();
terminal.run().catch((err) => {
  console.error(`Fatal error: ${err.message}`);
  process.exit(1);
});
