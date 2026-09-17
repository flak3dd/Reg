import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

export const currentDir = path.dirname(fileURLToPath(import.meta.url));
export const rootDir = path.resolve(currentDir, '..');
export const scanDir = path.join(rootDir, 'logs', 'bpoint_scan');
export const resultsDir = path.join(rootDir, 'results', 'bpoint');
export const screenshotsDir = path.join(rootDir, 'screenshots', 'bpoint');

export interface FieldInfo {
  tag: string;
  type: string;
  id: string;
  name: string;
  placeholder: string;
  value: string;
  visible: boolean;
  label: string;
  options?: string[];
}

export interface PageRow {
  id: number;
  org: string;
  url: string;
  fields: string;
}

export function ensureScanDir(): void {
  if (!fs.existsSync(scanDir)) fs.mkdirSync(scanDir, { recursive: true });
}

export function parseBPointMd(): PageRow[] {
  const mdPath = path.join(rootDir, 'bpoint', 'All 74 BPoint Payment Pages — URLs and Fields.md');
  if (!fs.existsSync(mdPath)) {
    console.error(`ERROR: BPoint pages file not found: ${mdPath}`);
    return [];
  }
  const content = fs.readFileSync(mdPath, 'utf-8');
  const lines = content.split('\n').filter(l => l.trim().startsWith('|') && !l.includes('---') && !l.includes('#'));
  const pages: PageRow[] = [];
  for (const line of lines) {
    const cols = line.split('|').map(c => c.trim()).filter(c => c);
    if (cols.length < 6) continue;
    const id = parseInt(cols[0]);
    if (isNaN(id)) continue;
    pages.push({ id, org: cols[1], url: cols[2], fields: cols[3] });
  }
  return pages;
}

export function safeCSSId(id: string): string {
  if (!id) return '';
  // Escape CSS special characters so arbitrary IDs can be used in selectors.
  return id.replace(/([!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, '\\$1');
}

export function idSelector(id: string): string {
  if (!id) return '';
  return `[id="${id.replace(/"/g, '\\"')}"]`;
}

export function cssAttr(name: string, value: string): string {
  if (!value) return '';
  return `[${name}="${value.replace(/"/g, '\\"')}"]`;
}

export function validateBPointURL(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`Invalid URL: ${url}`);
  }
  if (u.protocol !== 'https:') throw new Error(`URL must use HTTPS: ${url}`);
  if (!u.hostname.toLowerCase().includes('bpoint.com.au')) {
    throw new Error(`URL must be a BPoint host (bpoint.com.au): ${url}`);
  }
  return url.replace(/\/$/, '');
}

export function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>(resolve => setTimeout(() => resolve(fallback), ms))]);
}
