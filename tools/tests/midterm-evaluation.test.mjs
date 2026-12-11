import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { evaluateMidtermFlow, midtermPlan, renderMidtermReport } from '../lib/midterm-evaluation.mjs';

const intent = { originalPrompt: '两个人去杭州两天', destinations: ['杭州'], durationDays: 2, travelers: { count: 2 }, preferences: { pace: 'balanced' } };
const cases = [{ id: 'E-test', steps: [{ prompt: intent.originalPrompt, expected: { isReady: true, durationDays: 2, count: 2 } }] }];
const clone = value => structuredClone(value);
function fixture({ failGenerate = false, failRevise = false, noChange = false, corruptProtectedDay = false, corruptReadback = false } = {}) {
  const trips = new Map(), histories = new Map(); let nextId = 0, revisions = 0;
  const initial = () => [1, 2].map(dayNumber => ({ id: `day${dayNumber}`, dayNumber, city: '杭州', theme: '慢游', locked: false, activities: [1, 2].map(n => ({ id: `d${dayNumber}-a${n}`, title: `活动${dayNumber}-${n}`, locked: false })) }));
  return {
    get revisionCalls() { return revisions; },
    api: async (path, { body } = {}) => {
      if (path === '/api/trips/parse') return { intent: clone(intent), isReady: true, missingFields: [] };
      if (path === '/api/trips') {
        const id = `trip${++nextId}`;
        const trip = { ...clone(body), id, version: 1, itinerary: body.itinerary ? clone(body.itinerary) : [] };
        trips.set(id, trip); histories.set(id, []); return { trip: clone(trip) };
      }
      const match = path.match(/^\/api\/trips\/([^/]+)(?:\/(generate|locks|revisions))?$/);
      assert.ok(match, path);
      const [, id, operation] = match;
      const trip = trips.get(id);
      if (operation === 'generate') {
        if (failGenerate) throw new Error('供应商生成失败');
        trip.itinerary = initial(); trip.version++; trip.status = 'ready'; return { trip: clone(trip) };
      }
      if (operation === 'locks') {
        const day = trip.itinerary.find(item => item.dayNumber === body.dayNumber);
        if (body.activityId) day.activities.find(item => item.id === body.activityId).locked = body.locked;
        else day.locked = body.locked;
        trip.version++; return { trip: clone(trip) };
      }
      if (operation === 'revisions' && body) {
        revisions++;
        if (failRevise) { const error = new Error('供应商超时'); error.status = 504; throw error; }
        const day = trip.itinerary.find(item => item.dayNumber === 2);
        if (noChange) day.activities.forEach(item => { if (!item.locked) item.id += '-new-id'; });
        else { day.theme = '调整后的安排'; day.activities.push({ id: 'new-unlocked', title: '室内参观', locked: false }); }
        if (corruptProtectedDay) trip.itinerary[0].city = '错误城市';
        trip.version++;
        const revision = { id: `revision-${id}`, version: trip.version, previousVersion: trip.version - 1 };
        histories.set(id, [revision]); return { trip: clone(trip), revision };
      }
      if (operation === 'revisions') return { revisions: clone(histories.get(id)) };
      const result = clone(trip);
      if (corruptReadback && histories.get(id).length) result.title = '读取结果与保存不一致';
      return { trip: result };
    }
  };
}

test('真实流程报告将结构检查与修改语义评价分开，并验证保存与历史', async () => {
  const api = fixture();
  const report = await evaluateMidtermFlow(cases, { api: api.api, mode: 'test' });
  assert.equal(report.mode, 'test');
  assert.equal(report.fixed.metrics.passedCases, 1);
  assert.equal(report.revisionMetrics.structurePassed, 2);
  assert.equal(report.revisionMetrics.semanticSuccessRate, null);
  assert.ok(report.revisions.every(item => item.manualGoalReview === 'pending'));
});

test('修改失败仍保留在分母中，同时核验旧数据和修改记录没有变化', async () => {
  const api = fixture({ failRevise: true });
  const report = await evaluateMidtermFlow(cases, { api: api.api, mode: 'test' });
  assert.equal(report.revisionMetrics.attempted, 2);
  assert.equal(report.revisionMetrics.structurePassRate, 0);
  assert.ok(report.revisions.every(item => item.failureKeptOriginal && item.status === 'failed'));
});

test('没有生成成功的源行程时不浪费重规划请求，跳过任务仍保留计划分母', async () => {
  const api = fixture({ failGenerate: true });
  const report = await evaluateMidtermFlow(cases, { api: api.api, mode: 'test' });
  assert.equal(api.revisionCalls, 0);
  assert.equal(report.revisionMetrics.planned, 2);
  assert.equal(report.revisionMetrics.attempted, 0);
  assert.equal(report.revisionMetrics.structurePassRate, 0);
  assert.ok(report.revisions.every(item => item.status === 'skipped'));
});

test('仅改变内部活动ID而没有改变内容，不能被当作有效修改通过', async () => {
  const api = fixture({ noChange: true });
  const report = await evaluateMidtermFlow(cases, { api: api.api, mode: 'test' });
  assert.equal(report.revisionMetrics.structurePassed, 0);
  assert.ok(report.revisions.every(item => item.checks.some(check => check.name.includes('确有变化') && !check.passed)));
});

test('破坏锁定整日或保存后读取漂移，报告均不能标为结构通过', async () => {
  for (const options of [{ corruptProtectedDay: true }, { corruptReadback: true }]) {
    const api = fixture(options);
    const report = await evaluateMidtermFlow(cases, { api: api.api, mode: 'test' });
    assert.equal(report.revisionMetrics.structurePassed, 0);
  }
});

test('默认六任务加两次可能二次汇总的重规划，上限为15次且不自动重试', async () => {
  const actual = JSON.parse(await readFile(new URL('../../evals/cases.json', import.meta.url), 'utf8'));
  assert.equal(midtermPlan(actual).maximumModelOperations, 15);
  assert.equal(midtermPlan(actual).automaticRetries, 0);
});

test('未执行真实任务的阅读报告明确待配置，错误信息不成为可执行HTML', () => {
  const html = renderMidtermReport({ state: 'awaiting_key', date: '2026-10-25', runId: 'test', plan: { maximumModelOperations: 15 }, localChecks: [], live: null, fatalError: '<script>alert(1)</script>' });
  assert.match(html, /本次没有付费模型调用/);
  assert.match(html, /未执行/);
  assert.ok(!html.includes('<script>'));
});
