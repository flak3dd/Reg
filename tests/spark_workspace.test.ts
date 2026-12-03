import { describe, it, expect, vi, beforeEach } from 'vitest';
import { attachUpgrades, wrapSparkCommand } from '../scripts/spark-upgrades.mjs';

interface MockTerminal {
  sparkAlias: string;
  localCwd: string;
  workspaceRoot: string;
  sparkWorkspaceDir: string | null;
  sparkWorkspacesRoot: string;
  _upgradesReady: boolean;
  ensureUpgradeState: () => void;
  saveUpgradeState: () => void;
  journal: (entry: any) => void;
  spawnSparkWorkspace: (opts?: { notify?: boolean }) => Promise<string>;
  cmdWorkspace: (argStr?: string) => Promise<void>;
  runRemoteBash: (command: string, opts?: any) => Promise<any>;
  agentTools: () => any[];
}

class MockTerminal {
  constructor() {
    this.sparkAlias = 'flak3dd';
    this.localCwd = process.cwd();
    this.workspaceRoot = process.cwd();
    this.sparkWorkspaceDir = null;
    this.sparkWorkspacesRoot = '~/workspaces';
    this._upgradesReady = false;
  }
}

const C = {
  reset: '',
  bold: '',
  dim: '',
  cyan: '',
  green: '',
  red: '',
  brightGreen: '',
  brightCyan: '',
};

attachUpgrades(MockTerminal.prototype, C);

describe('Spark Workspace Auto-Spawning & Management', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('attaches workspace upgrade methods to prototype', () => {
    const term = new MockTerminal();
    expect(typeof term.ensureUpgradeState).toBe('function');
    expect(typeof term.spawnSparkWorkspace).toBe('function');
    expect(typeof term.cmdWorkspace).toBe('function');
    expect(typeof term.runRemoteBash).toBe('function');
    expect(typeof term.agentTools).toBe('function');
  });

  it('generates a unique timestamped workspace directory on spark', async () => {
    const term = new MockTerminal();
    term.ensureUpgradeState();

    expect(term.sparkWorkspacesRoot).toBeDefined();

    const spawned = await term.spawnSparkWorkspace({ notify: false });
    expect(spawned).toMatch(/(?:^~\/workspaces|\/workspaces)\/chat_\d{8}_\d{6}_[a-z0-9]+/);
    expect(term.sparkWorkspaceDir).toBe(spawned);
  });

  it('wraps remote commands inside the active spark workspace directory', () => {
    const spawnedDir = '~/workspaces/chat_20260918_050000_abcd';
    const wrapped = wrapSparkCommand('nvidia-smi', spawnedDir);
    expect(wrapped).toBe(`mkdir -p "${spawnedDir}" && cd "${spawnedDir}" && nvidia-smi`);

    const noWrap = wrapSparkCommand('nvidia-smi', null);
    expect(noWrap).toBe('nvidia-smi');
  });

  it('includes the active spark workspace in the spark_bash agent tool description', () => {
    const term = new MockTerminal();
    term.ensureUpgradeState();
    term.sparkWorkspaceDir = '~/workspaces/chat_20260918_050000_xyz1';

    const tools = term.agentTools();
    const sparkBashTool = tools.find((t: any) => t.function?.name === 'spark_bash');
    expect(sparkBashTool).toBeDefined();
    expect(sparkBashTool.function.description).toContain('~/workspaces/chat_20260918_050000_xyz1');
  });

  it('displays local and remote Spark workspaces in cmdWorkspace status', async () => {
    const term = new MockTerminal();
    term.ensureUpgradeState();
    term.sparkWorkspaceDir = '~/workspaces/chat_20260918_123456_test';

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args) => {
      logs.push(args.join(' '));
    });

    await term.cmdWorkspace('status');
    const combined = logs.join('\n');
    expect(combined).toContain('Local Root:');
    expect(combined).toContain('Spark Workspace:');
    expect(combined).toContain('~/workspaces/chat_20260918_123456_test');
    expect(combined).toContain('/workspace new');
  });
});
