/**
 * Prefer the project venv interpreter so spawned PPSR/rego workers
 * match Docker PATH=/app/venv/bin.
 */
import fs from 'fs';
import path from 'path';

export function pythonExecutable(rootDir: string): string {
  const candidates = [
    path.join(rootDir, 'venv', 'bin', 'python3'),
    path.join(rootDir, 'venv', 'bin', 'python'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return 'python3';
}
