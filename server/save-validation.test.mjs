import { registerIsolatedAccount, authenticatedFetch } from "../tools/test-support/account.mjs";
import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

let server, directory, base, cookie;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), "wanderly-save-validation-"));
  server = spawn(process.execPath, ["server/index.mjs"], {
    cwd: fileURLToPath(new URL("../", import.meta.url)), windowsHide: true,
    env: { ...process.env, PORT: "0", TRAVEL_AGENT_HOST: "127.0.0.1", DATABASE_PATH: join(directory, "test.db"), UPLOADS_PATH: join(directory, "uploads"), DEEPSEEK_API_KEY: "" }, stdio: ["ignore", "pipe", "pipe"]
  });
  base = await new Promise((done, reject) => {
    const timeout = setTimeout(() => reject(new Error("test server did not start")), 5000);
    server.once("error", reject);
    server.stdout.on("data", (chunk) => { const m = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/); if (m) { clearTimeout(timeout); done(m[0]); } });
  });
  cookie = await registerIsolatedAccount(base);
});
after(async () => {
  if (server && server.exitCode === null) { const stopped = new Promise((r) => server.once("exit", r)); server.kill(); await stopped; }
  if (directory) {
    const child = relative(resolve(tmpdir()), resolve(directory));
    assert.ok(child && !child.startsWith("..") && !isAbsolute(child) && directory.includes("wanderly-save-validation-"));
    await rm(directory, { recursive: true, force: true });
  }
});
const preferences = { interests: [], pace: "balanced", avoid: [], constraints: [] };
async function call(path, body, method = "POST") {
  const response = await authenticatedFetch(cookie, base + path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
async function get(id) { return (await (await authenticatedFetch(cookie, `${base}/api/trips/${id}`)).json()).trip; }
async function draft() {
  const result = await call("/api/trips", { originalPrompt: "杭州两天，1人", destinations: ["杭州"], durationDays: 2, travelers: { count: 1 }, preferences });
  assert.equal(result.status, 201); return result.data.trip;
}
const itinerary = () => [1, 2].map((dayNumber) => ({
  id: `day-${dayNumber}`, dayNumber, date: `第 ${dayNumber} 天`, city: "杭州", theme: "慢游", locked: false,
  activities: [1, 2].map((i) => ({ id: `activity-${dayNumber}-${i}`, title: `活动${i}`, category: "nature", timeSlot: i === 1 ? "morning" : "afternoon", durationMinutes: 60, notes: [], reservationRequired: false, locked: false })),
  estimatedBudget: { min: 50, max: 100, currency: "CNY" }
}));
async function ready() {
  const original = await draft();
  const response = await call(`/api/trips/${original.id}`, { itinerary: itinerary(), status: "ready", expectedVersion: original.version }, "PATCH");
  assert.equal(response.status, 200, JSON.stringify(response.data)); return response.data.trip;
}

test("手动保存缺少活动 notes 时拒绝且保持旧版本和数据", async () => {
  const original = await ready(); const bad = structuredClone(original.itinerary); delete bad[0].activities[0].notes;
  const result = await call(`/api/trips/${original.id}`, { itinerary: bad, expectedVersion: original.version }, "PATCH");
  assert.equal(result.status, 400); assert.equal(result.data.code, "VALIDATION_ERROR"); assert.deepEqual(await get(original.id), original);
});
test("手动行程拒绝重复 ID 重复日号和不匹配天数", async () => {
  const original = await ready();
  const mutations = [
    (days) => { days[1].activities[0].id = days[0].activities[0].id; },
    (days) => { days[1].dayNumber = 1; },
    (days) => { days.pop(); },
    (days) => { days[1].id = days[0].id; }
  ];
  for (const mutate of mutations) {
    const days = structuredClone(original.itinerary); mutate(days);
    const result = await call(`/api/trips/${original.id}`, { itinerary: days, expectedVersion: original.version }, "PATCH");
    assert.equal(result.status, 400); assert.deepEqual(await get(original.id), original);
  }
});
test("手动保存拒绝混合币种 倒置费用和不合法时间", async () => {
  const original = await ready();
  for (const mutate of [
    (days) => { days[1].estimatedBudget.currency = "USD"; },
    (days) => { days[0].estimatedBudget.min = 500; },
    (days) => { days[0].activities[0].startTime = "29:00"; }
  ]) {
    const days = structuredClone(original.itinerary); mutate(days);
    const result = await call(`/api/trips/${original.id}`, { itinerary: days, expectedVersion: original.version }, "PATCH");
    assert.equal(result.status, 400); assert.deepEqual(await get(original.id), original);
  }
});
test("修改出发日期时同步每日日期和结束日期", async () => {
  const original = await ready();
  const result = await call(`/api/trips/${original.id}`, { startDate: "2026-11-30", expectedVersion: original.version }, "PATCH");
  assert.equal(result.status, 200); assert.equal(result.data.trip.endDate, "2026-12-01");
  assert.deepEqual(result.data.trip.itinerary.map((day) => day.date), ["2026-11-30", "2026-12-01"]);
  assert.deepEqual(result.data.trip.itinerary.map((day) => day.activities), original.itinerary.map((day) => day.activities));
});
test("未指定或清空精确日期时不存虚构日期和中文占位日期", async () => {
  const original = await ready(); assert.ok(original.itinerary.every((day) => day.date === undefined));
  const dated = await call(`/api/trips/${original.id}`, { startDate: "2028-02-28", expectedVersion: original.version }, "PATCH");
  assert.equal(dated.status, 200); assert.equal(dated.data.trip.endDate, "2028-02-29");
  const cleared = await call(`/api/trips/${original.id}`, { startDate: "", expectedVersion: dated.data.trip.version }, "PATCH");
  assert.equal(cleared.status, 200); assert.equal(cleared.data.trip.endDate, undefined); assert.ok(cleared.data.trip.itinerary.every((day) => day.date === undefined));
});
test("有行程时修改天数不能保留不匹配的旧日程", async () => {
  const original = await ready();
  const result = await call(`/api/trips/${original.id}`, { durationDays: 3, expectedVersion: original.version }, "PATCH");
  assert.equal(result.status, 400); assert.deepEqual(await get(original.id), original);
});
test("不能把空草稿标为已生成", async () => {
  const original = await draft(); const result = await call(`/api/trips/${original.id}`, { status: "ready" }, "PATCH");
  assert.equal(result.status, 400); assert.deepEqual(await get(original.id), original);
});
test("null 数组和原始 JSON 值返回 400 而非 500", async () => {
  for (const body of [null, [], 12, "文本"]) {
    const result = await call("/api/trips/parse", body);
    assert.equal(result.status, 400); assert.equal(result.data.code, "VALIDATION_ERROR");
  }
});
test("补充需求的无效日期在调用 AI 前被拒绝", async () => {
  const result = await call("/api/trips/parse", { prompt: "改成两个人", currentIntent: { destinations: ["杭州"], durationDays: 2, travelers: { count: 1 }, preferences, startDate: "2026-02-31" } });
  assert.equal(result.status, 400); assert.equal(result.data.code, "VALIDATION_ERROR");
});
test("中文和表情被分在不同请求块时仍完整保存", async () => {
  const prompt = "杭州🌸两天";
  const buffer = Buffer.from(JSON.stringify({ originalPrompt: prompt, destinations: ["杭州"], durationDays: 2, travelers: { count: 1 }, preferences }));
  const split = buffer.indexOf(Buffer.from("🌸")) + 1;
  const result = await new Promise((done, reject) => {
    const req = httpRequest(base + "/api/trips", { method: "POST", headers: { "content-type": "application/json", "content-length": buffer.length, cookie } }, (res) => {
      const chunks = []; res.on("data", (data) => chunks.push(data)); res.on("end", () => done({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks)) }));
    });
    req.on("error", reject); req.write(buffer.subarray(0, split)); setTimeout(() => req.end(buffer.subarray(split)), 20);
  });
  assert.equal(result.status, 201); assert.equal(result.data.trip.originalPrompt, prompt);
});
test("请求上限按 UTF8 字节数计算", async () => {
  const result = await call("/api/trips/parse", { prompt: "旅".repeat(400000) });
  assert.equal(result.status, 400); assert.match(result.data.error, /exceeds/);
});

test("保存地点坐标及分段交通时保留已声明的数据契约字段", async () => {
  const original = await ready(); const days = structuredClone(original.itinerary);
  Object.assign(days[0].activities[0], {
    place: { name: "测试景点", latitude: 30.2, longitude: 120.1 },
    travelFromPrevious: { mode: "walk", from: { name: "测试起点" }, to: { name: "测试景点" }, durationMinutes: 10, estimatedCost: { min: 0, max: 0, currency: "CNY" } }
  });
  const response = await call(`/api/trips/${original.id}`, { itinerary: days, expectedVersion: original.version }, "PATCH");
  assert.equal(response.status, 200); assert.deepEqual(response.data.trip.itinerary[0].activities[0].place, days[0].activities[0].place);
  assert.deepEqual((await get(original.id)).itinerary[0].activities[0].travelFromPrevious, days[0].activities[0].travelFromPrevious);
});
