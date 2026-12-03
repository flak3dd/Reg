import { describe, it, expect, afterEach } from 'vitest';
import { startScript, stopScript } from '../src/server.js';

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 6000): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return predicate();
}

describe('startScript / stopScript', () => {
  let key: string | null = null;
  let pid: number | null = null;

  afterEach(() => {
    if (pid && isAlive(pid)) {
      try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch {} }
    }
  });

  it('starts a child, exposes its pid, and refuses a duplicate start', () => {
    key = 'test-child';
    const child = process.execPath;
    const started = startScript(key, child, ['-e', 'setInterval(() => {}, 1000)']);
    expect(started.success).toBe(true);
    pid = started.pid ?? null;
    expect(pid).toBeGreaterThan(0);
    expect(isAlive(pid!)).toBe(true);

    const duplicate = startScript(key, child, ['-e', 'setInterval(() => {}, 1000)']);
    expect(duplicate.success).toBe(false);
    expect(duplicate.message).toContain('already running');
  });

  it('stop kills the child and frees the slot for the next run', async () => {
    key = 'test-stop';
    const child = process.execPath;
    const started = startScript(key, child, ['-e', 'setInterval(() => {}, 1000)']);
    expect(started.success).toBe(true);
    pid = started.pid ?? null;
    expect(pid).toBeGreaterThan(0);

    expect(stopScript(key).success).toBe(true);
    expect(await waitFor(() => !isAlive(pid!))).toBe(true);

    // The close handler unregisters the run, so the same key starts again cleanly.
    expect(await waitFor(() => startScript(key!, child, ['-e', 'setInterval(() => {}, 1000)']).success)).toBe(true);
    expect(stopScript(key).success).toBe(true);
  });

  it('reports a non-running key instead of pretending to stop it', () => {
    const result = stopScript('definitely-not-running');
    expect(result.success).toBe(false);
    expect(result.message).toContain('not running');
  });
});
