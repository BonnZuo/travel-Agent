import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCases } from "./evaluation.mjs";
import { getAiConfig } from "./config.mjs";
import { readinessReport } from "./readiness.mjs";
import { dateForDay } from "./dates.mjs";

const intent = { destinations: ["杭州"], durationDays: 2, travelers: { count: 2 }, preferences: { pace: "balanced" } };
const expected = { isReady: true, count: 2, durationDays: 2 };
const task = (id, prompt = "两个人去杭州两天") => ({ id, steps: [{ prompt, expected }] });
const assessment = () => ({ intent: structuredClone(intent), isReady: true, missingFields: [] });

test("请求失败的评估任务不会从成功率和字段评分分母中删除", async () => {
  const report = await evaluateCases([task("good"), task("failed", "失败任务")], {
    parse: async (prompt) => { if (prompt === "失败任务") throw new Error("service unavailable"); return assessment(); },
    generate: async () => ({ itinerary: [{ dayNumber: 1 }, { dayNumber: 2 }] })
  });
  assert.equal(report.metrics.cases, 2); assert.equal(report.metrics.passedCases, 1);
  assert.equal(report.metrics.generationCompletionRate, 0.5); assert.equal(report.metrics.fieldAccuracy, 0.5);
  assert.equal(report.metrics.expectedFields, 6); assert.equal(report.results[1].passed, false);
});
test("缺失字段任务正确追问即可通过且不调用生成", async () => {
  let generations = 0;
  const report = await evaluateCases([{ id: "missing", steps: [{ prompt: "去杭州两天", expected: { isReady: false, missingFields: ["travelers"] } }] }], {
    parse: async () => ({ ...assessment(), isReady: false, missingFields: ["travelers"] }),
    generate: async () => { generations++; }
  });
  assert.equal(report.metrics.passedCases, 1); assert.equal(generations, 0);
  assert.equal(report.metrics.generationCompletionRate, null); assert.equal(report.metrics.medianGenerationMs, null);
});
test("多轮任务传递上一轮确认状态而非重新开始", async () => {
  let calls = 0;
  const report = await evaluateCases([{ id: "followup", steps: [{ prompt: "初始需求", expected }, { prompt: "补充需求", expected }] }], {
    parse: async (_prompt, current) => { if (calls++) assert.deepEqual(current, intent); else assert.equal(current, undefined); return assessment(); },
    generate: async () => ({ itinerary: [{}, {}] })
  });
  assert.equal(report.metrics.passedCases, 1); assert.equal(report.metrics.modelOperations, 3);
});
test("评估解析不符合预期时不继续浪费一次生成请求", async () => {
  let generations = 0;
  const report = await evaluateCases([task("wrong")], {
    parse: async () => ({ ...assessment(), intent: { ...intent, travelers: { count: 5 } } }),
    generate: async () => { generations++; }
  });
  assert.equal(generations, 0); assert.equal(report.metrics.generationCompletionRate, 0);
  assert.equal(report.results[0].steps[0].checks.find((check) => check.field === "count").passed, false);
});
test("任务集重复 ID 在任何模型操作之前被拒绝", async () => {
  let calls = 0;
  await assert.rejects(() => evaluateCases([task("same"), task("same")], { parse: async () => { calls++; }, generate: async () => { calls++; } }), /重复/);
  assert.equal(calls, 0);
});
test("生成天数错误记为失败并保留错误记录", async () => {
  const report = await evaluateCases([task("bad-days")], { parse: async () => assessment(), generate: async () => ({ itinerary: [{}] }) });
  assert.equal(report.metrics.generationSuccesses, 0); assert.equal(report.metrics.passedCases, 0);
  assert.match(report.results[0].error.message, /天数/);
});
test("模板占位密钥不会被当作真实配置", () => {
  for (const value of ["", "  ", "your_api_key_here", " YOUR_API_KEY_HERE ", "changeme"]) assert.equal(getAiConfig({ DEEPSEEK_API_KEY: value }).apiKey, undefined);
});
test("自检只报告密钥是否配置 不输出密钥且不请求网络", async () => {
  const key = "local-unit-secret-do-not-log";
  const report = await readinessReport({ env: { DEEPSEEK_API_KEY: key }, version: "24.16.0" });
  assert.equal(report.aiReady, true); assert.equal(report.networkRequests, 0);
  assert.equal(JSON.stringify(report).includes(key), false);
});

test("同一进程反复自检不会因重复 Schema ID 被误判为损坏", async () => {
  const first = await readinessReport({ env: {}, version: "24.16.0" });
  const second = await readinessReport({ env: {}, version: "24.16.0" });
  assert.equal(first.localReady, true); assert.equal(second.localReady, true);
  assert.equal(first.aiReady, false); assert.equal(second.aiReady, false);
});
test("日历计算跨月闰年且不将未知日期伪装成精确日期", () => {
  assert.equal(dateForDay("2028-02-28", 3), "2028-03-01");
  assert.equal(dateForDay("2026-12-31", 2), "2027-01-01");
  assert.equal(dateForDay(undefined, 2), undefined);
  assert.throws(() => dateForDay("2026-02-29", 2), (error) => error.status === 400);
  assert.throws(() => dateForDay("9999-12-31", 2), (error) => error.status === 400);
});
