/**
 * Process runner for spawning TypeScript/Python automation scripts.
 *
 * Owns the shared process registry (processes / spawnedGroups / logBuffers)
 * so both the Express server and the node CLI can start/stop child workers
 * without bootstrapping the full server.
 *
 * server.ts re-exports these symbols for backward compatibility with tests
 * that import from '../src/server.js'.
 */

import { spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { pythonExecutable, ppsrRunnerDir } from './python.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const PYTHON = pythonExecutable(rootDir);
const PPSR_RUNNER_DIR = ppsrRunnerDir(rootDir);

// ── Shared registries ────────────────────────────────────────────────────────
export const processes = new Map<
  string,
  { process: ChildProcess; status: string; startTime: number }
>();
export const spawnedGroups = new Map<string, { pid: number; startedAt: number }>();
export const logBuffers = new Map<string, string[]>();

// ── Broadcast hook ───────────────────────────────────────────────────────────
// No-op by default. server.ts overrides this with the WebSocket broadcast
// so CLI runs do not need a WS server to function.
let broadcastHook: (msg: unknown) => void = () => {};
export function setBroadcastHook(fn: (msg: unknown) => void): void {
  broadcastHook = fn || (() => {});
}
function broadcast(msg: unknown): void {
  try {
    broadcastHook(msg);
  } catch {}
}

// ── Log buffer helper ────────────────────────────────────────────────────────
export function appendToLogBuffer(processKey: string, line: string) {
  if (!logBuffers.has(processKey)) {
    logBuffers.set(processKey, []);
  }
  const buffer = logBuffers.get(processKey)!;
  buffer.push(line);
  if (buffer.length > 300) {
    buffer.shift();
  }
}

// ── Spawn helpers ────────────────────────────────────────────────────────────
export function startScript(key: string, cmd: string, args: string[]) {
  if (processes.has(key)) {
    return { success: false, message: `${key} is already running` };
  }

  // Clear log buffer for a fresh run
  logBuffers.set(key, []);

  // shell:false — cmd/args are fixed allowlisted strings from our handlers (not user shell).
  // detached:true on POSIX puts the child in its own process group, so Stop can signal
  // the whole tree (npx → tsx → node → browser). Without it, SIGINT only hits the npm
  // wrapper, the real worker survives and two runs thrash the same status/results files.
  const resolvedCmd = cmd === 'python3' ? PYTHON : cmd;
  const env: Record<string, string | undefined> = { ...process.env };
  // PPSR scripts live in the sibling ppsr/ directory; PYTHONPATH lets them resolve
  // `from ppsr.run import ...` regardless of cwd.
  if (resolvedCmd === PYTHON) {
    env.PYTHONPATH = '/Users/adminuser/r';
  }
  const proc = spawn(resolvedCmd, args, {
    cwd: rootDir,
    shell: false,
    detached: process.platform !== 'win32',
    env,
  });
  if (proc.pid) spawnedGroups.set(key, { pid: proc.pid, startedAt: Date.now() });
  processes.set(key, { process: proc, status: 'running', startTime: Date.now() });

  const logHandler = (data: Buffer, stream: 'stdout' | 'stderr') => {
    const text = data.toString();
    const lines = text.split('\n');
    lines.forEach((line) => {
      if (line.trim()) {
        const timestampedLine = `[${new Date().toLocaleTimeString()}] ${line}`;
        appendToLogBuffer(key, timestampedLine);
        broadcast({
          type: 'log',
          process: key,
          stream,
          line: timestampedLine,
        });
      }
    });
  };

  proc.stdout?.on('data', (data) => logHandler(data, 'stdout'));
  proc.stderr?.on('data', (data) => logHandler(data, 'stderr'));

  proc.on('error', (err) => {
    if (processes.get(key)?.process !== proc) return; // superseded by a newer run
    processes.delete(key);
    console.error(`Process ${key} spawn error:`, err.message);
    const errLine = `[${new Date().toLocaleTimeString()}] Process error: ${err.message}`;
    appendToLogBuffer(key, errLine);
    broadcast({
      type: 'status',
      process: key,
      status: 'error',
      error: err.message,
    });
  });

  proc.on('close', (code) => {
    // A late close from a previous run must not untrack the run that replaced it.
    if (processes.get(key)?.process !== proc) return;
    processes.delete(key);
    broadcast({
      type: 'status',
      process: key,
      status: 'stopped',
      exitCode: code,
    });
    console.log(`Process ${key} exited with code ${code}`);
  });

  broadcast({
    type: 'status',
    process: key,
    status: 'running',
    startTime: Date.now(),
  });

  return { success: true, pid: proc.pid };
}

export function stopScript(key: string) {
  const procInfo = processes.get(key);
  const pid = procInfo?.process.pid ?? spawnedGroups.get(key)?.pid;

  if (!pid) {
    return { success: false, message: `${key} is not running` };
  }

  // Handle process termination cleanly
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', pid.toString(), '/f', '/t']);
    return { success: true };
  }

  try {
    // Negative pid → signal the whole detached group (npx + tsx + node + chromium).
    // Falls back to the single pid for groups spawned before detached was enabled.
    try {
      process.kill(-pid, 'SIGINT');
    } catch {
      process.kill(pid, 'SIGINT');
    }
    setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
    }, 5000).unref();
  } catch (e: any) {
    return { success: false, message: e?.message || `failed to stop ${key}` };
  }

  return { success: true };
}
