// Test process only. Never imported by the normal application entry point.
const range = (min, max) => ({ min, max, currency: "CNY" });
const budget = (min, max) => ({ totalPerPerson: range(min * 5, max * 5), ...Object.fromEntries(["transport", "accommodation", "food", "activities", "contingency"].map(key => [key, range(min, max)])) });
const activity = (title, timeSlot = "morning") => ({ title, category: "attraction", timeSlot, durationMinutes: 60, reason: "这是联调示例数据", notes: ["仅用于测试，非实际出游建议"], reservationRequired: false });
const recommendations = { accommodationAreas: [], transportation: [] };
function plan(city = "杭州") {
  return { title: `联调测试${city}行程`, budgetSummary: budget(10, 20), recommendations,
    itinerary: [1, 2].map(dayNumber => ({ dayNumber, city, theme: `联调第${dayNumber}天`, activities: [activity(`测试活动${dayNumber}A`), activity(`测试活动${dayNumber}B`, "afternoon")], estimatedBudget: range(20, 40), walkingDistanceKm: 2, transitMinutes: 15, transportationNotes: ["联调估算"], tip: "测试数据" })) };
}
globalThis.fetch = async (url, options) => {
  const target = new URL(url);
  if (target.hostname === "geocoding-api.open-meteo.com") {
    const name = target.searchParams.get("name");
    if (name === "失败测试") throw new Error("mock network failure");
    return { ok: true, status: 200, json: async () => name === "无结果测试" ? {} : ({ results: [
      { id: 1808926, name: "杭州", admin1: "浙江", country: "中国", country_code: "CN", latitude: 30.29365, longitude: 120.16142, timezone: "Asia/Shanghai" },
      { id: 6976333, name: "杭州", admin1: "四川", country: "中国", country_code: "CN", latitude: 30.06517, longitude: 102.19527, timezone: "Asia/Shanghai" }
    ] }) };
  }
  if (target.hostname === "api.open-meteo.com") {
    if (target.searchParams.get("latitude") === "30.06517") { const error = new Error("mock timeout"); error.name = "TimeoutError"; throw error; }
    return { ok: true, status: 200, json: async () => ({
      timezone: "Asia/Shanghai", daily_units: { temperature_2m_min: "°C", temperature_2m_max: "°C", precipitation_probability_max: "%", wind_speed_10m_max: "km/h" },
      daily: { time: ["2026-10-25", "2026-10-26"], weather_code: [51, 0], temperature_2m_min: [16.8, 0], temperature_2m_max: [24.3, 20], precipitation_probability_max: [75, 0], wind_speed_10m_max: [21.3, 0] }
    }) };
  }
  if (url !== "https://api.deepseek.com/responses") throw new Error("External calls are disabled in this test process");
  const body = JSON.parse(options.body); const name = body.text.format.name;
  let payload;
  if (name === "travel_intent") {
    const input = JSON.parse(body.input); const hasPrevious = Boolean(input.currentIntent);
    payload = { origin: "上海", destinations: ["苏州"], travelTiming: "十月", durationDays: 2,
      travelers: { count: hasPrevious ? 2 : 0, tripType: "friends" }, budget: { hasBudget: true, perPerson: 1000, currency: "CNY" },
      preferences: { interests: ["园林"], pace: "relaxed", avoid: [], constraints: ["少走路"] }, followUpQuestions: hasPrevious ? [] : ["一共几个人？"], updatedFields: hasPrevious ? ["travelers.count"] : [] };
  } else if (name === "travel_itinerary") {
    const current = JSON.parse(body.input.split("\n").slice(1).join("\n"));
    payload = plan(current.destinations[0]);
  } else if (name === "travel_itinerary_revision") {
    const input = JSON.parse(body.input);
    payload = { ...plan(), changeSummary: ["修改第二天"] };
    payload.itinerary[0].city = "不应保存的错误城市";
    payload.itinerary[1].activities = [activity("新增联调活动"), activity("联调休息", "afternoon")];
    if (input.instruction.includes("invalid-output")) delete payload.itinerary[1].activities[0].notes;
  } else if (name === "travel_itinerary_summary") {
    payload = { budgetSummary: budget(20, 40), recommendations };
  } else if (name === "travel_note_summary") {
    const notes = JSON.parse(body.input);
    payload = { points: [{ text: "一条网友经验提到湖边晚上比较安静", sources: [notes[0].source] }] };
  } else if (name === "travel_checklist") {
    payload = { items: ["证件", "预订", "行李", "健康", "支付", "其他"].map((label, i) => ({ title: `联调准备${label}`, category: ["documents", "booking", "packing", "health", "money", "other"][i], reason: "联调示例" })) };
  } else throw new Error(`Unexpected model operation ${name}`);
  return { ok: true, status: 200, json: async () => ({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(payload) }] }] }) };
};
