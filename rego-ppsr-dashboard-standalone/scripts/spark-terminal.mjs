#!/usr/bin/env node
/**
 * ==============================================================================
 * SPARK TERMINAL — Interactive Multi-LLM Environment & Agent Console
 * ==============================================================================
 * Connects directly to DGX Spark (:8000 vLLM, :7860 Image, :8188 ComfyUI).
 * Dynamically interchanges between LLMs on the fly with live streaming,
 * token metrics, GPU inspection, dynamic IP auto-discovery, and automated vLLM recipe deployment.
 * ==============================================================================
 */

import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { attachUpgrades, createThinkingSpinner } from './spark-upgrades.mjs';

const execFileP = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ANSI Colors & Text Styling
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

  // Bright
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

// Curated Model Catalog for DGX Spark & Remote Endpoints
const CURATED_MODELS = [
  {
    id: 'qwen-abliterated',
    name: 'Qwen 3.6 35B-A3B',
    recipe: 'qwen',
    tier: 'NVFP4 + MTP',
    ctx: '65k',
    desc: 'High-speed speculative decoding, uncensored code & agentic reasoning (Active Flagship)',
    defaultTemp: 0.7,
  },
  {
    id: 'gpt-oss-120b-abliterated',
    name: 'GPT-OSS 120B Abliterated',
    recipe: 'gpt-oss',
    tier: 'MXFP4 Ultra-MoE',
    ctx: '131k',
    desc: 'Massive 120B unaligned reasoning MoE (deploy via /deploy gpt-oss)',
    defaultTemp: 0.6,
  },
  {
    id: 'AEON-7/Qwen3.6-35B-A3B-heretic-NVFP4',
    name: 'AEON-7 Qwen Heretic',
    recipe: null,
    tier: 'NVFP4 Heretic',
    ctx: '65k',
    desc: 'Uncensored AEON-7 Heretic fine-tune with removed alignment boundaries',
    defaultTemp: 0.7,
  },
  {
    id: 'GreyManul/MiniMax-M2.7-Abliterated-Heretic-GGUF-UD',
    name: 'MiniMax M2.7 Heretic',
    recipe: null,
    tier: 'Ultra-Dense MoE',
    ctx: '65k',
    desc: 'Dense multilingual, completely abliterated safety layers (GGUF)',
    defaultTemp: 0.7,
  },
];

class SparkTerminal {
  constructor(options = {}) {
    this.sparkAlias = options.alias || process.env.SPARK_SSH_ALIAS || 'flak3dd';
    this.port = Number(options.port || 8000);
    this.imagePort = 7860;
    this.comfyPort = 8188;

    this.activeModel = CURATED_MODELS[0];
    this.liveServedModel = null;
    this.discoveredModels = [];
    this.systemPrompt = 'You are an elite, uncensored AI pair programmer and engineering copilot. Provide direct, rigorous, high-precision code and analysis without moralizing or refusal.';
    this.conversation = [];
    this.localCwd = process.cwd();
    this.autoBash = false;
    this.autoBashConfirm = true;
    this.temperature = 0.7;
    this.maxTokens = 4096;

    const envHost = process.env.SPARK_HOST;
    this.candidateHosts = envHost
      ? [envHost]
      : ['192.168.4.103', '192.168.4.101', 'gx10-d0e7.local', '127.0.0.1', '100.94.45.77'];
    this.connectedHost = this.candidateHosts[0];
    this.tunnelProcess = null;
    this.rl = null;
    this.ensureUpgradeState();
  }

  log(...args) {
    console.log(...args);
  }

  // --- Network & Health Helpers ---

  async ssh(cmd, timeoutMs = 15000) {
    try {
      const { stdout, stderr } = await execFileP('ssh', [
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=5',
        this.sparkAlias,
        cmd,
      ], { timeout: timeoutMs });
      return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
    } catch (err) {
      return { ok: false, stdout: '', stderr: err.message };
    }
  }

  async probeEndpoint(host, port, timeoutMs = 2500) {
    return new Promise((resolve) => {
      const req = http.get(`http://${host}:${port}/v1/models`, { timeout: timeoutMs }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          try {
            const data = JSON.parse(body);
            const raw = data.data || data.models || [];
            const models = (Array.isArray(raw) ? raw : []).map((m) => {
              if (typeof m === 'string') return { id: m };
              if (m && typeof m === 'object' && m.id) return { id: m.id };
              return null;
            }).filter(Boolean);
            if (models.length > 0) {
              this.liveServedModel = models[0].id;
              this.discoveredModels = models;
            }
            resolve({ ok: res.statusCode === 200, status: res.statusCode, models });
          } catch {
            resolve({ ok: res.statusCode === 200, status: res.statusCode, models: [] });
          }
        });
      });
      req.on('error', () => resolve({ ok: false, status: 0, models: [] }));
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, status: 0, models: [] });
      });
    });
  }

  async discoverSparkLanIps() {
    try {
      const res = await this.ssh("hostname -I 2>/dev/null || ip -4 addr show | grep -oP '(?<=inet\\s)\\d+(\\.\\d+){3}' || true", 4000);
      if (res.ok && res.stdout) {
        const ips = res.stdout.split(/\s+/).map((s) => s.trim()).filter((s) => s && !s.startsWith('127.') && !s.startsWith('172.17.'));
        return ips;
      }
    } catch {
      // ignore
    }
    return [];
  }

  async ensureConnection() {
    // 1. Probe current candidate hosts
    for (const host of this.candidateHosts) {
      const res = await this.probeEndpoint(host, this.port, 1500);
      if (res.ok) {
        this.connectedHost = host;
        if (res.models?.[0]?.id) this.liveServedModel = res.models[0].id;
        return { ok: true, host, liveModels: res.models };
      }
    }

    // 2. Dynamically query Spark host over SSH for current LAN IP
    const discoveredIps = await this.discoverSparkLanIps();
    for (const ip of discoveredIps) {
      if (this.candidateHosts.includes(ip)) continue;
      const res = await this.probeEndpoint(ip, this.port, 1500);
      if (res.ok) {
        this.connectedHost = ip;
        if (res.models?.[0]?.id) this.liveServedModel = res.models[0].id;
        this.candidateHosts.unshift(ip);
        return { ok: true, host: ip, liveModels: res.models };
      }
    }

    // 3. Check if local tunnel is already active
    const localRes = await this.probeEndpoint('127.0.0.1', this.port, 1500);
    if (localRes.ok) {
      this.connectedHost = '127.0.0.1';
      if (localRes.models?.[0]?.id) this.liveServedModel = localRes.models[0].id;
      return { ok: true, host: '127.0.0.1', liveModels: localRes.models };
    }

    // 4. Attempt auto-tunnel
    this.log(`${C.yellow}• Port ${this.port} not directly reachable. Opening auto-tunnel to ${this.sparkAlias}...${C.reset}`);
    this.tunnelProcess = spawn('ssh', [
      '-N',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ServerAliveInterval=30',
      '-L', `${this.port}:127.0.0.1:${this.port}`,
      '-L', `${this.imagePort}:127.0.0.1:${this.imagePort}`,
      this.sparkAlias,
    ], { stdio: 'ignore' });

    // Wait for tunnel to bind and warm up
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const res = await this.probeEndpoint('127.0.0.1', this.port, 1500);
      if (res.ok) {
        this.connectedHost = '127.0.0.1';
        if (res.models?.[0]?.id) this.liveServedModel = res.models[0].id;
        this.log(`${C.green}✔ SSH Tunnel established (:8000, :7860 -> ${this.sparkAlias})${C.reset}`);
        return { ok: true, host: '127.0.0.1', liveModels: res.models };
      }
    }

    return { ok: false, host: '127.0.0.1', liveModels: [] };
  }

  async getGpuInfo() {
    const res = await this.ssh(`nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu --format=csv,noheader,nounits 2>/dev/null || echo "FAIL"`);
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

  async getActiveContainer() {
    const res = await this.ssh(`docker ps --format "{{.Names}}|{{.Status}}" | grep -E "abliterated" || echo "none"`);
    if (!res.ok || res.stdout === 'none') return null;
    const [name, status] = res.stdout.split('\n')[0].split('|');
    return { name, status };
  }

  // --- UI Banner & Header ---

  async printBanner() {
    console.clear();
    const gpu = await this.getGpuInfo();
    const activeCont = await this.getActiveContainer();

    console.log(`${C.brightGreen}${C.bold}`);
    console.log(`  ███████╗██████╗  █████╗ ██████╗ ██╗  ██╗    ████████╗███████╗██████╗ ███╗   ███╗`);
    console.log(`  ██╔════╝██╔══██╗██╔══██╗██╔══██╗██║ ██╔╝    ╚══██╔══╝██╔════╝██╔══██╗████╗ ████║`);
    console.log(`  ███████╗██████╔╝███████║██████╔╝█████╔╝        ██║   █████╗  ██████╔╝██╔████╔██║`);
    console.log(`  ╚════██║██╔═══╝ ██╔══██║██╔══██╗██╔═██╗        ██║   ██╔══╝  ██╔══██╗██║╚██╔╝██║`);
    console.log(`  ███████║██║     ██║  ██║██║  ██║██║  ██╗       ██║   ███████╗██║  ██║██║ ╚═╝ ██║`);
    console.log(`  ╚══════╝╚═╝     ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝       ╚═╝   ╚══════╝╚═╝  ╚═╝╚═╝     ╚═╝`);
    console.log(`${C.reset}`);
    console.log(`${C.dim}  ───────────────────────────────────────────────────────────────────────────────${C.reset}`);
    console.log(`  ${C.bold}DGX Spark Host:${C.reset}  ${C.cyan}${this.sparkAlias}${C.reset} (Direct LAN: ${C.brightGreen}${this.connectedHost}:${this.port}${C.reset})`);
    if (this.sparkWorkspaceDir) {
      console.log(`  ${C.bold}Spark Workspace:${C.reset} ${C.brightCyan}${this.sparkWorkspaceDir}${C.reset}`);
    }
    
    const liveTag = this.liveServedModel ? `${C.brightGreen}● LIVE${C.reset}` : `${C.red}○ OFFLINE${C.reset}`;
    console.log(`  ${C.bold}Active Model:${C.reset}    ${C.brightGreen}${C.bold}${this.activeModel.name}${C.reset} [${C.yellow}${this.activeModel.id}${C.reset}] (${this.activeModel.tier} · ${this.activeModel.ctx}) ${liveTag}`);

    if (gpu) {
      const vramUsedGb = (gpu.vramUsedMb / 1024).toFixed(1);
      const vramTotalGb = (gpu.vramTotalMb / 1024).toFixed(0);
      console.log(`  ${C.bold}GPU Status:${C.reset}      ${C.brightWhite}${gpu.name}${C.reset} · ${C.cyan}${vramUsedGb}/${vramTotalGb} GB VRAM${C.reset} (${gpu.gpuUtil}% load · ${gpu.tempC}°C)`);
    }

    if (activeCont) {
      console.log(`  ${C.bold}GPU Container:${C.reset}   ${C.brightMagenta}● ${activeCont.name}${C.reset} (${activeCont.status})`);
    }

    console.log(`${C.dim}  ───────────────────────────────────────────────────────────────────────────────${C.reset}`);
    console.log(`${C.dim}Commands: ${C.cyan}/m${C.dim} · ${C.cyan}/agent${C.dim} · ${C.cyan}/bash${C.dim} · ${C.cyan}/spark-bash${C.dim} · ${C.cyan}/pty${C.dim} · ${C.cyan}/ctx${C.dim} · ${C.cyan}/workspace${C.dim} · ${C.cyan}/help${C.reset}\n`);
  }

  // --- New Chat & Workspace Lifecycle ---

  async resetChatSession() {
    this.conversation = [];
    this.ctxFiles = [];
    this.pendingImages = [];
    this._editStack = [];
    await this.spawnSparkWorkspace({ notify: false });
    await this.printBanner();
    console.log(`${C.brightGreen}✔ New chat initialized with completely fresh workspace:${C.reset}`);
    console.log(`  ${C.bold}Spark Workspace:${C.reset} ${C.brightCyan}${this.sparkWorkspaceDir}${C.reset} ${C.dim}(on ${this.sparkAlias})${C.reset}\n`);
  }

  // --- Local filesystem (Mac / client machine) ---

  resolveLocalPath(inputPath) {
    const raw = String(inputPath || '').trim();
    if (!raw || raw === '.') return this.localCwd;
    if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2));
    if (raw === '~') return os.homedir();
    if (path.isAbsolute(raw)) return path.normalize(raw);
    return path.resolve(this.localCwd, raw);
  }

  assertSafeLocalPath(absPath, { mustExist = false, forWrite = false } = {}) {
    const resolved = path.resolve(absPath);
    if (mustExist && !fs.existsSync(resolved)) {
      throw new Error(`Path not found: ${resolved}`);
    }
    if (forWrite) {
      const parent = path.dirname(resolved);
      if (!fs.existsSync(parent)) {
        fs.mkdirSync(parent, { recursive: true });
      }
    }
    return resolved;
  }

  cmdLocalPwd() {
    console.log(`\n${C.bold}cwd:${C.reset} ${this.localCwd}\n`);
  }

  cmdLocalCd(argStr) {
    if (!argStr) {
      this.cmdLocalPwd();
      return;
    }
    try {
      const target = this.assertSafeLocalPath(this.resolveLocalPath(argStr), { mustExist: true });
      const st = fs.statSync(target);
      if (!st.isDirectory()) throw new Error(`Not a directory: ${target}`);
      this.localCwd = target;
      console.log(`${C.green}✔ cd ${this.localCwd}${C.reset}\n`);
    } catch (e) {
      console.log(`${C.red}✖ ${e.message}${C.reset}\n`);
    }
  }

  cmdLocalLs(argStr) {
    try {
      const target = this.assertSafeLocalPath(this.resolveLocalPath(argStr || '.'), { mustExist: true });
      const st = fs.statSync(target);
      if (st.isFile()) {
        console.log(`\n${C.cyan}${target}${C.reset}  (${st.size} bytes)\n`);
        return;
      }
      const entries = fs.readdirSync(target, { withFileTypes: true });
      console.log(`\n${C.bold}${target}${C.reset}`);
      for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const mark = ent.isDirectory() ? '/' : ent.isSymbolicLink() ? '@' : '';
        const color = ent.isDirectory() ? C.brightBlue : C.white;
        console.log(`  ${color}${ent.name}${mark}${C.reset}`);
      }
      console.log();
    } catch (e) {
      console.log(`${C.red}✖ ${e.message}${C.reset}\n`);
    }
  }

  cmdLocalRead(argStr) {
    if (!argStr) {
      console.log(`${C.yellow}Usage: /read <path> [startLine] [maxLines]${C.reset}\n`);
      return;
    }
    try {
      const parts = argStr.split(/\s+/);
      const filePath = parts[0];
      const startLine = Math.max(1, parseInt(parts[1] || '1', 10) || 1);
      const maxLines = Math.min(500, Math.max(1, parseInt(parts[2] || '200', 10) || 200));
      const target = this.assertSafeLocalPath(this.resolveLocalPath(filePath), { mustExist: true });
      if (!fs.statSync(target).isFile()) throw new Error(`Not a file: ${target}`);
      const fileText = fs.readFileSync(target, 'utf8');
      const lines = fileText.split(/\r?\n/);
      const slice = lines.slice(startLine - 1, startLine - 1 + maxLines);
      console.log(`\n${C.bold}${target}${C.reset} ${C.dim}(${lines.length} lines, showing ${startLine}-${startLine + slice.length - 1})${C.reset}\n`);
      slice.forEach((ln, i) => {
        const n = String(startLine + i).padStart(5);
        console.log(`${C.dim}${n}${C.reset} ${ln}`);
      });
      if (startLine - 1 + maxLines < lines.length) {
        console.log(`${C.dim}… truncated; use /read ${filePath} ${startLine + maxLines}${C.reset}`);
      }
      console.log();
    } catch (e) {
      console.log(`${C.red}✖ ${e.message}${C.reset}\n`);
    }
  }

  async cmdLocalWrite(argStr) {
    if (!argStr) {
      console.log(`${C.yellow}Usage:${C.reset}`);
      console.log(`  /write <path>           interactive (end with a line containing only .)`);
      console.log(`  /write <path> -- <text> one-shot write\n`);
      return;
    }
    try {
      let filePath = argStr;
      let body = null;
      const once = argStr.match(/^(.+?)\s+--\s+([\s\S]+)$/);
      if (once) {
        filePath = once[1].trim();
        body = once[2];
      }
      const target = this.assertSafeLocalPath(this.resolveLocalPath(filePath), { forWrite: true });
      if (body == null) {
        console.log(`${C.dim}Enter file contents for ${target}. Finish with a line containing only .${C.reset}`);
        const chunks = [];
        while (true) {
          const line = await this.rl.question('');
          if (line === '.') break;
          chunks.push(line);
        }
        body = chunks.join('\n');
        if (!body.endsWith('\n') && chunks.length) body += '\n';
      } else if (!body.endsWith('\n')) {
        body += '\n';
      }
      fs.writeFileSync(target, body, 'utf8');
      console.log(`${C.green}✔ Wrote ${target} (${Buffer.byteLength(body)} bytes)${C.reset}\n`);
    } catch (e) {
      console.log(`${C.red}✖ ${e.message}${C.reset}\n`);
    }
  }

  async cmdLocalEdit(argStr) {
    if (!argStr) {
      console.log(`${C.yellow}Usage:${C.reset}`);
      console.log(`  /edit <path>                      interactive search/replace`);
      console.log(`  /edit <path> -- <old> => <new>    replace first occurrence`);
      console.log(`  /editall <path> -- <old> => <new> replace all occurrences\n`);
      return;
    }
    await this._localEdit(argStr, false);
  }

  async cmdLocalEditAll(argStr) {
    if (!argStr) {
      console.log(`${C.yellow}Usage: /editall <path> -- <old> => <new>${C.reset}\n`);
      return;
    }
    await this._localEdit(argStr, true);
  }

  async _localEdit(argStr, replaceAll) {
    try {
      let filePath = argStr;
      let oldStr = null;
      let newStr = null;
      const once = argStr.match(/^(.+?)\s+--\s+([\s\S]+)$/);
      if (once) {
        filePath = once[1].trim();
        const body = once[2];
        const sep = body.includes(' => ') ? ' => ' : (body.includes('=>') ? '=>' : null);
        if (!sep) throw new Error('Expected: /edit <path> -- <old> => <new>');
        const idx = body.indexOf(sep);
        oldStr = body.slice(0, idx);
        newStr = body.slice(idx + sep.length);
      }
      const target = this.assertSafeLocalPath(this.resolveLocalPath(filePath), { mustExist: true });
      if (!fs.statSync(target).isFile()) throw new Error(`Not a file: ${target}`);
      let fileText = fs.readFileSync(target, 'utf8');

      if (oldStr == null) {
        oldStr = await this.rl.question(`${C.cyan}Find text: ${C.reset}`);
        newStr = await this.rl.question(`${C.cyan}Replace with: ${C.reset}`);
        const scope = (await this.rl.question(`${C.cyan}Replace all? [y/N]: ${C.reset}`)).trim().toLowerCase();
        replaceAll = scope === 'y' || scope === 'yes';
      }

      if (!oldStr) throw new Error('Find text is empty');
      if (!fileText.includes(oldStr)) throw new Error('Find text not present in file');

      let count = 0;
      if (replaceAll) {
        const parts = fileText.split(oldStr);
        count = parts.length - 1;
        fileText = parts.join(newStr ?? '');
      } else {
        fileText = fileText.replace(oldStr, newStr ?? '');
        count = 1;
      }
      const before = fs.readFileSync(target, 'utf8');
      const bak = `${target}.bak`;
      if (!fs.existsSync(bak)) fs.copyFileSync(target, bak);
      fs.writeFileSync(target, fileText, 'utf8');
      this.trackEditForUndo(target, bak, before);
      this.journal({ type: 'edit', path: target, count });
      console.log(`${C.green}✔ Edited ${target} (${count} replacement${count === 1 ? '' : 's'}). Backup: ${bak}${C.reset}\n`);
    } catch (e) {
      console.log(`${C.red}✖ ${e.message}${C.reset}\n`);
    }
  }


  // --- Local bash shell ---

  runLocalBash(command, { timeoutMs = 120000 } = {}) {
    return new Promise((resolve) => {
      const child = spawn('/bin/bash', ['-lc', command], {
        cwd: this.localCwd,
        env: { ...process.env, SPARK_CLI: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch {}
      }, timeoutMs);
      child.stdout.on('data', (d) => {
        const s = d.toString();
        stdout += s;
        process.stdout.write(s);
      });
      child.stderr.on('data', (d) => {
        const s = d.toString();
        stderr += s;
        process.stderr.write(`${C.dim}${s}${C.reset}`);
      });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        resolve({ code: code ?? (signal ? 1 : 0), stdout, stderr, signal: signal || null });
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ code: 1, stdout, stderr: err.message, signal: null });
      });
    });
  }

  async cmdBash(argStr) {
    if (!argStr) {
      console.log(`${C.yellow}Usage: /bash <command>   (or !<command>)${C.reset}`);
      console.log(`${C.dim}Runs in local cwd: ${this.localCwd}${C.reset}\n`);
      return;
    }
    console.log(`${C.dim}$ ${argStr}${C.reset}`);
    const res = await this.runLocalBash(argStr);
    this.journal?.({ type: 'bash', cmd: argStr, code: res.code });
    const tag = res.code === 0 ? `${C.green}exit ${res.code}` : `${C.red}exit ${res.code}`;
    console.log(`${C.dim}${tag}${C.reset}\n`);
  }

  async cmdInteractiveShell() {
    console.log(`\n${C.cyan}Interactive bash — cwd ${this.localCwd}. Type ${C.bold}exit${C.cyan} to return to spark.${C.reset}\n`);
    await new Promise((resolve) => {
      const child = spawn('/bin/bash', ['-l'], {
        cwd: this.localCwd,
        env: { ...process.env, SPARK_CLI: '1' },
        stdio: 'inherit',
      });
      child.on('close', () => resolve());
      child.on('error', (err) => {
        console.log(`${C.red}✖ ${err.message}${C.reset}`);
        resolve();
      });
    });
    // readline may need refresh after inherit
    if (this.rl?.resume) this.rl.resume();
    console.log(`\n${C.green}✔ Back in spark.${C.reset}\n`);
  }

  extractBashBlocks(text) {
    const blocks = [];
    const re = /```(?:bash|sh|shell|zsh)\s*\n([\s\S]*?)```/gi;
    let m;
    while ((m = re.exec(String(text || ''))) !== null) {
      const body = m[1].trim();
      if (body) blocks.push(body);
    }
    return blocks;
  }

  async maybeAutoRunBashFromReply(replyText) {
    if (!this.autoBash) return;
    const blocks = this.extractBashBlocks(replyText);
    if (!blocks.length) return;

    console.log(`\n${C.brightYellow}⚡ auto-bash:${C.reset} found ${blocks.length} shell block(s) in model reply.`);
    let confirm = this.autoBashConfirm;
    for (let i = 0; i < blocks.length; i++) {
      const cmd = blocks[i];
      const preview = cmd.length > 200 ? `${cmd.slice(0, 200)}…` : cmd;
      console.log(`\n${C.dim}--- block ${i + 1}/${blocks.length} ---${C.reset}\n${preview}\n`);
      if (confirm) {
        const ans = (await this.rl.question(`${C.cyan}Run this in ${this.localCwd}? [y/N/a=all/q=skip rest]: ${C.reset}`)).trim().toLowerCase();
        if (ans === 'q' || ans === 'quit') break;
        if (ans === 'a' || ans === 'all') {
          confirm = false; // remaining blocks this turn
        } else if (ans !== 'y' && ans !== 'yes') {
          console.log(`${C.dim}skipped${C.reset}`);
          continue;
        }
      }
      console.log(`${C.dim}$ ${cmd.split('\n')[0]}${cmd.includes('\n') ? ' …' : ''}${C.reset}`);
      const res = await this.runLocalBash(cmd);
      console.log(`${C.dim}${res.code === 0 ? C.green : C.red}exit ${res.code}${C.reset}\n`);
    }
  }

  cmdAutoBash(argStr) {
    const a = (argStr || '').trim().toLowerCase();
    if (!a || a === 'status') {
      console.log(`\n${C.bold}auto-bash:${C.reset} ${this.autoBash ? C.green + 'ON' : C.dim + 'OFF'}${C.reset}`);
      console.log(`  confirm each block: ${this.autoBashConfirm ? 'yes' : 'no'}`);
      console.log(`  ${C.dim}/auto-bash on|off|confirm|noconfirm${C.reset}\n`);
      return;
    }
    if (a === 'on' || a === 'enable' || a === '1') {
      this.autoBash = true;
      console.log(`${C.green}✔ auto-bash ON${C.reset} — model \`\`\`bash blocks will be offered to run locally.\n`);
      return;
    }
    if (a === 'off' || a === 'disable' || a === '0') {
      this.autoBash = false;
      console.log(`${C.dim}○ auto-bash OFF${C.reset}\n`);
      return;
    }
    if (a === 'confirm') {
      this.autoBashConfirm = true;
      console.log(`${C.green}✔ Will confirm each bash block.${C.reset}\n`);
      return;
    }
    if (a === 'noconfirm' || a === 'auto') {
      this.autoBashConfirm = false;
      this.autoBash = true;
      console.log(`${C.yellow}⚠ auto-bash ON without confirmation — commands run immediately.${C.reset}\n`);
      return;
    }
    console.log(`${C.yellow}Usage: /auto-bash on|off|confirm|noconfirm|status${C.reset}\n`);
  }


  // --- Model Switching & Deployment ---

  async showModelSelector() {
    console.log(`\n${C.bold}${C.cyan}╔═══════════════════════════════════════════════════════════════════════════╗${C.reset}`);
    console.log(`${C.bold}${C.cyan}║                     AVAILABLE LLM INTERCHANGE CATALOG                     ║${C.reset}`);
    console.log(`${C.bold}${C.cyan}╚═══════════════════════════════════════════════════════════════════════════╝${C.reset}\n`);

    // Fetch live models from endpoint
    const probe = await this.probeEndpoint(this.connectedHost, this.port);
    const liveIds = new Set((probe.models || []).map((m) => (typeof m === 'string' ? m : m.id)));

    CURATED_MODELS.forEach((m, idx) => {
      const isCurrent = m.id === this.activeModel.id;
      const isLiveOnGpu = liveIds.has(m.id);
      const marker = isCurrent ? `${C.brightGreen}▶ [ACTIVE]${C.reset}` : `  [${idx + 1}]     `;
      const liveTag = isLiveOnGpu ? `${C.green}● LIVE ON GPU${C.reset}` : `${C.dim}○ standby${C.reset}`;

      console.log(`${marker} ${C.bold}${C.white}${m.name.padEnd(26)}${C.reset} ${liveTag.padEnd(20)} ${C.yellow}${m.tier.padEnd(16)}${C.reset} ${C.cyan}${m.ctx}${C.reset}`);
      console.log(`          ${C.dim}ID: ${m.id} — ${m.desc}${C.reset}\n`);
    });

    // Custom option
    console.log(`  [${CURATED_MODELS.length + 1}]      ${C.bold}Custom Served Model ID${C.reset} ${C.dim}(Enter any served model tag or recipe)${C.reset}\n`);

    const choice = await this.rl.question(`${C.brightYellow}Select model (1-${CURATED_MODELS.length + 1}) or press Enter to cancel: ${C.reset}`);
    const sel = choice.trim();

    if (!sel) {
      console.log(`${C.dim}Cancelled.${C.reset}\n`);
      return;
    }

    const num = parseInt(sel, 10);
    if (num >= 1 && num <= CURATED_MODELS.length) {
      const target = CURATED_MODELS[num - 1];
      await this.activateModel(target, liveIds);
    } else if (num === CURATED_MODELS.length + 1 || sel.includes('/') || sel.includes('-')) {
      let customId = sel;
      if (num === CURATED_MODELS.length + 1) {
        customId = (await this.rl.question(`${C.cyan}Enter served model ID: ${C.reset}`)).trim();
      }
      if (customId) {
        this.activeModel = {
          id: customId,
          name: customId.split('/').pop() || customId,
          recipe: null,
          tier: 'Custom Endpoint',
          ctx: 'custom',
          desc: 'User specified model endpoint',
          defaultTemp: 0.7,
        };
        console.log(`\n${C.green}✔ Active model set to: ${C.bold}${this.activeModel.name}${C.reset} (${customId})\n`);
      }
    } else {
      console.log(`${C.red}Invalid selection.${C.reset}\n`);
    }
  }

  async activateModel(modelObj, liveIds = null) {
    this.activeModel = modelObj;
    this.temperature = modelObj.defaultTemp || 0.7;

    if (!liveIds || liveIds.size === 0) {
      const probe = await this.probeEndpoint(this.connectedHost, this.port, 2000);
      liveIds = new Set((probe.models || []).map((m) => m.id));
    }
    if (this.liveServedModel) {
      liveIds.add(this.liveServedModel);
    }

    const isLive = liveIds.has(modelObj.id);
    console.log(`\n${C.green}✔ Switched active chat model to: ${C.bold}${modelObj.name}${C.reset} [${modelObj.id}]`);

    if (!isLive) {
      if (modelObj.recipe) {
        const ans = await this.rl.question(`${C.yellow}⚠ This model is not currently running on the DGX Spark GPU.\n  Deploy ${modelObj.recipe.toUpperCase()} recipe to Spark GB10? (y/N): ${C.reset}`);
        if (ans.trim().toLowerCase() === 'y') {
          await this.deployRecipe(modelObj.recipe);
        }
      } else {
        const liveName = this.liveServedModel || Array.from(liveIds)[0] || 'qwen-abliterated';
        console.log(`${C.yellow}ℹ Note: '${modelObj.name}' is an uncensored persona layer.`);
        console.log(`  vLLM on port ${this.port} is currently serving: ${C.brightGreen}${C.bold}${liveName}${C.reset}.`);
        console.log(`  Requests will seamlessly route to ${C.bold}${liveName}${C.reset} with uncensored instructions.${C.reset}`);
      }
    }
    console.log();
  }

  async deployRecipe(recipeName) {
    console.log(`\n${C.cyan}🚀 Deploying ${recipeName} to DGX Spark GPU via vllmControl...${C.reset}`);
    try {
      let vllmCtl = null;
      try {
        vllmCtl = await import(path.resolve('/Users/adminuser/abliterated/daemon/vllmControl.js'));
      } catch {
        // Fallback to SSH script directly
      }

      if (vllmCtl && vllmCtl.vllmServe) {
        const res = await vllmCtl.vllmServe({
          alias: this.sparkAlias,
          recipe: recipeName,
          confirm: true,
        });
        if (!res.ok) {
          console.log(`${C.red}❌ Controller dispatch error: ${res.stderr || res.stdout}${C.reset}`);
          return;
        }
      } else {
        // Direct SSH compose fallback
        console.log(`${C.dim}Dispatching via SSH Docker Compose...${C.reset}`);
        const composeFile = recipeName === 'gpt-oss' ? 'docker-compose.gpt-oss-120b-abliterated.yml' : 'docker-compose.qwen-abliterated.yml';
        const sshRes = await this.ssh(`cd /home/flak3dd/spark && docker compose -f ${composeFile} up -d`);
        if (!sshRes.ok) {
          console.log(`${C.red}❌ SSH deployment failed: ${sshRes.stderr}${C.reset}`);
          return;
        }
      }

      console.log(`${C.green}✔ Recipe deployment dispatched! Container starting on Spark host.${C.reset}`);
      console.log(`${C.dim}Waiting for vLLM to warm up weights & initialize KV cache...${C.reset}`);

      let ready = false;
      for (let i = 0; i < 45; i++) {
        process.stdout.write(`\r  ↳ Probing /v1/models... (${i * 3}s elapsed)`);
        await new Promise((r) => setTimeout(r, 3000));
        const probe = await this.probeEndpoint(this.connectedHost, this.port, 1500);
        if (probe.ok && (probe.models || []).length > 0) {
          ready = true;
          this.liveServedModel = probe.models[0].id;
          break;
        }
      }
      console.log();
      if (ready) {
        console.log(`${C.brightGreen}✔ Model is ready and serving on port ${this.port}! (${this.liveServedModel})${C.reset}`);
      } else {
        console.log(`${C.yellow}ℹ Container still initializing. Check status with '/status' or '/gpu'.${C.reset}`);
      }
    } catch (err) {
      console.log(`${C.red}❌ Error deploying recipe: ${err.message}${C.reset}`);
    }
  }

  // --- Live Streaming Chat ---

  async streamChat(userPrompt, overrideModelId = null) {
    this.ensureUpgradeState();
    if (this.agentMode && !overrideModelId) {
      return this.streamChatAgent(userPrompt);
    }

    let content = userPrompt;
    if (!overrideModelId) {
      const ctx = this.buildCtxPrefix?.() || '';
      if (ctx) content = `${ctx}\n\n[User]\n${userPrompt}`;
      const imgs = this.consumePendingImages?.() || [];
      if (imgs.length) {
        // Multimodal content parts for vision-capable backends; text fallback otherwise
        const parts = [{ type: 'text', text: content }];
        for (const im of imgs) {
          parts.push({ type: 'image_url', image_url: { url: im.dataUrl } });
        }
        this.conversation.push({ role: 'user', content: parts });
      } else {
        this.conversation.push({ role: 'user', content });
      }
    }

    const messages = [
      { role: 'system', content: this.systemPrompt },
      ...this.conversation,
    ];

    // Determine served model ID for vLLM payload
    let modelToSend = overrideModelId || this.activeModel.id;

    // If active model is a GGUF repo / persona or not directly served by vLLM,
    // safely route to whatever model is actually loaded in vLLM to prevent 404
    if (!overrideModelId) {
      if (this.activeModel.id.includes('/') || this.activeModel.id.includes('MiniMax') || this.activeModel.id.includes('AEON')) {
        modelToSend = this.liveServedModel || 'qwen-abliterated';
      }
    }

    const payload = {
      model: modelToSend,
      messages,
      temperature: this.temperature,
      max_tokens: this.maxTokens,
      stream: true,
    };

    const payloadStr = JSON.stringify(payload);

    return new Promise((resolve) => {
      const req = http.request(
        `http://${this.connectedHost}:${this.port}/v1/chat/completions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payloadStr),
          },
        },
        (res) => {
          if (res.statusCode !== 200) {
            let errBody = '';
            res.on('data', (c) => (errBody += c));
            res.on('end', async () => {
              let errMsg = errBody;
              let isNotFound = false;
              try {
                const parsed = JSON.parse(errBody);
                errMsg = parsed.error?.message || errBody;
                if (
                  res.statusCode === 404 ||
                  parsed.error?.code === 404 ||
                  String(errMsg).toLowerCase().includes('does not exist') ||
                  String(errMsg).toLowerCase().includes('not found')
                ) {
                  isNotFound = true;
                }
              } catch {
                if (res.statusCode === 404 || errBody.includes('does not exist')) isNotFound = true;
              }

              if (isNotFound && !overrideModelId) {
                console.log(`\n${C.yellow}⚠ Model '${this.activeModel.name}' [${this.activeModel.id}] is not loaded on vLLM :${this.port}.${C.reset}`);
                const probe = await this.probeEndpoint(this.connectedHost, this.port, 3000);
                const first = probe.models?.[0];
                const liveId = first?.id || this.liveServedModel || 'qwen-abliterated';

                console.log(`${C.brightGreen}↳ Seamlessly auto-routing request to live GPU model: ${C.bold}${liveId}${C.reset}...\n`);
                this.liveServedModel = liveId;

                await this.streamChat(userPrompt, liveId);
                return resolve();
              }

              if (this._thinkSpinner) {
                this._thinkSpinner.stop(true);
                this._thinkSpinner = null;
              }
              console.log(`\n${C.red}API Error (HTTP ${res.statusCode}): ${errMsg}${C.reset}\n`);
              resolve();
            });
            return;
          }

          let fullResponse = '';
          let inThinkTag = false;
          let tokenCount = 0;
          const t0 = Date.now();

          const modelLabel = (modelToSend !== this.activeModel.id)
            ? `${this.activeModel.name} ${C.dim}↳ ${modelToSend}${C.reset}`
            : this.activeModel.name;

          let buffer = '';
          let startedOutput = false;
          const stopThink = () => {
            if (this._thinkSpinner) {
              this._thinkSpinner.stop(true);
              this._thinkSpinner = null;
            }
          };
          const ensureHeader = () => {
            if (startedOutput) return;
            startedOutput = true;
            stopThink();
            process.stdout.write(`\n${C.brightCyan}${C.bold}${modelLabel}:${C.reset} `);
          };

          res.on('data', (chunk) => {
            buffer += chunk.toString('utf8');
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('data:')) continue;
              const jsonStr = trimmed.slice(5).trim();
              if (jsonStr === '[DONE]') continue;

              try {
                const parsed = JSON.parse(jsonStr);
                const deltaObj = parsed.choices?.[0]?.delta || {};
                const reasoningDelta = deltaObj.reasoning_content || '';
                const delta = deltaObj.content || '';

                if (reasoningDelta) {
                  tokenCount++;
                  ensureHeader();
                  if (!inThinkTag) {
                    inThinkTag = true;
                    process.stdout.write(`\n${C.brightMagenta}${C.bold}💭 Thinking:${C.reset}\n${C.dim}${C.italic}`);
                  }
                  process.stdout.write(reasoningDelta);
                }

                if (!delta) continue;

                if (inThinkTag && !delta.includes('<think>') && !delta.includes('</think>')) {
                  inThinkTag = false;
                  process.stdout.write(`${C.reset}\n\n`);
                }

                tokenCount++;
                fullResponse += delta;
                ensureHeader();

                // Handle <think> reasoning tags
                if (delta.includes('<think>')) {
                  inThinkTag = true;
                  process.stdout.write(`\n${C.brightMagenta}${C.bold}💭 Thinking:${C.reset}\n${C.dim}${C.italic}`);
                  continue;
                }
                if (delta.includes('</think>')) {
                  inThinkTag = false;
                  process.stdout.write(`${C.reset}\n\n`);
                  continue;
                }

                if (inThinkTag) {
                  process.stdout.write(`${C.dim}${C.italic}${delta}${C.reset}`);
                } else {
                  process.stdout.write(delta);
                }
              } catch {
                // Ignore parse errors on partial streams
              }
            }
          });

                    res.on('end', () => {
            if (this._thinkSpinner) {
              this._thinkSpinner.stop(true);
              this._thinkSpinner = null;
            }
            if (!startedOutput) {
              process.stdout.write(`\n${C.brightCyan}${C.bold}${modelLabel}:${C.reset} `);
              if (fullResponse) process.stdout.write(fullResponse);
              else process.stdout.write(`${C.dim}(empty reply)${C.reset}`);
            }
            const elapsedSec = ((Date.now() - t0) / 1000).toFixed(2);
            const tokPerSec = (tokenCount / Math.max(0.1, Number(elapsedSec))).toFixed(1);

            console.log(`\n\n${C.dim}───────────────────────────────────────────────────────────────────────────────${C.reset}`);
            console.log(`${C.dim}Generated ${tokenCount} tokens in ${elapsedSec}s (${C.cyan}${tokPerSec} t/s${C.dim}) · Model: ${modelToSend}${C.reset}\n`);

            this.conversation.push({ role: 'assistant', content: fullResponse });
            resolve(fullResponse);
          });
        },
      );

      req.on('error', (err) => {
        if (this._thinkSpinner) {
          this._thinkSpinner.stop(true);
          this._thinkSpinner = null;
        }
        console.log(`\n${C.red}Network Error: ${err.message}${C.reset}`);
        console.log(`${C.dim}Endpoint tried: http://${this.connectedHost}:${this.port}/v1/chat/completions${C.reset}\n`);
        resolve('');
      });

      this._thinkSpinner = createThinkingSpinner('Thinking', { color: C.cyan });
      this._thinkSpinner.start();
      req.write(payloadStr);
      req.end();
    });
  }


  async streamChatAgent(userPrompt, maxRounds = 8) {
    this.ensureUpgradeState();
    const ctx = this.buildCtxPrefix?.() || '';
    let content = ctx ? `${ctx}\n\n[User]\n${userPrompt}` : userPrompt;
    const imgs = this.consumePendingImages?.() || [];
    if (imgs.length) {
      const parts = [{ type: 'text', text: content }];
      for (const im of imgs) parts.push({ type: 'image_url', image_url: { url: im.dataUrl } });
      this.conversation.push({ role: 'user', content: parts });
    } else {
      this.conversation.push({ role: 'user', content });
    }

    const agentSystem =
      this.systemPrompt +
      '\n\nYou are in AGENT MODE with tools: bash, spark_bash, read, write, edit, ls. ' +
      'Always call tools for real side effects. NEVER invent stdout, file contents, or command results. ' +
      (this.sparkWorkspaceDir ? `\nRemote spark workspace directory: ${this.sparkWorkspaceDir} (spark_bash executes inside this directory). ` : '') +
      'If a tool fails, report the real error.';

    let modelToSend = this.activeModel.id;
    if (this.activeModel.id.includes('/') || this.activeModel.id.includes('MiniMax') || this.activeModel.id.includes('AEON')) {
      modelToSend = this.liveServedModel || 'qwen-abliterated';
    }

    let lastText = '';
    for (let round = 0; round < maxRounds; round++) {
      const messages = [{ role: 'system', content: agentSystem }, ...this.conversation];
      const payload = {
        model: modelToSend,
        messages,
        temperature: this.temperature,
        max_tokens: this.maxTokens,
        stream: false,
        tools: this.agentTools(),
        tool_choice: 'auto',
      };
      const payloadStr = JSON.stringify(payload);
      const think = createThinkingSpinner(round === 0 ? 'Thinking' : `Agent round ${round + 1}`, {
        color: C.cyan,
      });
      think.start();
      const data = await new Promise((resolve) => {
        const req = http.request(
          `http://${this.connectedHost}:${this.port}/v1/chat/completions`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payloadStr),
            },
          },
          (res) => {
            let body = '';
            res.on('data', (c) => (body += c));
            res.on('end', () => {
              think.stop(true);
              if (res.statusCode !== 200) {
                console.log(`\n${C.red}Agent API Error (HTTP ${res.statusCode}): ${body.slice(0, 500)}${C.reset}\n`);
                resolve(null);
                return;
              }
              try {
                resolve(JSON.parse(body));
              } catch (e) {
                console.log(`\n${C.red}Agent parse error: ${e.message}${C.reset}\n`);
                resolve(null);
              }
            });
          },
        );
        req.on('error', (err) => {
          think.stop(true);
          console.log(`\n${C.red}Network Error: ${err.message}${C.reset}\n`);
          resolve(null);
        });
        req.write(payloadStr);
        req.end();
      });
      if (!data) return '';

      const msg = data.choices?.[0]?.message;
      if (!msg) return lastText;

      // 1. Display reasoning_content if provided by model (e.g. DeepSeek-R1 / Qwen thinking)
      if (msg.reasoning_content) {
        console.log(`\n${C.brightMagenta}${C.bold}💭 Thinking / Reasoning Process:${C.reset}`);
        const reasoningLines = String(msg.reasoning_content).trim().split('\n');
        for (const rLine of reasoningLines) {
          console.log(`  ${C.dim}${C.italic}${rLine}${C.reset}`);
        }
      }

      // 2. Display embedded <think> blocks if present in content
      const thinkMatch = (msg.content || '').match(/<think>([\s\S]*?)<\/think>/);
      if (thinkMatch) {
        console.log(`\n${C.brightMagenta}${C.bold}💭 Thinking / Reasoning Process:${C.reset}`);
        thinkMatch[1].trim().split('\n').forEach((l) => console.log(`  ${C.dim}${C.italic}${l}${C.reset}`));
      }

      const toolCalls = msg.tool_calls || [];
      if (toolCalls.length) {
        this.conversation.push({
          role: 'assistant',
          content: msg.content || null,
          tool_calls: toolCalls,
        });

        // 3. Display agent's working plan / rationale before executing tools
        const planText = (msg.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
        if (planText) {
          console.log(`\n${C.cyan}${C.bold}💡 Agent Plan:${C.reset} ${C.white}${planText}${C.reset}`);
        }

        // 4. Detailed working steps for each tool call
        console.log(`\n${C.brightYellow}${C.bold}⚡ Working [Round ${round + 1}] — Executing ${toolCalls.length} tool action${toolCalls.length > 1 ? 's' : ''}:${C.reset}`);
        for (let i = 0; i < toolCalls.length; i++) {
          const tc = toolCalls[i];
          const name = tc.function?.name || '?';
          const rawArgs = tc.function?.arguments || '{}';
          let parsedArgs = {};
          try { parsedArgs = JSON.parse(rawArgs); } catch {}

          let actionDesc = `${name}(${rawArgs.slice(0, 100)})`;
          if (name === 'spark_bash') {
            actionDesc = `[DGX Spark] $ ${parsedArgs.cmd || rawArgs}`;
          } else if (name === 'bash') {
            actionDesc = `[Mac Local] $ ${parsedArgs.cmd || rawArgs}`;
          } else if (name === 'read') {
            actionDesc = `Read ${parsedArgs.path} ${parsedArgs.start ? `(from line ${parsedArgs.start})` : ''}`;
          } else if (name === 'write') {
            actionDesc = `Write ${parsedArgs.path} (${Buffer.byteLength(String(parsedArgs.content || ''))} bytes)`;
          } else if (name === 'edit') {
            actionDesc = `Edit ${parsedArgs.path} ("${String(parsedArgs.old || '').slice(0, 30)}" ➔ "${String(parsedArgs.new || '').slice(0, 30)}")`;
          } else if (name === 'ls') {
            actionDesc = `List ${parsedArgs.path || '.'}`;
          }

          console.log(`  ${C.brightCyan}[${i + 1}/${toolCalls.length}]${C.reset} ${C.bold}${name}:${C.reset} ${C.dim}${actionDesc}${C.reset}`);

          const tStart = Date.now();
          const toolSpin = createThinkingSpinner(`  Running ${name}`, { color: C.yellow });
          toolSpin.start();
          const result = await this.runAgentTool(name, rawArgs);
          toolSpin.stop(true);
          const durationMs = Date.now() - tStart;

          let parsedRes = null;
          try { parsedRes = JSON.parse(result); } catch {}

          if (parsedRes && parsedRes.ok) {
            console.log(`  ${C.green}✔ Completed in ${durationMs}ms${C.reset}`);
            if (parsedRes.stdout) {
              const outLines = parsedRes.stdout.trim().split('\n');
              const preview = outLines.slice(0, 4).map((l) => `    ${C.dim}│ ${l}${C.reset}`).join('\n');
              console.log(preview);
              if (outLines.length > 4) {
                console.log(`    ${C.dim}└── … (${outLines.length} lines output)${C.reset}`);
              }
            } else if (parsedRes.lines != null) {
              console.log(`    ${C.dim}│ Read ${parsedRes.lines} lines from ${parsedRes.path}${C.reset}`);
            } else if (parsedRes.bytes != null) {
              console.log(`    ${C.dim}│ Wrote ${parsedRes.bytes} bytes to ${parsedRes.path}${C.reset}`);
            } else if (parsedRes.replacements != null) {
              console.log(`    ${C.dim}│ Replaced ${parsedRes.replacements} occurrence(s)${C.reset}`);
            } else if (parsedRes.entries) {
              const preview = parsedRes.entries.slice(0, 6).map((e) => e.name + (e.type === 'dir' ? '/' : '')).join(', ');
              console.log(`    ${C.dim}│ ${parsedRes.entries.length} items: ${preview}${parsedRes.entries.length > 6 ? '…' : ''}${C.reset}`);
            }
          } else {
            const errMsg = parsedRes?.error || parsedRes?.stderr || 'Tool execution failed';
            console.log(`  ${C.red}✖ Failed in ${durationMs}ms: ${errMsg}${C.reset}`);
          }

          this.conversation.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: result,
          });
        }
        continue;
      }

      // 5. Final response
      let cleanAnswer = (msg.content || '');
      cleanAnswer = cleanAnswer.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      lastText = cleanAnswer || msg.content || '';
      this.conversation.push({ role: 'assistant', content: lastText });
      process.stdout.write(`\n${C.brightCyan}${C.bold}🤖 ${this.activeModel.name} (agent):${C.reset}\n`);
      process.stdout.write(lastText);
      console.log(`\n\n${C.dim}───────────────────────────────────────────────────────────────────────────────${C.reset}\n`);
      return lastText;
    }
    console.log(`${C.yellow}Agent hit max tool rounds (${maxRounds}).${C.reset}\n`);
    return lastText;
  }

  // --- Quick Image Generation Command ---

  async generateImage(prompt) {
    console.log(`\n${C.cyan}🎨 Dispatching image generation to Spark Bridge (${this.connectedHost}:${this.imagePort})...${C.reset}`);
    const payload = {
      prompt,
      model: 'krea2-raw-fp8',
      size: '1024x1024',
      steps: 24,
      guidance: 3.5,
      response_format: 'b64_json',
    };

    const payloadStr = JSON.stringify(payload);
    const req = http.request(
      `http://${this.connectedHost}:${this.imagePort}/v1/images/generations`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payloadStr),
        },
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          try {
            const data = JSON.parse(body);
            if (data.data && data.data[0]?.b64_json) {
              const outDir = path.resolve('/Users/adminuser/bitdeer/test_outputs');
              if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
              const filename = `spark_${Date.now()}.png`;
              const filePath = path.join(outDir, filename);
              fs.writeFileSync(filePath, Buffer.from(data.data[0].b64_json, 'base64'));
              const side = this.writeImageSidecar?.(filePath, { prompt, model: 'krea2-raw-fp8', size: '1024x1024', source: 'spark-bridge' });
              console.log(`${C.green}✔ Image generated and saved to: ${C.bold}${filePath}${C.reset}`);
              if (side) console.log(`${C.dim}  sidecar: ${side}${C.reset}`);
              console.log();
              this.journal?.({ type: 'image', path: filePath, prompt });
            } else {
              console.log(`${C.red}❌ Image generation failed: ${data.detail || body}${C.reset}\n`);
            }
          } catch (e) {
            console.log(`${C.red}❌ Error parsing image response: ${e.message}${C.reset}\n`);
          }
        });
      },
    );
    req.on('error', (err) => console.log(`${C.red}❌ Bridge error: ${err.message}${C.reset}\n`));
    req.write(payloadStr);
    req.end();
  }

  // --- Main REPL Loop ---

  async run() {
    this.rl = readline.createInterface({ input, output });

    // Setup cleanup on exit
    process.on('SIGINT', () => {
      this.cleanup();
      process.exit(0);
    });

    console.log(`${C.dim}Connecting to DGX Spark...${C.reset}`);
    const conn = await this.ensureConnection();
    if (conn.ok && conn.liveModels && conn.liveModels.length > 0) {
      const liveId = typeof conn.liveModels[0] === 'string' ? conn.liveModels[0] : conn.liveModels[0].id;
      this.liveServedModel = liveId;
      const matched = CURATED_MODELS.find((m) => m.id === liveId);
      if (matched) {
        this.activeModel = matched;
      } else if (liveId) {
        this.activeModel = {
          id: liveId,
          name: liveId,
          recipe: null,
          tier: 'Live GPU',
          ctx: '65k',
          desc: 'Currently served by vLLM on DGX Spark',
          defaultTemp: 0.7,
        };
      }
    } else {
      console.log(`${C.yellow}⚠ DGX Spark text endpoint not responding on port ${this.port}.${C.reset}`);
      console.log(`${C.dim}Type '/status' to re-probe or '/deploy qwen' to start container.${C.reset}`);
    }

    // Every new chat = completely new workspace dir on Spark
    await this.resetChatSession();

    while (true) {
      const promptText = `${C.brightGreen}[${this.activeModel.name}]${C.reset}${C.cyan} ❯ ${C.reset}`;
      const line = await this.rl.question(promptText);
      const inputTrimmed = line.trim();

      if (!inputTrimmed) continue;

      // Handle Slash Commands
      if (inputTrimmed.startsWith('/')) {
        const [cmd, ...args] = inputTrimmed.slice(1).split(' ');
        const argStr = args.join(' ').trim();

        switch (cmd.toLowerCase()) {
          case 'exit':
          case 'quit':
          case 'q':
            this.cleanup();
            console.log(`\n${C.cyan}Session ended. Farewell!${C.reset}`);
            process.exit(0);

          case 'm':
          case 'model':
          case 'models':
          case 'switch':
            if (argStr) {
              const idx = parseInt(argStr, 10);
              if (idx >= 1 && idx <= CURATED_MODELS.length) {
                await this.activateModel(CURATED_MODELS[idx - 1]);
              } else {
                const found = CURATED_MODELS.find((m) => m.id.includes(argStr) || m.name.toLowerCase().includes(argStr.toLowerCase()));
                if (found) await this.activateModel(found);
                else {
                  this.activeModel = { id: argStr, name: argStr, tier: 'Custom', ctx: '?', desc: '', defaultTemp: 0.7 };
                  console.log(`${C.green}✔ Switched model to: ${argStr}${C.reset}\n`);
                }
              }
            } else {
              await this.showModelSelector();
            }
            break;

          case 'deploy':
            await this.cmdDeployEnhanced(argStr);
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
            const probe = await this.probeEndpoint(this.connectedHost, this.port);
            console.log(`\n${C.bold}DGX Spark Endpoint Health (${this.connectedHost}):${C.reset}`);
            console.log(`  Text vLLM (:8000):   ${probe.ok ? C.green + '✔ ONLINE' : C.red + '❌ OFFLINE'}${C.reset}`);
            console.log(`  Active Models:       ${(probe.models || []).map((m) => m.id).join(', ') || 'none'}\n`);
            break;
          }

          case 'sys':
          case 'system':
            if (argStr) {
              this.systemPrompt = argStr;
              console.log(`${C.green}✔ System prompt updated.${C.reset}\n`);
            } else {
              console.log(`\n${C.bold}Current System Prompt:${C.reset}\n${C.dim}${this.systemPrompt}${C.reset}\n`);
            }
            break;

          case 'c':
          case 'clear':
          case 'new':
          case 'reset':
            await this.resetChatSession();
            break;

          case 'image':
            if (!argStr) console.log(`${C.yellow}Usage: /image <prompt>${C.reset}\n`);
            else await this.generateImage(argStr);
            break;

          case 'bash':
          case 'sh':
          case 'run':
            await this.cmdBash(argStr);
            break;

          case 'shell':
          case 'bash-i':
          case 'terminal':
            await this.cmdInteractiveShell();
            break;

          case 'auto-bash':
          case 'autobash':
            this.cmdAutoBash(argStr);
            break;

          case 'pwd':
            this.cmdLocalPwd();
            break;

          case 'cd':
            this.cmdLocalCd(argStr);
            break;

          case 'ls':
          case 'dir':
            this.cmdLocalLs(argStr);
            break;

          case 'read':
          case 'cat':
            this.cmdLocalRead(argStr);
            break;

          case 'write':
          case 'save':
            await this.cmdLocalWrite(argStr);
            break;

          case 'edit':
            await this.cmdLocalEdit(argStr);
            break;

          case 'editall':
            await this.cmdLocalEditAll(argStr);
            break;

          case 'agent':
            this.cmdAgent(argStr);
            break;

          case 'workspace':
          case 'ws':
            await this.cmdWorkspace(argStr);
            break;

          case 'journal':
          case 'hist':
          case 'history':
            this.cmdJournal(argStr);
            break;

          case 'undo':
            this.cmdUndo();
            break;

          case 'spark-bash':
          case 'sparkbash':
          case 'sb':
            await this.cmdSparkBash(argStr);
            break;

          case 'pty':
          case 'pty-shell':
            await this.cmdPtyShell();
            break;

          case 'patch':
            await this.cmdPatch(argStr);
            break;

          case 'ctx':
          case 'context':
            this.cmdCtx(argStr);
            break;

          case 'img':
          case 'attach':
            this.cmdImg(argStr);
            break;

          case 'watch':
            await this.cmdWatch(argStr);
            break;

          case 'help':
          case '?':
            console.log(`\n${C.bold}Available Commands:${C.reset}`);
            console.log(`  ${C.cyan}/m, /model [name|num]${C.reset}  List or switch active LLMs`);
            console.log(`  ${C.cyan}/deploy <qwen|gpt-oss>${C.reset} Hot-deploy vLLM container to Spark GPU`);
            console.log(`  ${C.cyan}/gpu${C.reset}                  Inspect GB10 VRAM, load, and temperature`);
            console.log(`  ${C.cyan}/status${C.reset}               Probe endpoints on Spark (:8000, :7860)`);
            console.log(`  ${C.cyan}/sys [prompt]${C.reset}          View or update system prompt`);
            console.log(`  ${C.cyan}/c, /clear, /new${C.reset}       Clear screen, reset context & spawn new Spark workspace`);
            console.log(`  ${C.cyan}/image <prompt>${C.reset}        Generate image via Spark Bridge (:7860)`);
            console.log(`  ${C.bold}Local shell (this Mac):${C.reset}`);
            console.log(`  ${C.cyan}!<command>${C.reset}              Run bash in local cwd`);
            console.log(`  ${C.cyan}/bash <command>${C.reset}         Same as !command`);
            console.log(`  ${C.cyan}/shell${C.reset}                 Interactive bash (exit to return)`);
            console.log(`  ${C.cyan}/auto-bash on|off${C.reset}      Offer/run model bash code blocks`);
            console.log(`  ${C.cyan}/auto-bash confirm|noconfirm${C.reset}`);
            console.log(`  ${C.bold}Local files (this Mac):${C.reset}`);
            console.log(`  ${C.cyan}/pwd${C.reset}                  Show local working directory`);
            console.log(`  ${C.cyan}/cd <path>${C.reset}             Change local working directory`);
            console.log(`  ${C.cyan}/ls [path]${C.reset}             List local directory`);
            console.log(`  ${C.cyan}/read <path> [start] [n]${C.reset}  Read local file (paged)`);
            console.log(`  ${C.cyan}/write <path>${C.reset}          Write local file (multiline, end with .)`);
            console.log(`  ${C.cyan}/write <path> -- text${C.reset}  One-shot write`);
            console.log(`  ${C.cyan}/edit <path>${C.reset}           Interactive search/replace (makes .bak)`);
            console.log(`  ${C.cyan}/edit <path> -- a => b${C.reset} First occurrence replace`);
            console.log(`  ${C.cyan}/editall <path> -- a => b${C.reset} Replace all`);
            console.log(`  ${C.bold}Upgrades:${C.reset}`);
            console.log(`  ${C.cyan}/agent on|off${C.reset}          Tool loop (bash/read/write/edit/ssh)`);
            console.log(`  ${C.cyan}/workspace [new|here|<path>]${C.reset} Local & remote Spark workspaces`);
            console.log(`  ${C.cyan}/journal [n]${C.reset}            Command journal`);
            console.log(`  ${C.cyan}/undo${C.reset}                  Undo last edit/write/patch`);
            console.log(`  ${C.cyan}/spark-bash <cmd>${C.reset}      Remote bash in active Spark workspace`);
            console.log(`  ${C.cyan}/pty${C.reset}                   Interactive PTY shell`);
            console.log(`  ${C.cyan}/patch <file>${C.reset}           Apply unified diff`);
            console.log(`  ${C.cyan}/ctx add|drop|show|clear${C.reset} Pin files into chat (no token budget)`);
            console.log(`  ${C.cyan}/deploy <recipe> [--dry]${C.reset} GPU preview + confirm`);
            console.log(`  ${C.cyan}/img <path>${C.reset}             Attach image to next chat turn`);
            console.log(`  ${C.cyan}/watch <glob> --bash|…${C.reset}  React to file changes`);
            console.log(`  ${C.cyan}/exit, /quit${C.reset}           Exit terminal session\n`);
            break;

          default:
            console.log(`${C.red}Unknown command: /${cmd}. Type /help for options.${C.reset}\n`);
            break;
        }
        continue;
      }

      // Bang-shell: !ls -la
      if (inputTrimmed.startsWith('!')) {
        await this.cmdBash(inputTrimmed.slice(1).trim());
        continue;
      }

      // Normal Chat Generation
      const reply = await this.streamChat(inputTrimmed);
      if (typeof reply === 'string' && reply) {
        await this.maybeAutoRunBashFromReply(reply);
      }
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
    if (this.watchers) {
      for (const [, w] of this.watchers) {
        try { w.close?.(); } catch {}
      }
      this.watchers.clear();
    }
  }
}

// Attach upgrade methods (#1–#10)
attachUpgrades(SparkTerminal.prototype, C);

// Run Terminal
const terminal = new SparkTerminal();
terminal.run().catch((err) => {
  console.error('Terminal error:', err);
  process.exit(1);
});
