import { readinessReport } from "../server/readiness.mjs";

const report = await readinessReport();
if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
else {
  console.log("Wanderly 环境自检");
  for (const check of report.checks) console.log(`${check.ok ? "通过" : "待处理"}  ${check.name}：${check.detail}`);
  console.log(`模型配置：${report.model}；单次超时：${report.timeoutMs / 1000} 秒。`);
  console.log("本检查不会请求 AI，也不会验证密钥余额或模型服务状态。");
}
process.exitCode = report.aiReady ? 0 : report.localReady ? 2 : 1;
