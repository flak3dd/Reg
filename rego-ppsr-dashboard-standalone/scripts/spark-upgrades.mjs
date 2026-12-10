/**
 * Spark CLI upgrades: agent tools, journal/undo, remote bash, PTY,
 * patch, ctx (no token budget), deploy preview, img attach, watch,
 * workspace root (no path lock).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const execFileP = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// Resolve optional deps from ~/.spark-client first, then nearby node_modules
function tryRequire(name) {
  const candidates = [
    path.join(os.homedir(), '.spark-client', 'node_modules', name),
    path.join(__dirname, '..', 'node_modules', name),
    path.join(os.homedir(), 'abliterated_ui', 'node_modules', name),
    name,
  ];
  for (const c of candidates) {
    try {
      return require(c);
    } catch {
      /* continue */
    }
  }
  return null;
}

const JOURNAL_PATH = path.join(os.homedir(), '.spark-client', 'history.jsonl');
const STATE_PATH = path.join(os.homedir(), '.spark-client', 'upgrade-state.json');


/** CLI thinking / waiting spinner (braille) */
export function createThinkingSpinner(label = 'Thinking', { color = '' } = {}) {
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  let i = 0;
  let timer = null;
  let startedAt = 0;
  let active = false;
  const isTty = process.stdout.isTTY;

  function render() {
    if (!isTty || !active) return;
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    const frame = frames[i % frames.length];
    i++;
    process.stdout.write(`\r${color}${frame} ${label}… ${elapsed}s\x1b[0m\x1b[K`);
  }

  return {
    start(nextLabel) {
      if (nextLabel) label = nextLabel;
      if (active) return;
      active = true;
      startedAt = Date.now();
      i = 0;
      if (!isTty) {
        process.stdout.write(`${label}…\n`);
        return;
      }
      render();
      timer = setInterval(render, 80);
    },
    setLabel(nextLabel) {
      label = nextLabel || label;
      render();
    },
    stop(clear = true) {
      if (!active) return;
      active = false;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (isTty && clear) {
        process.stdout.write('\r\x1b[K');
      } else if (!isTty) {
        /* already printed a line */
      }
    },
    get running() {
      return active;
    },
  };
}

export function wrapSparkCommand(command, targetDir) {
  return targetDir
    ? `mkdir -p "${targetDir}" && cd "${targetDir}" && ${command}`
    : command;
}

export function attachUpgrades(proto, C) {
  // ---------- state bootstrap ----------
  const _origCtorInit = null; // patched from outside via ensureUpgradeState

  proto.createThinkingSpinner = function createThinkingSpinnerLocal(label = 'Thinking') {
    return createThinkingSpinner(label, { color: C.cyan || '' });
  };

  proto.ensureUpgradeState = function ensureUpgradeState() {
    if (this._upgradesReady) return;
    this._upgradesReady = true;
    this.workspaceRoot = this.workspaceRoot || process.cwd(); // #2 no binding
    this.sparkWorkspaceDir = this.sparkWorkspaceDir || null;
    this.sparkWorkspacesRoot = process.env.SPARK_WORKSPACES_ROOT || '~/workspaces';
    this.agentMode = false;
    this.ctxFiles = this.ctxFiles || []; // absolute paths
    this.pendingImages = this.pendingImages || []; // data URLs / paths for next chat
    this.watchers = this.watchers || new Map();
    this._editStack = this._editStack || []; // for /undo
    this.sparkAlias = this.sparkAlias || process.env.SPARK_SSH_ALIAS || 'flak3dd';
    try {
      if (fs.existsSync(STATE_PATH)) {
        const s = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
        if (s.workspaceRoot) this.workspaceRoot = s.workspaceRoot;
        if (s.sparkWorkspaceDir) this.sparkWorkspaceDir = s.sparkWorkspaceDir;
        if (Array.isArray(s.ctxFiles)) this.ctxFiles = s.ctxFiles.filter((p) => fs.existsSync(p));
      }
    } catch {
      /* ignore */
    }
  };

  proto.saveUpgradeState = function saveUpgradeState() {
    try {
      fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
      fs.writeFileSync(
        STATE_PATH,
        JSON.stringify(
          {
            workspaceRoot: this.workspaceRoot,
            sparkWorkspaceDir: this.sparkWorkspaceDir,
            ctxFiles: this.ctxFiles,
            updatedAt: new Date().toISOString(),
          },
          null,
          2,
        ),
        'utf8',
      );
    } catch {
      /* ignore */
    }
  };

  proto.journal = function journal(entry) {
    try {
      fs.mkdirSync(path.dirname(JOURNAL_PATH), { recursive: true });
      fs.appendFileSync(
        JOURNAL_PATH,
        JSON.stringify({ ts: new Date().toISOString(), cwd: this.localCwd, ...entry }) + '\n',
        'utf8',
      );
    } catch {
      /* ignore */
    }
  };

  // ---------- #2 workspace (local & remote Spark workspace) ----------
  proto.spawnSparkWorkspace = async function spawnSparkWorkspace({ notify = true } = {}) {
    this.ensureUpgradeState();
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const rand = Math.random().toString(36).slice(2, 6);
    const dirName = `chat_${stamp}_${rand}`;
    const root = this.sparkWorkspacesRoot || '~/workspaces';
    const remoteTarget = `${root}/${dirName}`;

    let resolvedPath = remoteTarget;
    try {
      const manifest = JSON.stringify({
        chatId: dirName,
        createdAt: now.toISOString(),
        host: this.sparkAlias,
        model: this.activeModel?.name || 'qwen',
      });
      const remoteCmd = `mkdir -p "${remoteTarget}" && echo '${manifest}' > "${remoteTarget}/.spark-chat.json" && cd "${remoteTarget}" && pwd`;
      const { stdout } = await execFileP(
        'ssh',
        [
          '-o', 'BatchMode=yes',
          '-o', 'ConnectTimeout=5',
          this.sparkAlias,
          `bash -lc ${JSON.stringify(remoteCmd)}`,
        ],
        { timeout: 8000 },
      );
      if (stdout && stdout.trim()) {
        resolvedPath = stdout.trim();
      }
    } catch {
      // Offline fallback: directory will be created upon first remote execution
    }

    this.sparkWorkspaceDir = resolvedPath;
    this.saveUpgradeState();
    this.journal({ type: 'spawn-spark-workspace', dir: this.sparkWorkspaceDir });

    if (notify) {
      console.log(`\n${C.brightGreen}⚡ New Spark workspace spawned:${C.reset} ${C.brightCyan}${this.sparkWorkspaceDir}${C.reset} ${C.dim}(on ${this.sparkAlias})${C.reset}\n`);
    }
    return this.sparkWorkspaceDir;
  };

  proto.cmdWorkspace = async function cmdWorkspace(argStr) {
    this.ensureUpgradeState();
    const a = (argStr || '').trim();
    if (!a || a === 'show' || a === 'status') {
      console.log(`\n${C.bold}Workspace Status:${C.reset}`);
      console.log(`  ${C.bold}Local Root:${C.reset}       ${C.cyan}${this.workspaceRoot}${C.reset} ${C.dim}(/cd is free)${C.reset}`);
      console.log(`  ${C.bold}Spark Workspace:${C.reset}  ${C.brightCyan}${this.sparkWorkspaceDir || '(not spawned)'}${C.reset} ${C.dim}(on ${this.sparkAlias})${C.reset}`);
      console.log(`\n${C.dim}Usage:${C.reset}`);
      console.log(`  ${C.cyan}/workspace new${C.reset}                Spawn a completely fresh workspace dir on Spark`);
      console.log(`  ${C.cyan}/workspace list | ls${C.reset}          List all past chat workspaces on Spark`);
      console.log(`  ${C.cyan}/workspace switch <name>${C.reset}    Switch active workspace to an earlier chat dir`);
      console.log(`  ${C.cyan}/workspace here | .${C.reset}           Set local workspace to ${this.localCwd}`);
      console.log(`  ${C.cyan}/workspace <path>${C.reset}             Set local workspace root`);
      console.log(`  ${C.cyan}/workspace remote <path>${C.reset}      Set remote Spark workspace directory\n`);
      return;
    }
    if (a === 'new' || a === 'spawn') {
      await this.spawnSparkWorkspace({ notify: true });
      return;
    }
    if (a === 'list' || a === 'ls') {
      try {
        const root = this.sparkWorkspacesRoot || '~/workspaces';
        const res = await execFileP(
          'ssh',
          ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', this.sparkAlias, `bash -lc "ls -ld ${root}/chat_* 2>/dev/null || echo 'none'"`],
          { timeout: 6000 },
        );
        console.log(`\n${C.bold}Spark Chat Workspaces (${this.sparkAlias}:${root}):${C.reset}`);
        if (!res.stdout || res.stdout.includes('none')) {
          console.log(`  ${C.dim}(no chat workspaces found)${C.reset}\n`);
        } else {
          res.stdout.split('\n').filter(Boolean).forEach((line) => {
            const isCurrent = this.sparkWorkspaceDir && line.includes(path.basename(this.sparkWorkspaceDir));
            console.log(`  ${isCurrent ? C.brightGreen + '● ' : '  '}${line}${C.reset}`);
          });
          console.log();
        }
      } catch (e) {
        console.log(`${C.red}✖ Failed to query Spark workspaces: ${e.message}${C.reset}\n`);
      }
      return;
    }
    if (a.startsWith('switch ')) {
      const targetName = a.replace(/^switch\s+/, '').trim();
      const root = this.sparkWorkspacesRoot || '~/workspaces';
      const targetPath = targetName.startsWith('~') || targetName.startsWith('/') ? targetName : `${root}/${targetName}`;
      this.sparkWorkspaceDir = targetPath;
      this.saveUpgradeState();
      console.log(`${C.green}✔ Switched active Spark workspace to: ${this.sparkWorkspaceDir}${C.reset}\n`);
      return;
    }
    if (a.startsWith('remote ') || a.startsWith('spark ')) {
      const rPath = a.replace(/^(remote|spark)\s+/, '').trim();
      if (!rPath) {
        console.log(`${C.yellow}Usage: /workspace remote <path>${C.reset}\n`);
        return;
      }
      try {
        let resolved = rPath;
        const res = await execFileP(
          'ssh',
          [
            '-o', 'BatchMode=yes',
            '-o', 'ConnectTimeout=5',
            this.sparkAlias,
            `bash -lc ${JSON.stringify(`mkdir -p "${rPath}" && cd "${rPath}" && pwd`)}`,
          ],
          { timeout: 8000 },
        ).catch(() => null);
        if (res?.stdout?.trim()) resolved = res.stdout.trim();
        this.sparkWorkspaceDir = resolved;
        this.saveUpgradeState();
        this.journal({ type: 'set-spark-workspace', dir: this.sparkWorkspaceDir });
        console.log(`${C.green}✔ Spark workspace = ${this.sparkWorkspaceDir}${C.reset}\n`);
      } catch {
        this.sparkWorkspaceDir = rPath;
        this.saveUpgradeState();
        console.log(`${C.yellow}✔ Spark workspace set to ${rPath} (offline fallback)${C.reset}\n`);
      }
      return;
    }
    if (a === 'here' || a === '.') {
      this.workspaceRoot = this.localCwd;
      this.saveUpgradeState();
      console.log(`${C.green}✔ Local workspace = ${this.workspaceRoot}${C.reset}\n`);
      return;
    }
    try {
      const target = this.assertSafeLocalPath(this.resolveLocalPath(a), { mustExist: true });
      if (!fs.statSync(target).isDirectory()) throw new Error('Not a directory');
      this.workspaceRoot = target;
      this.saveUpgradeState();
      console.log(`${C.green}✔ Local workspace = ${this.workspaceRoot}${C.reset}\n`);
    } catch (e) {
      console.log(`${C.red}✖ ${e.message}${C.reset}\n`);
    }
  };

  // ---------- #3 journal / undo ----------
  proto.cmdJournal = function cmdJournal(argStr) {
    const n = Math.min(50, Math.max(1, parseInt(argStr || '15', 10) || 15));
    try {
      if (!fs.existsSync(JOURNAL_PATH)) {
        console.log(`${C.dim}No journal yet.${C.reset}\n`);
        return;
      }
      const lines = fs.readFileSync(JOURNAL_PATH, 'utf8').trim().split('\n').filter(Boolean);
      const slice = lines.slice(-n);
      console.log(`\n${C.bold}Last ${slice.length} journal entries:${C.reset}`);
      for (const line of slice) {
        try {
          const j = JSON.parse(line);
          console.log(
            `  ${C.dim}${j.ts}${C.reset} ${j.type || '?'} ${j.cmd || j.path || ''} ${j.code != null ? `exit=${j.code}` : ''}`,
          );
        } catch {
          console.log(`  ${line.slice(0, 120)}`);
        }
      }
      console.log();
    } catch (e) {
      console.log(`${C.red}✖ ${e.message}${C.reset}\n`);
    }
  };

  proto.cmdUndo = function cmdUndo() {
    this.ensureUpgradeState();
    const last = this._editStack.pop();
    if (!last) {
      console.log(`${C.yellow}Nothing to undo.${C.reset}\n`);
      return;
    }
    try {
      if (last.bak && fs.existsSync(last.bak)) {
        fs.copyFileSync(last.bak, last.path);
        console.log(`${C.green}✔ Restored ${last.path} from ${last.bak}${C.reset}\n`);
        this.journal({ type: 'undo', path: last.path });
      } else if (last.before != null) {
        fs.writeFileSync(last.path, last.before, 'utf8');
        console.log(`${C.green}✔ Restored ${last.path} from memory snapshot${C.reset}\n`);
        this.journal({ type: 'undo', path: last.path });
      } else {
        console.log(`${C.red}✖ No backup available for ${last.path}${C.reset}\n`);
      }
    } catch (e) {
      console.log(`${C.red}✖ ${e.message}${C.reset}\n`);
    }
  };

  // wrap edit to push undo stack — call from patched _localEdit
  proto.trackEditForUndo = function trackEditForUndo(filePath, bakPath, before) {
    this.ensureUpgradeState();
    this._editStack.push({ path: filePath, bak: bakPath, before });
    if (this._editStack.length > 30) this._editStack.shift();
  };

  // ---------- #4 remote bash ----------
  proto.wrapSparkCommand = wrapSparkCommand;
  proto.runRemoteBash = function runRemoteBash(command, { timeoutMs = 120000, cwd } = {}) {
    this.ensureUpgradeState();
    const targetDir = cwd || this.sparkWorkspaceDir;
    const wrappedCommand = wrapSparkCommand(command, targetDir);
    return new Promise((resolve) => {
      const child = spawn(
        'ssh',
        ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', this.sparkAlias, `bash -lc ${JSON.stringify(wrappedCommand)}`],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {}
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
        resolve({ code: code ?? 1, stdout, stderr, signal });
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ code: 1, stdout, stderr: err.message, signal: null });
      });
    });
  };

  proto.cmdSparkBash = async function cmdSparkBash(argStr) {
    this.ensureUpgradeState();
    if (!argStr) {
      console.log(`${C.yellow}Usage: /spark-bash <command>   (runs on ${this.sparkAlias} in ${this.sparkWorkspaceDir || '~'})${C.reset}\n`);
      return;
    }
    const locationTag = this.sparkWorkspaceDir ? ` [${this.sparkWorkspaceDir}]` : '';
    console.log(`${C.dim}${this.sparkAlias}${locationTag}$ ${argStr}${C.reset}`);
    const res = await this.runRemoteBash(argStr);
    console.log(`${C.dim}${res.code === 0 ? C.green : C.red}exit ${res.code}${C.reset}\n`);
    this.journal({ type: 'spark-bash', cmd: argStr, code: res.code, workspace: this.sparkWorkspaceDir });
  };

  // ---------- #5 PTY ----------
  proto.cmdPtyShell = async function cmdPtyShell() {
    this.ensureUpgradeState();
    const pty = tryRequire('node-pty');
    if (!pty) {
      console.log(`${C.yellow}node-pty not available — falling back to /shell${C.reset}\n`);
      await this.cmdInteractiveShell();
      return;
    }
    console.log(
      `\n${C.cyan}PTY bash — cwd ${this.localCwd}. exit or Ctrl-D to return.${C.reset}\n`,
    );
    // Pause readline
    if (this.rl?.pause) this.rl.pause();
    const shell = process.env.SHELL || '/bin/bash';
    const term = pty.spawn(shell, ['-l'], {
      name: 'xterm-color',
      cols: process.stdout.columns || 80,
      rows: process.stdout.rows || 24,
      cwd: this.localCwd,
      env: { ...process.env, SPARK_CLI: '1' },
    });
    const onData = (data) => process.stdout.write(data);
    const onStdin = (chunk) => term.write(chunk);
    term.onData(onData);
    process.stdin.setRawMode?.(true);
    process.stdin.resume();
    process.stdin.on('data', onStdin);
    await new Promise((resolve) => {
      term.onExit(() => resolve());
    });
    process.stdin.off('data', onStdin);
    process.stdin.setRawMode?.(false);
    if (this.rl?.resume) this.rl.resume();
    console.log(`\n${C.green}✔ Back in spark (PTY closed).${C.reset}\n`);
  };

  // ---------- #6 patch ----------
  proto.cmdPatch = async function cmdPatch(argStr) {
    this.ensureUpgradeState();
    // /patch <file>           interactive paste until .
    // /patch <file> -- <diff> one-shot (or path to .diff)
    if (!argStr) {
      console.log(`${C.yellow}Usage:${C.reset}`);
      console.log(`  /patch <file>                 paste unified diff, end with .`);
      console.log(`  /patch <file> -- @diff.patch  apply from file`);
      console.log(`  /patch <file> -- <diff text>  apply inline\n`);
      return;
    }
    try {
      let filePath = argStr;
      let diffText = null;
      const once = argStr.match(/^(.+?)\s+--\s+([\s\S]+)$/);
      if (once) {
        filePath = once[1].trim();
        const body = once[2].trim();
        if (body.startsWith('@')) {
          const dp = this.assertSafeLocalPath(this.resolveLocalPath(body.slice(1)), { mustExist: true });
          diffText = fs.readFileSync(dp, 'utf8');
        } else {
          diffText = body;
        }
      }
      const target = this.assertSafeLocalPath(this.resolveLocalPath(filePath), { mustExist: true });
      if (diffText == null) {
        console.log(`${C.dim}Paste unified diff for ${target}. End with a line containing only .${C.reset}`);
        const chunks = [];
        while (true) {
          const line = await this.rl.question('');
          if (line === '.') break;
          chunks.push(line);
        }
        diffText = chunks.join('\n');
      }
      const before = fs.readFileSync(target, 'utf8');
      const after = applyUnifiedDiff(before, diffText, path.basename(target));
      if (after == null) throw new Error('Failed to apply patch (context mismatch)');
      const bak = `${target}.bak`;
      if (!fs.existsSync(bak)) fs.copyFileSync(target, bak);
      fs.writeFileSync(target, after, 'utf8');
      this.trackEditForUndo(target, bak, before);
      console.log(`${C.green}✔ Patch applied to ${target}${C.reset}\n`);
      this.journal({ type: 'patch', path: target });
    } catch (e) {
      console.log(`${C.red}✖ ${e.message}${C.reset}\n`);
    }
  };

  // ---------- #7 ctx (no token budget) ----------
  proto.cmdCtx = function cmdCtx(argStr) {
    this.ensureUpgradeState();
    const parts = (argStr || '').trim().split(/\s+/).filter(Boolean);
    const sub = (parts[0] || 'show').toLowerCase();
    const rest = parts.slice(1).join(' ');

    if (sub === 'show' || sub === 'list') {
      if (!this.ctxFiles.length) {
        console.log(`${C.dim}Context empty. /ctx add <path|glob>${C.reset}\n`);
        return;
      }
      console.log(`\n${C.bold}Pinned context (${this.ctxFiles.length}):${C.reset}`);
      this.ctxFiles.forEach((f, i) => console.log(`  [${i + 1}] ${f}`));
      console.log();
      return;
    }
    if (sub === 'clear') {
      this.ctxFiles = [];
      this.saveUpgradeState();
      console.log(`${C.green}✔ Context cleared.${C.reset}\n`);
      return;
    }
    if (sub === 'drop') {
      if (!rest) {
        console.log(`${C.yellow}Usage: /ctx drop <path|index>${C.reset}\n`);
        return;
      }
      const idx = parseInt(rest, 10);
      if (!Number.isNaN(idx) && idx >= 1 && idx <= this.ctxFiles.length) {
        const removed = this.ctxFiles.splice(idx - 1, 1);
        this.saveUpgradeState();
        console.log(`${C.green}✔ Dropped ${removed[0]}${C.reset}\n`);
        return;
      }
      const abs = this.resolveLocalPath(rest);
      const before = this.ctxFiles.length;
      this.ctxFiles = this.ctxFiles.filter((f) => f !== abs && !f.endsWith(rest));
      this.saveUpgradeState();
      console.log(`${C.green}✔ Dropped ${before - this.ctxFiles.length} entr(y/ies).${C.reset}\n`);
      return;
    }
    if (sub === 'add') {
      if (!rest) {
        console.log(`${C.yellow}Usage: /ctx add <path|glob>${C.reset}\n`);
        return;
      }
      const matches = rest.includes('*')
        ? expandGlobSimple(this.localCwd, rest)
        : [this.assertSafeLocalPath(this.resolveLocalPath(rest), { mustExist: true })];
      let n = 0;
      for (const m of matches) {
        if (!fs.existsSync(m) || !fs.statSync(m).isFile()) continue;
        if (!this.ctxFiles.includes(m)) {
          this.ctxFiles.push(m);
          n++;
        }
      }
      this.saveUpgradeState();
      console.log(`${C.green}✔ Added ${n} file(s). Total ${this.ctxFiles.length}.${C.reset}\n`);
      return;
    }
    console.log(`${C.yellow}Usage: /ctx show|add <path>|drop <path|n>|clear${C.reset}\n`);
  };

  proto.buildCtxPrefix = function buildCtxPrefix() {
    this.ensureUpgradeState();
    if (!this.ctxFiles.length) return '';
    const parts = [`[Pinned local context — ${this.ctxFiles.length} file(s)]`];
    for (const f of this.ctxFiles) {
      try {
        const text = fs.readFileSync(f, 'utf8');
        const clipped = text.length > 80000 ? text.slice(0, 80000) + '\n…[truncated]' : text;
        parts.push(`--- FILE: ${f} ---\n${clipped}`);
      } catch (e) {
        parts.push(`--- FILE: ${f} (unreadable: ${e.message}) ---`);
      }
    }
    return parts.join('\n\n');
  };

  // ---------- #8 deploy preview ----------
  proto.cmdDeployEnhanced = async function cmdDeployEnhanced(argStr) {
    const parts = (argStr || '').trim().split(/\s+/).filter(Boolean);
    const recipe = (parts[0] || '').toLowerCase();
    const dry = parts.includes('--dry') || parts.includes('dry') || parts.includes('dry-run');
    if (!recipe) {
      console.log(`${C.yellow}Usage: /deploy <qwen|gpt-oss> [--dry]${C.reset}\n`);
      return;
    }
    console.log(`\n${C.bold}Deploy preview${C.reset}`);
    const gpu = await this.getGpuInfo();
    if (gpu) {
      console.log(
        `  GPU: ${gpu.name} · ${(gpu.vramUsedMb / 1024).toFixed(1)}/${(gpu.vramTotalMb / 1024).toFixed(0)} GB · ${gpu.gpuUtil}% · ${gpu.tempC}°C`,
      );
    } else {
      console.log(`  GPU: ${C.dim}unavailable via SSH${C.reset}`);
    }
    // list containers
    try {
      const res = await this.ssh("docker ps --format '{{.Names}}\t{{.Status}}\t{{.Image}}' 2>/dev/null | head -20");
      if (res.ok && res.stdout) {
        console.log(`  Containers:\n${res.stdout.split('\n').map((l) => '    ' + l).join('\n')}`);
      }
    } catch {
      /* ignore */
    }
    console.log(`  Target recipe: ${C.cyan}${recipe}${C.reset}${dry ? ' (dry-run)' : ''}`);
    if (dry) {
      console.log(`${C.dim}Dry-run only — not deploying.${C.reset}\n`);
      return;
    }
    const ans = (await this.rl.question(`${C.cyan}Proceed with deploy? [y/N]: ${C.reset}`)).trim().toLowerCase();
    if (ans !== 'y' && ans !== 'yes') {
      console.log(`${C.dim}Cancelled.${C.reset}\n`);
      return;
    }
    await this.deployRecipe(recipe);
  };

  // ---------- #9 img attach ----------
  proto.cmdImg = function cmdImg(argStr) {
    this.ensureUpgradeState();
    if (!argStr) {
      console.log(`${C.yellow}Usage: /img <local-image-path>   (attach to next chat turn)${C.reset}\n`);
      if (this.pendingImages.length) {
        console.log(`Pending: ${this.pendingImages.map((p) => p.path).join(', ')}\n`);
      }
      return;
    }
    try {
      const target = this.assertSafeLocalPath(this.resolveLocalPath(argStr), { mustExist: true });
      const ext = path.extname(target).toLowerCase();
      const mime =
        ext === '.png'
          ? 'image/png'
          : ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : ext === '.gif'
              ? 'image/gif'
              : ext === '.webp'
                ? 'image/webp'
                : null;
      if (!mime) throw new Error('Unsupported image type (png/jpg/gif/webp)');
      const b64 = fs.readFileSync(target).toString('base64');
      const dataUrl = `data:${mime};base64,${b64}`;
      this.pendingImages.push({ path: target, dataUrl, mime });
      console.log(`${C.green}✔ Queued ${target} for next message (${this.pendingImages.length} pending)${C.reset}\n`);
    } catch (e) {
      console.log(`${C.red}✖ ${e.message}${C.reset}\n`);
    }
  };

  proto.consumePendingImages = function consumePendingImages() {
    this.ensureUpgradeState();
    const imgs = this.pendingImages.slice();
    this.pendingImages = [];
    return imgs;
  };

  proto.writeImageSidecar = function writeImageSidecar(imagePath, meta) {
    try {
      const side = `${imagePath}.json`;
      fs.writeFileSync(side, JSON.stringify({ ...meta, savedAt: new Date().toISOString() }, null, 2));
      return side;
    } catch {
      return null;
    }
  };

  // ---------- #10 watch ----------
  proto.cmdWatch = async function cmdWatch(argStr) {
    this.ensureUpgradeState();
    const chokidar = tryRequire('chokidar');
    const parts = (argStr || '').trim();
    if (!parts || parts === 'list') {
      if (!this.watchers.size) {
        console.log(`${C.dim}No watchers. /watch <glob> --bash 'cmd' | /watch <glob> --prompt '…'${C.reset}\n`);
        return;
      }
      console.log(`\n${C.bold}Watchers:${C.reset}`);
      for (const [id, w] of this.watchers) {
        console.log(`  [${id}] ${w.glob} → ${w.mode} ${w.action.slice(0, 60)}`);
      }
      console.log();
      return;
    }
    if (parts.startsWith('stop')) {
      const id = parts.split(/\s+/)[1];
      if (id === 'all') {
        for (const [, w] of this.watchers) w.close?.();
        this.watchers.clear();
        console.log(`${C.green}✔ All watchers stopped.${C.reset}\n`);
        return;
      }
      const w = this.watchers.get(id);
      if (!w) {
        console.log(`${C.red}Unknown watcher id.${C.reset}\n`);
        return;
      }
      w.close?.();
      this.watchers.delete(id);
      console.log(`${C.green}✔ Stopped ${id}${C.reset}\n`);
      return;
    }
    if (!chokidar) {
      console.log(`${C.red}chokidar not installed in ~/.spark-client${C.reset}\n`);
      return;
    }
    // parse: /watch src/**/*.ts --bash 'npm test'  OR --prompt 'summarize change'
    let glob = parts;
    let mode = 'bash';
    let action = 'echo changed: $FILE';
    const bashM = parts.match(/^(.+?)\s+--bash\s+(.+)$/i);
    const promptM = parts.match(/^(.+?)\s+--prompt\s+(.+)$/i);
    if (bashM) {
      glob = bashM[1].trim();
      mode = 'bash';
      action = bashM[2].trim().replace(/^['"]|['"]$/g, '');
    } else if (promptM) {
      glob = promptM[1].trim();
      mode = 'prompt';
      action = promptM[2].trim().replace(/^['"]|['"]$/g, '');
    } else {
      console.log(`${C.yellow}Usage: /watch <glob> --bash 'cmd' | --prompt 'text' | list | stop <id|all>${C.reset}\n`);
      return;
    }
    const id = `w${Date.now().toString(36)}`;
    const watchPath = path.isAbsolute(glob) ? glob : path.join(this.localCwd, glob);
    const watcher = chokidar.watch(watchPath, { ignoreInitial: true, awaitWriteFinish: { stabilityThreshold: 400 } });
    let busy = false;
    watcher.on('all', async (event, file) => {
      if (busy) return;
      busy = true;
      try {
        console.log(`\n${C.brightYellow}👁 watch ${event}${C.reset} ${file}`);
        if (mode === 'bash') {
          const cmd = action.replaceAll('$FILE', file).replaceAll('${FILE}', file);
          await this.cmdBash(cmd);
        } else {
          const prompt = `${action}\n\nFile event: ${event} ${file}`;
          await this.streamChat(prompt);
        }
      } finally {
        busy = false;
      }
    });
    this.watchers.set(id, { glob: watchPath, mode, action, close: () => watcher.close() });
    console.log(`${C.green}✔ Watching ${watchPath} [${id}] (${mode})${C.reset}\n`);
  };

  // ---------- #1 agent tool loop ----------
  proto.agentTools = function agentTools() {
    return [
      {
        type: 'function',
        function: {
          name: 'bash',
          description: 'Run a local bash command on the Mac in the spark cwd. Returns real stdout/stderr.',
          parameters: {
            type: 'object',
            properties: { cmd: { type: 'string' } },
            required: ['cmd'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'spark_bash',
          description: `Run bash on DGX Spark via ssh ${this.sparkAlias || 'flak3dd'} in active workspace (${this.sparkWorkspaceDir || '~/workspaces'}). Real output only.`,
          parameters: {
            type: 'object',
            properties: { cmd: { type: 'string' } },
            required: ['cmd'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'read',
          description: 'Read a local file (utf8).',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              start: { type: 'number' },
              maxLines: { type: 'number' },
            },
            required: ['path'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'write',
          description: 'Write a local file (full contents).',
          parameters: {
            type: 'object',
            properties: { path: { type: 'string' }, content: { type: 'string' } },
            required: ['path', 'content'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'edit',
          description: 'Search/replace in a local file (first occurrence unless all=true).',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              old: { type: 'string' },
              new: { type: 'string' },
              all: { type: 'boolean' },
            },
            required: ['path', 'old', 'new'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'ls',
          description: 'List a local directory.',
          parameters: {
            type: 'object',
            properties: { path: { type: 'string' } },
          },
        },
      },
    ];
  };

  proto.runAgentTool = async function runAgentTool(name, argsJson) {
    let args = {};
    try {
      args = argsJson ? JSON.parse(argsJson) : {};
    } catch {
      return JSON.stringify({ ok: false, error: 'bad JSON args' });
    }
    try {
      if (name === 'bash') {
        const cmd = String(args.cmd || '');
        if (!cmd) return JSON.stringify({ ok: false, error: 'empty cmd' });
        const res = await this.runLocalBash(cmd);
        this.journal({ type: 'agent-bash', cmd, code: res.code });
        return JSON.stringify({
          ok: res.code === 0,
          code: res.code,
          stdout: (res.stdout || '').slice(0, 12000),
          stderr: (res.stderr || '').slice(0, 4000),
        });
      }
      if (name === 'spark_bash') {
        const cmd = String(args.cmd || '');
        const res = await this.runRemoteBash(cmd);
        this.journal({ type: 'agent-spark-bash', cmd, code: res.code });
        return JSON.stringify({
          ok: res.code === 0,
          code: res.code,
          stdout: (res.stdout || '').slice(0, 12000),
          stderr: (res.stderr || '').slice(0, 4000),
        });
      }
      if (name === 'read') {
        const target = this.assertSafeLocalPath(this.resolveLocalPath(args.path), { mustExist: true });
        const text = fs.readFileSync(target, 'utf8');
        const lines = text.split(/\r?\n/);
        const start = Math.max(1, Number(args.start) || 1);
        const maxLines = Math.min(400, Math.max(1, Number(args.maxLines) || 200));
        const slice = lines.slice(start - 1, start - 1 + maxLines);
        return JSON.stringify({ ok: true, path: target, lines: lines.length, content: slice.join('\n') });
      }
      if (name === 'write') {
        const target = this.assertSafeLocalPath(this.resolveLocalPath(args.path), { forWrite: true });
        const before = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
        const bak = `${target}.bak`;
        if (fs.existsSync(target) && !fs.existsSync(bak)) fs.copyFileSync(target, bak);
        fs.writeFileSync(target, String(args.content ?? ''), 'utf8');
        this.trackEditForUndo(target, fs.existsSync(bak) ? bak : null, before);
        this.journal({ type: 'agent-write', path: target });
        return JSON.stringify({ ok: true, path: target, bytes: Buffer.byteLength(String(args.content ?? '')) });
      }
      if (name === 'edit') {
        const target = this.assertSafeLocalPath(this.resolveLocalPath(args.path), { mustExist: true });
        let text = fs.readFileSync(target, 'utf8');
        const old = String(args.old ?? '');
        const neu = String(args.new ?? '');
        if (!old || !text.includes(old)) return JSON.stringify({ ok: false, error: 'old text not found' });
        const before = text;
        const bak = `${target}.bak`;
        if (!fs.existsSync(bak)) fs.copyFileSync(target, bak);
        let count = 0;
        if (args.all) {
          const parts = text.split(old);
          count = parts.length - 1;
          text = parts.join(neu);
        } else {
          text = text.replace(old, neu);
          count = 1;
        }
        fs.writeFileSync(target, text, 'utf8');
        this.trackEditForUndo(target, bak, before);
        this.journal({ type: 'agent-edit', path: target, count });
        return JSON.stringify({ ok: true, path: target, replacements: count });
      }
      if (name === 'ls') {
        const target = this.assertSafeLocalPath(this.resolveLocalPath(args.path || '.'), { mustExist: true });
        const entries = fs.readdirSync(target, { withFileTypes: true }).map((e) => ({
          name: e.name,
          type: e.isDirectory() ? 'dir' : 'file',
        }));
        return JSON.stringify({ ok: true, path: target, entries });
      }
      return JSON.stringify({ ok: false, error: `unknown tool ${name}` });
    } catch (e) {
      return JSON.stringify({ ok: false, error: e.message || String(e) });
    }
  };

  proto.cmdAgent = function cmdAgent(argStr) {
    const a = (argStr || '').trim().toLowerCase();
    if (!a || a === 'status') {
      console.log(`\n${C.bold}agent:${C.reset} ${this.agentMode ? C.green + 'ON' : C.dim + 'OFF'}${C.reset}`);
      console.log(`  tools: bash, spark_bash, read, write, edit, ls\n`);
      return;
    }
    if (a === 'on') {
      this.agentMode = true;
      console.log(`${C.green}✔ Agent mode ON${C.reset} — model may call local/remote tools. No invented results.\n`);
      return;
    }
    if (a === 'off') {
      this.agentMode = false;
      console.log(`${C.dim}○ Agent mode OFF${C.reset}\n`);
      return;
    }
    console.log(`${C.yellow}Usage: /agent on|off|status${C.reset}\n`);
  };
}

/** Minimal unified-diff applier for single-file @@ hunks */
export function applyUnifiedDiff(original, diffText, basenameHint = '') {
  const lines = original.split('\n');
  // Strip diff headers; keep hunks
  const hunks = [];
  let cur = null;
  for (const raw of diffText.replace(/\r\n/g, '\n').split('\n')) {
    if (raw.startsWith('@@')) {
      const m = raw.match(/@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
      if (!m) continue;
      cur = { oldStart: Number(m[1]), lines: [] };
      hunks.push(cur);
      continue;
    }
    if (!cur) continue;
    if (raw.startsWith('\\')) continue; // \ No newline
    if (raw.startsWith('+') || raw.startsWith('-') || raw.startsWith(' ') || raw === '') {
      cur.lines.push(raw);
    }
  }
  if (!hunks.length) {
    // If body looks like full-file replacement without headers, reject
    return null;
  }
  // Apply from bottom to top so offsets stay valid
  const result = lines.slice();
  for (let hi = hunks.length - 1; hi >= 0; hi--) {
    const h = hunks[hi];
    const oldLines = [];
    const newLines = [];
    for (const l of h.lines) {
      if (l.startsWith('-')) oldLines.push(l.slice(1));
      else if (l.startsWith('+')) newLines.push(l.slice(1));
      else if (l.startsWith(' ')) {
        oldLines.push(l.slice(1));
        newLines.push(l.slice(1));
      } else if (l === '') {
        oldLines.push('');
        newLines.push('');
      }
    }
    const start = h.oldStart - 1;
    // fuzzy: find oldLines sequence near start
    let at = start;
    const matchesAt = (idx) => oldLines.every((ol, j) => (result[idx + j] ?? null) === ol);
    if (!matchesAt(at)) {
      let found = -1;
      for (let d = 0; d <= 40; d++) {
        if (matchesAt(start + d)) {
          found = start + d;
          break;
        }
        if (d > 0 && matchesAt(start - d)) {
          found = start - d;
          break;
        }
      }
      if (found < 0) return null;
      at = found;
    }
    result.splice(at, oldLines.length, ...newLines);
  }
  return result.join('\n');
}

function expandGlobSimple(cwd, pattern) {
  // very small glob: **, *, ?
  const abs = path.isAbsolute(pattern) ? pattern : path.join(cwd, pattern);
  if (!pattern.includes('*') && !pattern.includes('?')) {
    return [path.resolve(abs)];
  }
  // Use find via bash for simplicity
  try {
    const { execFileSync } = require('node:child_process');
    // Prefer fast-glob if present
    const fg = tryRequire('fast-glob');
    if (fg) {
      return fg.sync(pattern, { cwd, absolute: true, dot: false });
    }
  } catch {
    /* fall through */
  }
  // naive walk
  const out = [];
  const root = cwd;
  const re = globToRegExp(pattern);
  walk(root, (f, rel) => {
    if (re.test(rel) || re.test(f)) out.push(f);
  });
  return out;
}

function walk(dir, cb, base = dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const full = path.join(dir, e.name);
    const rel = path.relative(base, full);
    if (e.isDirectory()) walk(full, cb, base);
    else cb(full, rel);
  }
}

function globToRegExp(glob) {
  let g = glob.replace(/\\/g, '/');
  // remove leading ./
  g = g.replace(/^\.\//, '');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      re += '.*';
      i++;
      if (g[i + 1] === '/') i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if ('.+^$()[]{}|'.includes(c)) re += '\\' + c;
    else re += c;
  }
  return new RegExp('^' + re + '$');
}

function expandGlob() {
  return [];
}
