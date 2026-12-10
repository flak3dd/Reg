/**
 * Auth session tokens. In-memory Set with optional JSON persistence
 * so a process restart does not log everyone out.
 * Persistence is skipped under Vitest so tests stay isolated.
 */
import fs from 'fs';
import path from 'path';

const persistEnabled = !process.env.VITEST;

export class TokenSet {
  private inner = new Set<string>();
  private file: string | null = null;

  configure(dataDir: string): void {
    this.file = persistEnabled ? path.join(dataDir, 'sessions.json') : null;
    this.load();
  }

  add(token: string): this {
    this.inner.add(token);
    this.save();
    return this;
  }

  has(token: string): boolean {
    return this.inner.has(token);
  }

  delete(token: string): boolean {
    const ok = this.inner.delete(token);
    if (ok) this.save();
    return ok;
  }

  clear(): void {
    this.inner.clear();
    this.save();
  }

  get size(): number {
    return this.inner.size;
  }

  private load(): void {
    if (!this.file || !fs.existsSync(this.file)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const tokens: string[] = Array.isArray(raw?.tokens) ? raw.tokens : [];
      this.inner = new Set(tokens.filter(t => typeof t === 'string' && t.length > 0));
    } catch {
      this.inner = new Set();
    }
  }

  private save(): void {
    if (!this.file) return;
    try {
      const dir = path.dirname(this.file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ tokens: [...this.inner] }), 'utf8');
    } catch {
      /* non-fatal */
    }
  }
}

export const sessions = new TokenSet();
