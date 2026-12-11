import assert from "node:assert/strict";
import test from "node:test";
import { createWeatherService, cityMapUrl } from "./weather.mjs";

const places = () => ({ results: [
  { id: 1808926, name: "杭州", admin1: "浙江", country: "中国", country_code: "CN", latitude: 30.29365, longitude: 120.16142, timezone: "Asia/Shanghai" },
  { id: 6976333, name: "杭州", admin1: "四川", country: "中国", country_code: "CN", latitude: 30.06517, longitude: 102.19527, timezone: "Asia/Shanghai" }
] });
const forecast = () => ({
  timezone: "Asia/Shanghai", daily_units: { temperature_2m_min: "°C", temperature_2m_max: "°C", precipitation_probability_max: "%", wind_speed_10m_max: "km/h" },
  daily: { time: ["2026-10-25", "2026-10-26"], weather_code: [51, 0], temperature_2m_min: [16.8, 0], temperature_2m_max: [24.3, 20], precipitation_probability_max: [75, 0], wind_speed_10m_max: [21.3, 0] }
});
const response = (value) => ({ ok: true, status: 200, json: async () => value });
const position = { latitude: 30.29365, longitude: 120.16142 };

test("同名城市保留多个地区供用户确认并提供城市地图链接", async () => {
  const service = createWeatherService({ fetchImpl: async (url) => { assert.equal(url.hostname, "geocoding-api.open-meteo.com"); return response(places()); } });
  const result = await service.search("杭州");
  assert.equal(result.places.length, 2); assert.deepEqual(result.places.map((place) => place.admin1), ["浙江", "四川"]);
  assert.match(result.places[0].mapUrl, /^https:\/\/www\.openstreetmap\.org\//);
  assert.match(result.fetchedAt, /Z$/); assert.equal(result.fromCache, false);
});
test("空城市结果是空列表而不是伪造默认地点", async () => {
  const service = createWeatherService({ fetchImpl: async () => response({}) });
  assert.deepEqual((await service.search("不存在的城市")).places, []);
});
test("无效查询和坐标在外部请求之前被拒绝", async () => {
  let calls = 0; const service = createWeatherService({ fetchImpl: async () => { calls++; throw new Error("should not call"); } });
  for (const query of [null, "", "杭", "x".repeat(101)]) await assert.rejects(() => service.search(query), (error) => error.status === 400);
  for (const value of [{}, { latitude: "", longitude: "0" }, { latitude: 91, longitude: 0 }, { latitude: 0, longitude: Infinity }, { ...position, date: "2026-02-31" }]) await assert.rejects(() => service.forecast(value), (error) => error.status === 400);
  assert.equal(calls, 0);
});
test("天气按目的地当地日期返回 0 度和 0 降雨不变成缺失值", async () => {
  const service = createWeatherService({ fetchImpl: async (url) => { assert.equal(url.searchParams.get("timezone"), "auto"); assert.equal(url.searchParams.get("forecast_days"), "16"); return response(forecast()); } });
  const result = await service.forecast({ ...position, date: "2026-10-26" });
  assert.equal(result.timezone, "Asia/Shanghai"); assert.equal(result.dateStatus, "available");
  assert.equal(result.selectedDay.temperatureMin, 0); assert.equal(result.selectedDay.precipitationProbability, 0);
  assert.equal(result.selectedDay.windSpeedMax, 0); assert.equal(result.selectedDay.description, "晴");
});
test("远期和过去日期不套用近期预报", async () => {
  const service = createWeatherService({ fetchImpl: async () => response(forecast()) });
  for (const date of ["2026-01-01", "2027-05-01"]) {
    const result = await service.forecast({ ...position, date });
    assert.equal(result.dateStatus, "outside_forecast"); assert.equal(result.selectedDay, null);
    assert.equal(result.requestedDate, date); assert.equal(result.range.start, "2026-10-25");
  }
});
test("未选精确日期时仅提供近期预报 不推断用户出行日期", async () => {
  const service = createWeatherService({ fetchImpl: async () => response(forecast()) });
  const result = await service.forecast(position); assert.equal(result.dateStatus, "not_selected"); assert.equal(result.selectedDay, null);
});
test("降水较高时给出备选参考且保留来源和查询时间", async () => {
  const service = createWeatherService({ fetchImpl: async () => response(forecast()) });
  const result = await service.forecast({ ...position, date: "2026-10-25" });
  assert.ok(result.selectedDay.advice.some((advice) => advice.includes("室内")));
  assert.equal(result.source.name, "Open-Meteo"); assert.equal(result.source.license, "CC BY 4.0"); assert.ok(result.fetchedAt);
});
test("缺测数据保持 null 未识别天气码不会猜成晴天", async () => {
  const data = forecast(); data.daily.temperature_2m_min[0] = null; data.daily.precipitation_probability_max[0] = null; data.daily.weather_code[0] = 999;
  const service = createWeatherService({ fetchImpl: async () => response(data) });
  const result = await service.forecast({ ...position, date: "2026-10-25" });
  assert.equal(result.selectedDay.temperatureMin, null); assert.equal(result.selectedDay.precipitationProbability, null);
  assert.equal(result.selectedDay.description, "天气状况待确认");
});
test("缓存跨不同查询日期复用 但选中日不会串到另一次查询", async () => {
  let calls = 0; const service = createWeatherService({ fetchImpl: async () => { calls++; return response(forecast()); } });
  const first = await service.forecast({ ...position, date: "2026-10-25" }); first.days[0].temperatureMin = 999;
  const second = await service.forecast({ ...position, date: "2026-10-26" });
  assert.equal(calls, 1); assert.equal(second.fromCache, true); assert.equal(second.selectedDay.date, "2026-10-26");
  assert.equal(second.days[0].temperatureMin, 16.8); assert.equal(second.fetchedAt, first.fetchedAt);
});
test("过期缓存更新查询时间而不是永远沿用旧天气", async () => {
  let time = Date.UTC(2026, 9, 25), calls = 0;
  const service = createWeatherService({ now: () => time, forecastTtlMs: 100, fetchImpl: async () => { calls++; return response(forecast()); } });
  const first = await service.forecast(position); time += 101; const second = await service.forecast(position);
  assert.equal(calls, 2); assert.equal(second.fromCache, false); assert.notEqual(first.fetchedAt, second.fetchedAt);
});
test("并发查询同一位置合并外部请求", async () => {
  let calls = 0; const service = createWeatherService({ fetchImpl: async () => { calls++; await new Promise((done) => setTimeout(done, 5)); return response(forecast()); } });
  await Promise.all([service.forecast(position), service.forecast(position), service.forecast(position)]); assert.equal(calls, 1);
});
test("异常数组 单位 日期和温度范围不能作为有效预报展示", async () => {
  for (const mutate of [
    (data) => { data.daily.temperature_2m_min.pop(); }, (data) => { data.daily_units.temperature_2m_max = "°F"; },
    (data) => { data.daily.time[1] = data.daily.time[0]; }, (data) => { data.daily.temperature_2m_min[0] = 99; },
    (data) => { data.daily.precipitation_probability_max[0] = 101; }, (data) => { data.timezone = "Invalid/Timezone"; }
  ]) {
    const data = forecast(); mutate(data); const service = createWeatherService({ fetchImpl: async () => response(data) });
    await assert.rejects(() => service.forecast(position), (error) => error.status === 502 && error.code === "WEATHER_UNAVAILABLE");
  }
});
test("供应商超时返回可重试错误 不写入假天气", async () => {
  let calls = 0; const service = createWeatherService({ fetchImpl: async () => { calls++; if (calls === 1) { const error = new Error("timed out"); error.name = "TimeoutError"; throw error; } return response(forecast()); } });
  await assert.rejects(() => service.forecast(position), (error) => error.status === 504 && error.code === "WEATHER_TIMEOUT");
  assert.equal((await service.forecast(position)).fromCache, false); assert.equal(calls, 2);
});
test("城市查询损坏或供应商限流有明确错误", async () => {
  const invalid = createWeatherService({ fetchImpl: async () => response({ results: "bad" }) });
  await assert.rejects(() => invalid.search("杭州"), (error) => error.status === 502);
  const limited = createWeatherService({ fetchImpl: async () => ({ ok: false, status: 429 }) });
  await assert.rejects(() => limited.search("杭州"), (error) => error.status === 503 && /稍后/.test(error.message));
});
test("缓存有容量上限且地图坐标零值有效", async () => {
  let calls = 0; const service = createWeatherService({ maxEntries: 1, fetchImpl: async () => { calls++; return response(places()); } });
  await service.search("杭州"); await service.search("苏州"); await service.search("杭州"); assert.equal(calls, 3);
  assert.match(cityMapUrl(0, 0), /mlat=0&mlon=0/); assert.throws(() => cityMapUrl(null, 0), (error) => error.status === 400);
});
