/**
 * Resolve the Python interpreter for spawned PPSR/rego workers.
 * The real ppsr/run.py lives in the sibling ppsr/ directory (outside this
 * dashboard project), with its own .venv containing the playwright dependency.
 * Prefer that .venv interpreter; fall back to the project venv, then system python3.
 */
import fs from 'fs';
import path from 'path';

export function pythonExecutable(rootDir: string): string {
  // Sibling ppsr directory (the real run.py lives here)
  const ppsrDir = path.resolve(rootDir, '../ppsr');
  const ppsrVenv = path.join(ppsrDir, '.venv', 'bin', 'python3');
  if (fs.existsSync(ppsrVenv)) return ppsrVenv;

  const candidates = [
    path.join(rootDir, 'venv', 'bin', 'python3'),
    path.join(rootDir, 'venv', 'bin', 'python'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return 'python3';
}

export function ppsrRunnerDir(rootDir: string): string {
  return path.resolve(rootDir, '../ppsr');
}
