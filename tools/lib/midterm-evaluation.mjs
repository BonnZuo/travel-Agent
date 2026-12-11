import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import { evaluateCases } from '../../server/evaluation.mjs';

export const revisionScenarios = [
  { id: 'R01', name: '整日锁定后只调整第二天', activityLock: false },
  { id: 'R02', name: '整日与单活动锁定后调整第二天', activityLock: true }
];

const publicContent = value => {
  if (Array.isArray(value)) return value.map(publicContent);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !['id', 'locked'].includes(key)).map(([key, item]) => [key, publicContent(item)]));
};
function assessRevision(before, after, activityId) {
  const first = after.itinerary?.find(day => day.dayNumber === 1);
  const secondBefore = before.itinerary.find(day => day.dayNumber === 2);
  const second = after.itinerary?.find(day => day.dayNumber === 2);
  const originalActivity = secondBefore.activities.find(item => item.id === activityId);
  const checks = [
    { name: '未选日期和锁定整日保留', passed: before.itinerary.filter(day => day.dayNumber !== 2).every(day => isDeepStrictEqual(day, after.itinerary?.find(item => item.dayNumber === day.dayNumber))) },
    { name: '逐日编号、数量与活动数量有效', passed: Array.isArray(after.itinerary) && after.itinerary.length === before.itinerary.length && after.itinerary.every((day, i) => day.dayNumber === before.itinerary[i].dayNumber && day.activities.length >= 2 && day.activities.length <= 4) },
    { name: '第2天内容确有变化（不计内部ID）', passed: Boolean(second) && !isDeepStrictEqual(publicContent(secondBefore), publicContent(second)) }
  ];
  if (activityId) checks.push({ name: '第2天锁定活动完整保留', passed: isDeepStrictEqual(originalActivity, second?.activities.find(item => item.id === activityId)) });
  return checks;
}

export async function evaluateMidtermFlow(cases, { api, mode = 'live', progress = () => {} }) {
  const fixed = await evaluateCases(cases, {
    parse: async (prompt, currentIntent) => { progress('解析固定任务'); return api('/api/trips/parse', { method: 'POST', body: { prompt, currentIntent } }); },
    generate: async intent => {
      progress('生成并保存固定任务行程');
      const { trip } = await api('/api/trips', { method: 'POST', body: intent });
      const generated = await api(`/api/trips/${trip.id}/generate`, { method: 'POST', body: { expectedVersion: trip.version } });
      const restored = (await api(`/api/trips/${trip.id}`)).trip;
      if (!isDeepStrictEqual(restored, generated.trip)) throw new Error('生成后重新读取的保存结果不一致');
      return generated.trip;
    }
  });
  fixed.mode = mode;
  const source = fixed.results.find(item => item.passed && item.generation?.result.itinerary.some(day => day.dayNumber === 2))?.generation.result;
  const revisions = [];
  for (const scenario of revisionScenarios) {
    if (!source) {
      revisions.push({ id: scenario.id, name: scenario.name, status: 'skipped', reason: '固定任务未取得可用于重规划的成功行程', manualGoalReview: 'pending', checks: [] });
      continue;
    }
    progress(`执行 ${scenario.id}：${scenario.name}`);
    const result = { id: scenario.id, name: scenario.name, status: 'failed', checks: [], manualGoalReview: 'pending', instruction: '只调整第二天，保留所有锁定内容，未锁定活动中至少安排一个合适的室内参观活动，并减少步行。' };
    const started = performance.now();
    let before;
    try {
      let { trip } = await api('/api/trips', { method: 'POST', body: { ...source, status: 'ready' } });
      ({ trip } = await api(`/api/trips/${trip.id}/locks`, { method: 'PATCH', body: { dayNumber: 1, locked: true, expectedVersion: trip.version } }));
      let activityId;
      if (scenario.activityLock) {
        activityId = trip.itinerary.find(day => day.dayNumber === 2).activities[0].id;
        ({ trip } = await api(`/api/trips/${trip.id}/locks`, { method: 'PATCH', body: { dayNumber: 2, activityId, locked: true, expectedVersion: trip.version } }));
      }
      before = structuredClone(trip);
      result.before = before;
      const response = await api(`/api/trips/${trip.id}/revisions`, { method: 'POST', body: { instruction: result.instruction, scope: 'days', affectedDayNumbers: [2], expectedVersion: trip.version } });
      result.after = response.trip;
      result.revision = response.revision;
      result.checks = assessRevision(before, response.trip, activityId);
      const restored = (await api(`/api/trips/${trip.id}`)).trip;
      const history = (await api(`/api/trips/${trip.id}/revisions`)).revisions;
      result.checks.push({ name: '保存后重新读取一致', passed: isDeepStrictEqual(restored, response.trip) });
      result.checks.push({ name: '版本递增并保存一条修改记录', passed: response.trip.version === before.version + 1 && history.length === 1 && history[0].id === response.revision?.id });
      result.status = result.checks.every(check => check.passed) ? 'structure_passed' : 'failed';
    } catch (error) {
      result.error = { message: error.message, ...(error.status ? { status: error.status } : {}), ...(error.code ? { code: error.code } : {}) };
      if (before) {
        try {
          const restored = (await api(`/api/trips/${before.id}`)).trip;
          const history = (await api(`/api/trips/${before.id}/revisions`)).revisions;
          result.failureKeptOriginal = isDeepStrictEqual(restored, before) && history.length === 0;
        } catch { result.failureKeptOriginal = null; }
      }
    }
    result.durationMs = Math.round(performance.now() - started);
    revisions.push(result);
  }
  return {
    mode,
    scope: '真实本地API、隔离数据库、模型解析/生成/锁定修改/保存恢复。自动检查结构与保护；修改语义、地图事实及用户体验待另行核验。',
    fixed,
    revisions,
    revisionMetrics: {
      planned: revisionScenarios.length,
      attempted: revisions.filter(item => item.status !== 'skipped').length,
      structurePassed: revisions.filter(item => item.status === 'structure_passed').length,
      structurePassRate: revisions.filter(item => item.status === 'structure_passed').length / revisionScenarios.length,
      semanticReviewed: 0,
      semanticSuccessRate: null
    }
  };
}

export function midtermPlan(cases) {
  const fixedMaximum = cases.reduce((sum, item) => sum + item.steps.length + Number(item.steps.at(-1).expected.isReady), 0);
  return { fixedCases: cases.length, revisionCases: revisionScenarios.length, maximumModelOperations: fixedMaximum + revisionScenarios.length * 2, automaticRetries: 0, database: '独立临时数据库，不写正式旅行数据', semanticReview: '结构检查后由助理或人工核对修改目标，不能由结构通过自动推断' };
}

const escape = text => String(text ?? '').replace(/[&<>"']/g, value => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[value]);
export function renderMidtermReport(report) {
  const row = (a, b, c) => `<tr><td>${escape(a)}</td><td>${escape(b)}</td><td>${escape(c)}</td></tr>`;
  const states = { awaiting_key: '本地核对完成，等待本机配置 AI 密钥', local_failed: '本地检查存在失败，需处理后实测', local_ready: '本地核对完成，尚未运行真实 AI', live_needs_review: '真实调用已记录，修改语义和事实需核对', live_failed: '真实调用存在失败，保留失败记录' };
  const checks = report.localChecks.map(item => row(item.name, item.passed ? '通过' : '失败', `退出码 ${item.exitCode}`)).join('');
  const fixed = report.live?.fixed.results.map(item => row(item.id, item.passed ? '字段/结构通过' : '失败', item.error?.message || `耗时 ${item.durationMs} ms`)).join('') || row('真实固定任务', '未执行', '不会填入成功率或耗时');
  const revisions = report.live?.revisions.map(item => row(item.id, item.status === 'structure_passed' ? '结构通过，目标待核对' : item.status === 'skipped' ? '跳过，保留在计划分母中' : '失败', item.error?.message || item.reason || item.checks.filter(check => !check.passed).map(check => check.name).join('；'))).join('') || row('真实锁定重规划', '未执行', '整日锁定、单活动锁定均未取得模型成绩');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Wanderly 中期核对记录</title><style>body{max-width:1000px;margin:40px auto;padding:0 20px;font:16px/1.7 "Microsoft YaHei",sans-serif;color:#153840}h1{font-size:29px}h2{margin-top:30px;color:#167c80}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d6e1dc;padding:10px;text-align:left;vertical-align:top}th{background:#e8f1ee}.notice{padding:16px;background:#fff5dc}small{color:#52676a}</style><h1>Wanderly 中期核对记录</h1><p>${escape(states[report.state] || report.state)}</p><small>记录日期：${escape(report.date)}；运行编号：${escape(report.runId)}</small><p class="notice">程序检查、模拟浏览器联调、真实模型任务分别记录。结构通过不能替代修改目标、路线事实或用户体验验证。本次真实模型调用上限为 ${report.plan.maximumModelOperations} 次操作（包含可能的汇总），不自动重试。</p><h2>本地检查</h2><table><tr><th>检查</th><th>结果</th><th>说明</th></tr>${checks}</table><h2>真实固定任务</h2><table><tr><th>任务</th><th>状态</th><th>说明</th></tr>${fixed}</table><h2>真实锁定重规划</h2><table><tr><th>任务</th><th>状态</th><th>说明</th></tr>${revisions}</table><p>逐例输入、实际输出、错误、耗时及保护检查保存在同目录 JSON 文件。当前项目正式数据库未被本工具写入。${report.live ? '“真实实测”不代表通过所有质量标准，需结合逐例结果说明。' : '本次没有付费模型调用。'}</p>${report.fatalError ? '<p>'+escape(report.fatalError)+'</p>' : ''}</html>`;
}
