import { registerIsolatedAccount, authenticatedFetch } from "./test-support/account.mjs";
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { getAiConfig } from '../server/config.mjs';
import { readinessReport } from '../server/readiness.mjs';
import { validateEvaluationCases } from '../server/evaluation.mjs';
import { evaluateMidtermFlow, midtermPlan, renderMidtermReport } from './lib/midterm-evaluation.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
if (args.some(arg => !['--live', '--dry-run'].includes(arg)) || args.length !== new Set(args).size || (args.includes('--live') && args.includes('--dry-run'))) throw new Error('只支持无参数的本地核对、--dry-run 或 --live 真实实测');
const cases = validateEvaluationCases(JSON.parse(await readFile(new URL('../evals/cases.json', import.meta.url), 'utf8')));
const plan = midtermPlan(cases);
if (args.includes('--dry-run')) { console.log(JSON.stringify({ dryRun: true, networkRequests: 0, ...plan }, null, 2)); process.exit(0); }
const config = getAiConfig();
const redact = value => config.apiKey ? String(value).replaceAll(config.apiKey, '[REDACTED]') : String(value);
const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const directory = join(project, 'data', 'midterm', runId);
await mkdir(directory, { recursive: true });
const report = { date, runId, plan, mode: args.includes('--live') ? 'live_requested' : 'local_only', state: 'local_failed', model: config.model, configuration: { model: config.model, reasoningEffort: config.reasoningEffort, timeoutMs: config.timeoutMs }, localChecks: [], live: null };
async function run(name, nodeArgs) {
  console.log(`正在核对：${name}`);
  const result = await new Promise(resolve => {
    const child = spawn(process.execPath, nodeArgs, { cwd: project, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    child.stdout.on('data', c => chunks.push(c)); child.stderr.on('data', c => chunks.push(c));
    const timer = setTimeout(() => { child.kill(); }, 90000);
    child.once('error', error => { clearTimeout(timer); resolve({ exitCode: -1, output: error.message }); });
    child.once('close', code => { clearTimeout(timer); resolve({ exitCode: code ?? -1, output: Buffer.concat(chunks).toString('utf8') }); });
  });
  const target = `${report.localChecks.length + 1}.txt`;
  await writeFile(join(directory, target), redact(result.output), 'utf8');
  report.localChecks.push({ name, passed: result.exitCode === 0, exitCode: result.exitCode, evidence: target });
  console.log(`${result.exitCode === 0 ? '通过' : '失败'}：${name}`);
}
let server;
try {
  await run('结构与界面检查', ['server/validate.mjs']);
  await run('既有程序测试', ['--test', 'server/*.test.mjs']);
  await run('中期评估工具的失败与保护检查', ['--test', 'tools/tests/*.test.mjs']);
  await run('浏览器与本地接口联调（模拟上游）', ['tools/browser-smoke.mjs']);
  report.readiness = await readinessReport();
  if (report.localChecks.every(item => item.passed) && report.readiness.localReady) {
    report.state = config.apiKey ? 'local_ready' : 'awaiting_key';
    if (args.includes('--live') && config.apiKey) {
      console.log(`开始真实 AI 实测，至多 ${plan.maximumModelOperations} 次模型操作，使用当前账户额度；不自动重试。`);
      const sandbox = await mkdtemp(join(tmpdir(), 'wanderly-midterm-live-'));
      server = spawn(process.execPath, ['server/index.mjs'], { cwd: project, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: '0', TRAVEL_AGENT_HOST: '127.0.0.1', DATABASE_PATH: join(sandbox, 'midterm.db'), UPLOADS_PATH: join(sandbox, 'uploads') } });
      server.stderr.on('data', () => {});
      const base = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('隔离的本地服务未能启动')), 10000);
        server.once('error', error => { clearTimeout(timer); reject(error); });
        server.once('exit', () => { clearTimeout(timer); reject(new Error('隔离的本地服务提前退出')); });
        server.stdout.on('data', chunk => { const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
      });
      const cookie = await registerIsolatedAccount(base);
      async function api(path, options = {}) {
        const response = await authenticatedFetch(cookie, base + path, { method: options.method || 'GET', headers: { 'content-type': 'application/json' }, ...(options.body ? { body: JSON.stringify(options.body) } : {}), signal: AbortSignal.timeout(config.timeoutMs * 2 + 15000) });
        const body = await response.json();
        if (!response.ok) { const error = new Error(body.error || '接口请求失败'); error.status = response.status; error.code = body.code; throw error; }
        return body;
      }
      report.live = await evaluateMidtermFlow(cases, { api, progress: text => console.log(text) });
      report.state = report.live.fixed.metrics.passedCases === cases.length && report.live.revisionMetrics.structurePassed === 2 ? 'live_needs_review' : 'live_failed';
    }
  }
} catch (error) { report.fatalError = redact(error.message); report.state = report.mode === 'live_requested' && config.apiKey ? 'live_failed' : 'local_failed'; }
finally {
  if (server && server.exitCode === null) { const stopped = new Promise(resolve => server.once('exit', resolve)); server.kill(); await stopped; }
  await writeFile(join(directory, '中期核对结果.json'), redact(JSON.stringify(report, null, 2)), 'utf8');
  await writeFile(join(directory, '中期核对结果.html'), redact(renderMidtermReport(report)), 'utf8');
  console.log(`结果：${report.state}\n报告：${join(directory, '中期核对结果.html')}`);
  if (report.state === 'awaiting_key') console.log('本机尚未配置有效密钥，没有调用真实 AI；配置后可由助理继续实测、排错和更新汇报材料。');
  process.exitCode = ['local_failed', 'live_failed'].includes(report.state) ? 1 : report.state === 'awaiting_key' ? 2 : 0;
}
