import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { pythonExecutable } from '../src/python.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));

describe('pythonExecutable', () => {
  it('returns venv python when the project venv exists', () => {
    const root = path.resolve(testDir, '..');
    const got = pythonExecutable(root);
    const venv3 = path.join(root, 'venv', 'bin', 'python3');
    const venv = path.join(root, 'venv', 'bin', 'python');
    if (fs.existsSync(venv3) || fs.existsSync(venv)) {
      expect(got === venv3 || got === venv).toBe(true);
    } else {
      expect(got).toBe('python3');
    }
  });

  it('falls back to python3 when root has no venv', () => {
    expect(pythonExecutable('/tmp/definitely-missing-rego-venv')).toBe('python3');
  });

  it('runs rego_finder.py --help successfully', async () => {
    const { spawnSync } = await import('child_process');
    const root = path.resolve(testDir, '..');
    const py = pythonExecutable(root);
    const res = spawnSync(py, ['ppsr/rego_finder.py', '--help'], { cwd: root, encoding: 'utf8' });
    expect(res.status).toBe(0);
  });

  it('runs rego_finder.py --start and writes status', async () => {
    const { spawn } = await import('child_process');
    const root = path.resolve(testDir, '..');
    const py = pythonExecutable(root);
    const proc = spawn(py, ['ppsr/rego_finder.py', '--start', '--workers', '1'], { cwd: root });
    let stdout = '';
    let stderr = '';
    proc.stdout?.on('data', d => { stdout += d.toString(); });
    proc.stderr?.on('data', d => { stderr += d.toString(); });

    await new Promise(r => setTimeout(r, 4000));
    proc.kill('SIGINT');
    await new Promise(r => setTimeout(r, 1000));
    expect(stdout).toContain('[REGO]');
  }, 10000);
});
