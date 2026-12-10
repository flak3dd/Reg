/**
 * Superserve Sandbox Runner
 *
 * Provides high-level orchestration for running automated Playwright checkouts,
 * license plate scanners, and PPSR government lookups inside isolated
 * Firecracker MicroVMs via @superserve/sdk.
 */

import { Sandbox } from '@superserve/sdk';
import * as fs from 'fs';
import * as path from 'path';
import dotenv from 'dotenv';

dotenv.config();

export interface SandboxConfig {
  name?: string;
  timeoutMinutes?: number;
  apiKey?: string;
  previewAccess?: 'public' | 'private';
}

export interface RunCommandOptions {
  timeoutMs?: number;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  signal?: AbortSignal;
}

export class SuperserveRunner {
  private sandbox: Sandbox | null = null;
  private isAlive = false;

  constructor(private config: SandboxConfig = {}) {}

  /**
   * Boot an isolated Firecracker microVM sandbox.
   */
  async init(): Promise<Sandbox> {
    const apiKey = this.config.apiKey || process.env.SUPERSERVE_API_KEY;
    if (!apiKey) {
      throw new Error(
        'Missing SUPERSERVE_API_KEY. Please add it to your .env file or export it.'
      );
    }

    console.log(`[Superserve] Launching microVM sandbox: ${this.config.name || 'worker-sandbox'}...`);
    this.sandbox = await Sandbox.create({
      name: this.config.name || `regoops-${Date.now()}`,
      apiKey,
      previewAccess: this.config.previewAccess || 'private',
    });

    this.isAlive = true;
    console.log(`[Superserve] Sandbox ready (ID: ${(this.sandbox as any).id || 'active'}).`);
    return this.sandbox;
  }

  /**
   * Run a shell command inside the microVM with optional real-time streaming.
   */
  async exec(command: string, options: RunCommandOptions = {}) {
    if (!this.sandbox || !this.isAlive) {
      throw new Error('Sandbox is not running. Call init() first.');
    }

    console.log(`[Superserve] > ${command}`);
    return await this.sandbox.commands.run(command, {
      onStdout: options.onStdout || ((data) => process.stdout.write(data)),
      onStderr: options.onStderr || ((data) => process.stderr.write(data)),
      timeoutMs: options.timeoutMs || 180_000,
      signal: options.signal,
    });
  }

  /**
   * Upload a local file into the microVM virtual filesystem.
   */
  async uploadFile(localPath: string, remotePath: string): Promise<void> {
    if (!this.sandbox || !this.isAlive) throw new Error('Sandbox is not running.');
    const content = fs.readFileSync(localPath);
    await this.sandbox.files.write(remotePath, content);
  }

  /**
   * Upload text or JSON directly into the microVM.
   */
  async writeText(remotePath: string, content: string): Promise<void> {
    if (!this.sandbox || !this.isAlive) throw new Error('Sandbox is not running.');
    await this.sandbox.files.write(remotePath, content);
  }

  /**
   * Download a file from the microVM and save it locally.
   */
  async downloadFile(remotePath: string, localDestPath: string): Promise<void> {
    if (!this.sandbox || !this.isAlive) throw new Error('Sandbox is not running.');
    const buffer = await this.sandbox.files.read(remotePath);
    const dir = path.dirname(localDestPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(localDestPath, Buffer.from(buffer));
    console.log(`[Superserve] Downloaded ${remotePath} → ${localDestPath}`);
  }

  /**
   * Read file content from the microVM as string.
   */
  async readText(remotePath: string): Promise<string> {
    if (!this.sandbox || !this.isAlive) throw new Error('Sandbox is not running.');
    return await this.sandbox.files.readText(remotePath);
  }

  /**
   * Terminate and destroy the microVM sandbox cleanly.
   */
  async destroy(): Promise<void> {
    if (this.sandbox && this.isAlive) {
      console.log('[Superserve] Tearing down microVM sandbox...');
      try {
        await this.sandbox.kill();
      } catch (err: any) {
        console.warn(`[Superserve] Warning during teardown: ${err.message}`);
      } finally {
        this.isAlive = false;
        this.sandbox = null;
        console.log('[Superserve] Sandbox destroyed.');
      }
    }
  }
}
