import { registerIsolatedAccount, authenticatedFetch } from "../test-support/account.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateMidtermFlow } from '../lib/midterm-evaluation.mjs';

test('隔离应用通过真实本地API验证解析、生成、双层锁定、版本和保存恢复；模型使用测试模拟', async () => {
  const project = fileURLToPath(new URL('../../', import.meta.url));
  const directory = await mkdtemp(join(tmpdir(), 'wanderly-midterm-integration-'));
  const server = spawn(process.execPath, ['--import', new URL('../test-support/mock-upstream.mjs', import.meta.url).href, 'server/index.mjs'], {
    cwd: project, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DEEPSEEK_API_KEY: 'test-placeholder-never-sent', PORT: '0', TRAVEL_AGENT_HOST: '127.0.0.1', DATABASE_PATH: join(directory, 'test.db'), UPLOADS_PATH: join(directory, 'uploads') }
  });
  server.stderr.on('data', () => {});
  try {
    const base = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('测试应用启动超时')), 5000);
      server.once('error', error => { clearTimeout(timer); reject(error); });
      server.once('exit', () => { clearTimeout(timer); reject(new Error('测试应用提前退出')); });
      server.stdout.on('data', chunk => { const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
    });
    const cookie = await registerIsolatedAccount(base);
    const api = async (path, options = {}) => {
      const response = await authenticatedFetch(cookie, base + path, { method: options.method || 'GET', headers: { 'content-type': 'application/json' }, ...(options.body ? { body: JSON.stringify(options.body) } : {}), signal: AbortSignal.timeout(5000) });
      const body = await response.json();
      if (!response.ok) throw new Error(`${response.status}: ${body.error}`);
      return body;
    };
    const cases = [{ id: 'E-integration', steps: [
      { prompt: '从上海去苏州玩两天，人均1000', expected: { isReady: false, destinations: ['苏州'], durationDays: 2, count: 0 } },
      { prompt: '两个人', expected: { isReady: true, destinations: ['苏州'], durationDays: 2, count: 2 } }
    ] }];
    const report = await evaluateMidtermFlow(cases, { api, mode: 'test' });
    assert.equal(report.mode, 'test');
    assert.equal(report.fixed.metrics.passedCases, 1, JSON.stringify(report.fixed.results));
    assert.equal(report.revisionMetrics.structurePassed, 2, JSON.stringify(report.revisions));
    assert.equal(report.revisionMetrics.semanticSuccessRate, null);
    assert.ok(report.revisions.every(item => item.checks.every(check => check.passed)));
    const trips = (await api('/api/trips')).trips;
    assert.equal(trips.length, 3);
    assert.equal(trips.filter(trip => trip.itinerary[0].locked).length, 2);
  } finally {
    if (server.exitCode === null) { const stopped = new Promise(resolve => server.once('exit', resolve)); server.kill(); await stopped; }
  }
});
