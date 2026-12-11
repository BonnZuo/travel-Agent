import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const directory = await mkdtemp(join(tmpdir(), "wanderly-weather-live-"));
const query = process.argv.slice(2).join(" ") || "杭州, 浙江";
const server = spawn(process.execPath, ["server/index.mjs"], {
  cwd: project, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, DEEPSEEK_API_KEY: "", PORT: "0", TRAVEL_AGENT_HOST: "127.0.0.1", DATABASE_PATH: join(directory, "test.db"), UPLOADS_PATH: join(directory, "uploads") }
});
server.stderr.on("data", () => {});
try {
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("本地服务未能启动")), 5000);
    server.once("error", (error) => { clearTimeout(timer); reject(error); });
    server.once("exit", () => { clearTimeout(timer); reject(new Error("本地服务提前退出")); });
    server.stdout.on("data", (chunk) => { const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
  });
  async function get(path) {
    const response = await fetch(base + path, { signal: AbortSignal.timeout(20000) });
    const body = await response.json(); if (!response.ok) throw new Error(body.error || "查询失败"); return body;
  }
  const health = await get("/api/health"); assert.equal(health.aiConfigured, false);
  const cities = await get("/api/places/search?q=" + encodeURIComponent(query));
  if (cities.places.length !== 1) throw new Error("核验要求唯一地点，请使用 城市,地区 形式限定范围");
  const place = cities.places[0];
  const params = new URLSearchParams({ latitude: String(place.latitude), longitude: String(place.longitude) });
  const initial = await get("/api/weather?" + params);
  assert.ok(initial.days.length > 0); assert.equal(initial.dateStatus, "not_selected"); assert.equal(initial.fromCache, false);
  params.set("date", initial.days[Math.min(1, initial.days.length - 1)].date);
  const selected = await get("/api/weather?" + params);
  assert.equal(selected.dateStatus, "available"); assert.equal(selected.fromCache, true); assert.equal(selected.fetchedAt, initial.fetchedAt);
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
  const report = { date, kind: "本地应用 API 连接真实 Open-Meteo / GeoNames 服务；没有 AI 密钥或付费 AI 请求", aiConfigured: false, query, place, forecastDays: initial.days.length, range: initial.range, timezone: initial.timezone, fetchedAt: initial.fetchedAt, selectedDay: selected.selectedDay, cacheVerified: true, source: selected.source, status: "passed" };
  const reports = new URL("../docs/verification/", import.meta.url); await mkdir(reports, { recursive: true });
  await writeFile(new URL(date + "-weather-live.json", reports), JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (server.exitCode === null) { const stopped = new Promise((resolve) => server.once("exit", resolve)); server.kill(); await stopped; }
}
