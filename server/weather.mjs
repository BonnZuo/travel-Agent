import { dateForDay } from "./dates.mjs";

const SOURCE = { name: "Open-Meteo", url: "https://open-meteo.com/", license: "CC BY 4.0", licenseUrl: "https://creativecommons.org/licenses/by/4.0/" };
const VARIABLES = ["weather_code", "temperature_2m_max", "temperature_2m_min", "precipitation_probability_max", "wind_speed_10m_max"];

function failure(message, status = 502, code = "WEATHER_UNAVAILABLE") {
  const error = new Error(message); error.status = status; error.code = code; return error;
}
function badInput(message) { return failure(message, 400, "VALIDATION_ERROR"); }
function coordinate(value, limit, label) {
  if ((typeof value !== "number" && typeof value !== "string") || String(value).trim() === "") throw badInput(`${label}不能为空`);
  const number = Number(value);
  if (!Number.isFinite(number) || Math.abs(number) > limit) throw badInput(`${label}不在有效范围`);
  return number;
}
const validDate = (value) => { try { return typeof value === "string" && dateForDay(value, 1) === value; } catch { return false; } };
const text = (value) => typeof value === "string" ? value.trim().slice(0, 200) : "";

export function cityMapUrl(latitude, longitude) {
  const lat = coordinate(latitude, 90, "纬度"), lon = coordinate(longitude, 180, "经度");
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=12/${lat}/${lon}`;
}

export function weatherLabel(code) {
  if (code === 0) return "晴";
  if ([1, 2, 3].includes(code)) return "少云至多云";
  if ([45, 48].includes(code)) return "雾";
  if ([51, 53, 55].includes(code)) return "毛毛雨";
  if ([56, 57, 66, 67].includes(code)) return "冻雨或冻毛毛雨";
  if ([61, 63, 65].includes(code)) return "雨";
  if ([71, 73, 75, 77].includes(code)) return "雪";
  if ([80, 81, 82].includes(code)) return "阵雨";
  if ([85, 86].includes(code)) return "阵雪";
  if ([95, 96, 99].includes(code)) return "雷暴";
  return "天气状况待确认";
}
function adviceFor(day) {
  const advice = [];
  if (day.precipitationProbability !== null && day.precipitationProbability >= 50) advice.push("降水概率较高，可准备室内备选活动。");
  if (day.windSpeedMax !== null && day.windSpeedMax >= 40) advice.push("风力较大，室外活动前请核对当地最新天气。");
  if ([95, 96, 99].includes(day.weatherCode)) advice.push("有雷暴预报，出发前留意当地天气预警。");
  return advice;
}

function normalizePlaces(payload) {
  if (!payload || typeof payload !== "object" || payload.error || (payload.results !== undefined && !Array.isArray(payload.results))) throw failure("城市查询返回了无法识别的数据，请稍后重试");
  const places = (payload.results || []).filter((place) => place && Number.isInteger(place.id) && text(place.name) && Number.isFinite(place.latitude) && Math.abs(place.latitude) <= 90 && Number.isFinite(place.longitude) && Math.abs(place.longitude) <= 180)
    .slice(0, 5).map((place) => ({ id: place.id, name: text(place.name), admin1: text(place.admin1), country: text(place.country), countryCode: text(place.country_code), latitude: place.latitude, longitude: place.longitude, timezone: text(place.timezone), mapUrl: cityMapUrl(place.latitude, place.longitude) }));
  if (payload.results?.length && !places.length) throw failure("城市结果缺少有效位置，请更换关键词后重试");
  return places;
}

function normalizeForecast(payload) {
  const daily = payload?.daily;
  const dates = daily?.time;
  const units = payload?.daily_units;
  let timezoneValid = false;
  try { if (typeof payload?.timezone === "string") { new Intl.DateTimeFormat("en", { timeZone: payload.timezone }); timezoneValid = true; } } catch { /* Invalid provider timezone. */ }
  if (!Array.isArray(dates) || !dates.length || dates.length > 16 || !timezoneValid || !VARIABLES.every((key) => Array.isArray(daily[key]) && daily[key].length === dates.length)) throw failure("天气数据不完整，请稍后重试");
  if (units?.temperature_2m_min !== "°C" || units?.temperature_2m_max !== "°C" || units?.precipitation_probability_max !== "%" || units?.wind_speed_10m_max !== "km/h") throw failure("天气数据单位无法确认，暂不展示");
  const nullableNumber = (value) => value === null || Number.isFinite(value);
  const days = dates.map((date, index) => {
    const code = daily.weather_code[index], low = daily.temperature_2m_min[index], high = daily.temperature_2m_max[index];
    const rain = daily.precipitation_probability_max[index], wind = daily.wind_speed_10m_max[index];
    if (!validDate(date) || (index > 0 && date <= dates[index - 1]) || !(code === null || Number.isInteger(code)) || ![low, high, rain, wind].every(nullableNumber)
      || (low !== null && high !== null && low > high) || (rain !== null && (rain < 0 || rain > 100)) || (wind !== null && wind < 0)) throw failure("天气数据存在无效日期或数值，暂不展示");
    const day = { date, weatherCode: code, description: weatherLabel(code), temperatureMin: low, temperatureMax: high, precipitationProbability: rain, windSpeedMax: wind };
    day.advice = adviceFor(day); return day;
  });
  return { timezone: payload.timezone, units: { temperature: "°C", precipitationProbability: "%", windSpeed: "km/h" }, days, range: { start: dates[0], end: dates.at(-1) } };
}

export function createWeatherService({ fetchImpl = globalThis.fetch, now = () => Date.now(), timeoutMs = 8000, searchTtlMs = 86_400_000, forecastTtlMs = 600_000, maxEntries = 128 } = {}) {
  const cache = new Map(); const pending = new Map();
  async function requestJson(url) {
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "error", headers: { accept: "application/json" } });
      if (!response.ok) throw failure(response.status === 429 ? "查询较多，请稍后再试" : "天气数据服务暂时不可用，请稍后重试", response.status === 429 ? 503 : 502);
      return await response.json();
    } catch (error) {
      if (error.name === "TimeoutError" || error.name === "AbortError") throw failure("天气查询超时，请稍后重试", 504, "WEATHER_TIMEOUT");
      if (error.code === "WEATHER_UNAVAILABLE") throw error;
      throw failure("暂时无法连接城市或天气数据服务，请稍后重试", 503);
    }
  }
  async function cached(key, ttl, load) {
    const existing = cache.get(key);
    if (existing && now() - existing.time < ttl) return { ...structuredClone(existing.value), fromCache: true };
    if (!pending.has(key)) {
      if (pending.size >= maxEntries) throw failure("查询正在处理中，请稍后重试", 503);
      const promise = (async () => {
        const result = await load();
        const time = now(); const value = { ...result, fetchedAt: new Date(time).toISOString() };
        cache.delete(key);
        while (cache.size >= maxEntries) cache.delete(cache.keys().next().value);
        cache.set(key, { value, time }); return value;
      })();
      pending.set(key, promise);
    }
    const active = pending.get(key);
    try { return { ...structuredClone(await active), fromCache: false }; }
    finally { if (pending.get(key) === active) pending.delete(key); }
  }
  return {
    async search(query) {
      if (typeof query !== "string") throw badInput("请输入城市名称");
      const name = query.normalize("NFKC").trim();
      if (name.length < 2 || name.length > 100) throw badInput("城市名称需为 2 至 100 个字符");
      const result = await cached(`city:${name.toLowerCase()}`, searchTtlMs, async () => {
        const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
        url.search = new URLSearchParams({ name, count: "5", language: "zh", format: "json" });
        return { places: normalizePlaces(await requestJson(url)) };
      });
      return { ...result, source: { ...SOURCE, name: "Open-Meteo / GeoNames", geonamesUrl: "https://www.geonames.org/" } };
    },
    async forecast({ latitude, longitude, date } = {}) {
      const lat = coordinate(latitude, 90, "纬度"), lon = coordinate(longitude, 180, "经度");
      const selectedDate = date || undefined;
      if (selectedDate !== undefined && !validDate(selectedDate)) throw badInput("请选择有效的日期");
      const result = await cached(`weather:${lat}:${lon}`, forecastTtlMs, async () => {
        const url = new URL("https://api.open-meteo.com/v1/forecast");
        url.search = new URLSearchParams({ latitude: String(lat), longitude: String(lon), daily: VARIABLES.join(","), timezone: "auto", forecast_days: "16", temperature_unit: "celsius", wind_speed_unit: "kmh" });
        return normalizeForecast(await requestJson(url));
      });
      const selectedDay = selectedDate ? result.days.find((day) => day.date === selectedDate) || null : null;
      return { ...result, requestedDate: selectedDate || null, dateStatus: !selectedDate ? "not_selected" : selectedDay ? "available" : "outside_forecast", selectedDay, source: { ...SOURCE }, mapUrl: cityMapUrl(lat, lon) };
    }
  };
}
