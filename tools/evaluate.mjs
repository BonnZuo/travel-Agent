import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getAiConfig } from "../server/config.mjs";
import { validateEvaluationCases, evaluateCases } from "../server/evaluation.mjs";

const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--dry-run") continue;
  if (args[index] === "--cases" && args[index + 1] && !args[index + 1].startsWith("--")) { index++; continue; }
  throw new Error("参数无效，只支持 --dry-run 或 --cases 任务文件路径");
}
const casesAt = args.indexOf("--cases");
const casesFile = casesAt >= 0 ? resolve(args[casesAt + 1] || "") : new URL("../evals/cases.json", import.meta.url);
const cases = validateEvaluationCases(JSON.parse(await readFile(casesFile, "utf8")));
const plan = { cases: cases.length, intendedGenerations: cases.filter((item) => item.steps.at(-1).expected.isReady).length, maximumModelOperations: cases.reduce((n, item) => n + item.steps.length + Number(item.steps.at(-1).expected.isReady), 0) };
const config = getAiConfig();
if (args.includes("--dry-run")) console.log(JSON.stringify({ dryRun: true, model: config.model, networkRequests: 0, ...plan, ids: cases.map((item) => item.id) }, null, 2));
else if (!config.apiKey) {
  console.error("尚未配置有效的 DEEPSEEK_API_KEY。请填写 .env.local 后重试；本次未调用 AI、未生成评估成绩。");
  process.exitCode = 2;
} else {
  console.log(`开始真实评估：${plan.cases} 个任务，至多 ${plan.maximumModelOperations} 次模型操作，会使用已配置账户的额度。`);
  const { extractTripIntent, generateItinerary } = await import("../server/planner.mjs");
  const report = await evaluateCases(cases, { parse: extractTripIntent, generate: generateItinerary });
  report.model = config.model;
  const directory = new URL("../data/evaluations/", import.meta.url);
  await mkdir(directory, { recursive: true });
  const target = new URL(new Date().toISOString().replace(/[:.]/g, "-") + ".json", directory);
  await writeFile(target, JSON.stringify(report, null, 2).replaceAll(config.apiKey, "[REDACTED]"), "utf8");
  console.log(JSON.stringify({ ...report.metrics, report: fileURLToPath(target) }, null, 2));
  if (report.metrics.passedCases !== cases.length) process.exitCode = 1;
}
