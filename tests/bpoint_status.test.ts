import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, generateToken, sessions, shapeBpointStatus } from '../src/server.js';

const STATUS_FILE = path.join(process.cwd(), 'data', 'bpoint_status.json');

describe('shapeBpointStatus', () => {
  it('reports idle when the process table says nothing is running', () => {
    const shaped = shapeBpointStatus(
      { is_running: true, total: 196, completed: 2, results: [{ id: 1 }], logs: ['a'] },
      false
    );
    expect(shaped.is_running).toBe(false);
    expect(shaped.total).toBe(196);
    expect(shaped.completed).toBe(2);
    expect(shaped.results).toHaveLength(1);
    expect(shaped.logs).toEqual(['a']);
  });

  it('reports running when the process is live even if the snapshot says stopped', () => {
    const shaped = shapeBpointStatus({ is_running: false, total: 5, completed: 5 }, true);
    expect(shaped.is_running).toBe(true);
  });

  it('fills defaults for a missing or malformed snapshot', () => {
    for (const snapshot of [null, undefined, {}, [] as any]) {
      const shaped = shapeBpointStatus(snapshot as any, false);
      expect(shaped.is_running).toBe(false);
      expect(shaped.total).toBe(0);
      expect(shaped.completed).toBe(0);
      expect(shaped.current).toBeNull();
      expect(shaped.results).toEqual([]);
      expect(shaped.logs).toEqual([]);
    }
  });

  it('coerces non-array results/logs and non-numeric counters', () => {
    const shaped = shapeBpointStatus(
      { total: '12', completed: 'oops', results: 'nope', logs: null, current: { id: 3 } },
      true
    );
    expect(shaped.total).toBe(12);
    expect(shaped.completed).toBe(0);
    expect(shaped.results).toEqual([]);
    expect(shaped.logs).toEqual([]);
    expect(shaped.current).toEqual({ id: 3 });
  });

  it('drops the in-flight page from an idle snapshot', () => {
    const shaped = shapeBpointStatus({ is_running: true, current: { id: 7, organisation: 'Stale' } }, false);
    expect(shaped.current).toBeNull();
  });
});

describe('GET /api/bpoint/status', () => {
  let backup: string | null = null;

  beforeEach(() => {
    sessions.clear();
    backup = fs.existsSync(STATUS_FILE) ? fs.readFileSync(STATUS_FILE, 'utf-8') : null;
  });

  afterEach(() => {
    if (backup === null) {
      if (fs.existsSync(STATUS_FILE)) fs.unlinkSync(STATUS_FILE);
    } else {
      fs.mkdirSync(path.dirname(STATUS_FILE), { recursive: true });
      fs.writeFileSync(STATUS_FILE, backup);
    }
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/api/bpoint/status');
    expect(res.status).toBe(401);
  });

  it('does not report a stale run as still running', async () => {
    fs.mkdirSync(path.dirname(STATUS_FILE), { recursive: true });
    fs.writeFileSync(
      STATUS_FILE,
      JSON.stringify({ is_running: true, total: 196, completed: 2, current: null, results: [], logs: [] })
    );

    const token = generateToken();
    sessions.add(token);
    const res = await request(app)
      .get('/api/bpoint/status')
      .set('Cookie', `autonomai_session=${token}`);

    expect(res.status).toBe(200);
    expect(res.body.is_running).toBe(false);
    expect(res.body.total).toBe(196);
    expect(res.body.completed).toBe(2);
    expect(Array.isArray(res.body.results)).toBe(true);
    expect(Array.isArray(res.body.logs)).toBe(true);
  });
});

describe('POST /api/bpoint/start', () => {
  it('requires authentication', async () => {
    const res = await request(app).post('/api/bpoint/start').send({});
    expect(res.status).toBe(401);
  });
});
