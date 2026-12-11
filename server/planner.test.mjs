import assert from "node:assert/strict";
import test from "node:test";
import { extractTripIntent, generateChecklist, reviseItinerary } from "./planner.mjs";

const baseIntent = (overrides = {}) => ({
  origin: "济南",
  destinations: ["新疆"],
  travelTiming: "十月",
  durationDays: 7,
  travelers: { count: 2, tripType: "friends" },
  budget: { perPerson: 5000, currency: "CNY", hasBudget: true },
  preferences: { interests: ["自然"], pace: "balanced", avoid: [], constraints: [] },
  followUpQuestions: [],
  updatedFields: [],
  ...overrides
});

async function withMockedDeepSeek(payload, run) {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test-key";
  const queue = Array.isArray(payload) ? [...payload] : null;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ output_text: JSON.stringify(queue ? queue.shift() : payload) })
  });
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = originalKey;
  }
}

test("完整需求由 AI 解析后可直接生成", { concurrency: false }, async () => {
  await withMockedDeepSeek(baseIntent(), async () => {
    const result = await extractTripIntent("十月份从济南去新疆旅游，两个人，人均5000，大概7天行程");
    assert.equal(result.isReady, true);
    assert.deepEqual(result.missingFields, []);
    assert.equal(result.intent.travelers.count, 2);
    assert.equal(result.intent.durationDays, 7);
    assert.equal(result.intent.budget.perPerson, 5000);
    assert.equal(result.intent.travelers.tripType, "friends");
  });
});

test("缺失核心字段时返回 AI 追问而不标记为可生成", { concurrency: false }, async () => {
  await withMockedDeepSeek(baseIntent({
    origin: "",
    destinations: [],
    durationDays: 0,
    travelers: { count: 0, tripType: "friends" },
    budget: { perPerson: 0, currency: "CNY", hasBudget: false },
    followUpQuestions: ["想去哪里？", "大概安排几天？"]
  }), async () => {
    const result = await extractTripIntent("帮我规划一次旅行");
    assert.equal(result.isReady, false);
    assert.deepEqual(result.missingFields, ["destinations", "durationDays", "travelers"]);
    assert.deepEqual(result.followUpQuestions, ["想去哪里？", "大概安排几天？"]);
  });
});

test("补充需求只更新用户明确修改的人数", { concurrency: false }, async () => {
  const currentIntent = {
    originalPrompt: "十月份从济南去新疆旅游，两个人，人均5000，大概7天行程",
    origin: "济南",
    destinations: ["新疆"],
    travelTiming: "十月",
    durationDays: 7,
    travelers: { count: 2, tripType: "friends" },
    budget: { perPerson: 5000, currency: "CNY", categories: {} },
    preferences: { interests: ["自然"], pace: "balanced", avoid: [], constraints: [] }
  };
  await withMockedDeepSeek(baseIntent({ travelers: { count: 3, tripType: "friends" }, updatedFields: ["travelers.count"] }), async () => {
    const result = await extractTripIntent("改成 3 个人", currentIntent);
    assert.equal(result.intent.travelers.count, 3);
    assert.deepEqual(result.intent.destinations, ["新疆"]);
    assert.equal(result.intent.durationDays, 7);
    assert.deepEqual(result.changedFields, ["travelers"]);
  });
});

test("DeepSeek 超时时返回可识别的 504 错误", { concurrency: false }, async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  const originalTimeout = process.env.DEEPSEEK_TIMEOUT_MS;
  process.env.DEEPSEEK_API_KEY = "test-key";
  process.env.DEEPSEEK_TIMEOUT_MS = "1000";
  globalThis.fetch = async () => {
    const error = new Error("timed out");
    error.name = "TimeoutError";
    throw error;
  };
  try {
    await assert.rejects(
      () => extractTripIntent("两个人去杭州三天"),
      (error) => error.status === 504 && error.code === "AI_TIMEOUT" && /1 秒/.test(error.message)
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = originalKey;
    if (originalTimeout === undefined) delete process.env.DEEPSEEK_TIMEOUT_MS;
    else process.env.DEEPSEEK_TIMEOUT_MS = originalTimeout;
  }
});

test("收到响应头后读取正文超时仍返回504而非JSON错误", { concurrency: false }, async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test-key";
  globalThis.fetch = async () => ({ ok: true, json: async () => { throw new DOMException("The operation was aborted", "AbortError"); } });
  try {
    await assert.rejects(() => extractTripIntent("一个人去杭州3天"), error => error.status === 504 && error.code === "AI_TIMEOUT");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = originalKey;
  }
});

test("完成的非JSON正文仍报告输出格式错误", { concurrency: false }, async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test-key";
  globalThis.fetch = async () => new Response("not a JSON response", { status: 200 });
  try {
    await assert.rejects(() => extractTripIntent("一个人去杭州3天"), error => error.status === 502 && error.code === "AI_INVALID_OUTPUT");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = originalKey;
  }
});

test("结构化需求解析使用配置的思考模式", { concurrency: false }, async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  const originalEffort = process.env.DEEPSEEK_REASONING_EFFORT;
  process.env.DEEPSEEK_API_KEY = "test-key";
  try {
    for (const effort of ["none", "low"]) {
      process.env.DEEPSEEK_REASONING_EFFORT = effort;
      globalThis.fetch = async (_url, options) => {
        assert.deepEqual(JSON.parse(options.body).reasoning, { effort });
        return { ok: true, json: async () => ({ output_text: JSON.stringify(baseIntent()) }) };
      };
      assert.equal((await extractTripIntent("两个人去新疆7天")).isReady, true);
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = originalKey;
    if (originalEffort === undefined) delete process.env.DEEPSEEK_REASONING_EFFORT; else process.env.DEEPSEEK_REASONING_EFFORT = originalEffort;
  }
});

test("只接受完整JSON围栏包装，拒绝围栏外说明和围栏内无效结构", { concurrency: false }, async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test-key";
  let payload;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ output_text: payload }) });
  try {
    payload = '```json\n' + JSON.stringify(baseIntent()) + '\n```';
    assert.equal((await extractTripIntent("两个人去新疆7天")).isReady, true);
    payload = '这是结果：\n' + payload;
    await assert.rejects(() => extractTripIntent("两个人去新疆7天"), error => error.code === "AI_INVALID_OUTPUT");
    payload = '```json\n{}\n```';
    await assert.rejects(() => extractTripIntent("两个人去新疆7天"), error => error.code === "AI_INVALID_OUTPUT");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = originalKey;
  }
});

test("AI 行前清单保留已完成状态和手动事项", { concurrency: false }, async () => {
  const trip = {
    id: "trip-checklist",
    destinations: ["东京"],
    durationDays: 3,
    travelers: { count: 2, tripType: "friends" },
    preferences: { interests: ["美食"], pace: "balanced", avoid: [], constraints: [] },
    itinerary: [],
    checklist: {
      id: "checklist-1",
      tripId: "trip-checklist",
      updatedAt: "2026-01-01T00:00:00.000Z",
      items: [
        { id: "done-1", title: "核对护照有效期", category: "documents", reason: "原原因", completed: true, source: "ai", createdAt: "2026-01-01T00:00:00.000Z" },
        { id: "manual-1", title: "给朋友带礼物", category: "other", reason: "", completed: false, source: "manual", createdAt: "2026-01-01T00:00:00.000Z" }
      ]
    }
  };
  const items = [
    { title: "核对护照有效期", category: "documents", reason: "确认满足入境要求" },
    { title: "预订住宿", category: "booking", reason: "锁定合适区域" },
    { title: "准备转换插头", category: "packing", reason: "为电子设备充电" },
    { title: "准备常用药", category: "health", reason: "应对旅途不适" },
    { title: "确认支付方式", category: "money", reason: "准备备用支付" },
    { title: "下载离线地图", category: "other", reason: "应对网络不稳定" }
  ];
  await withMockedDeepSeek({ items }, async () => {
    const checklist = await generateChecklist(trip);
    assert.equal(checklist.items.find((item) => item.title === "核对护照有效期").completed, true);
    assert.equal(checklist.items.find((item) => item.title === "核对护照有效期").id, "done-1");
    assert.equal(checklist.items.some((item) => item.id === "manual-1"), true);
  });
});

test("重规划拒绝每天超过四个主要活动", { concurrency: false }, async () => {
  const money = { min: 100, max: 200, currency: "CNY" };
  const activity = (title) => ({ title, category: "attraction", timeSlot: "morning", durationMinutes: 60, reason: "测试", notes: [], reservationRequired: false });
  const trip = {
    id: "trip-dense", version: 1, title: "测试旅行", destinations: ["苏州"], durationDays: 1,
    travelers: { count: 1, tripType: "solo" }, preferences: { interests: [], pace: "relaxed", avoid: [], constraints: [] },
    itinerary: [{ id: "day-1", dayNumber: 1, date: "第 1 天", city: "苏州", theme: "慢游", activities: [activity("旧活动一"), activity("旧活动二")], estimatedBudget: money, locked: false }]
  };
  const invalidPlan = {
    title: "过密行程", changeSummary: ["增加活动"],
    budgetSummary: { totalPerPerson: money, transport: money, accommodation: money, food: money, activities: money, contingency: money },
    recommendations: { accommodationAreas: [], transportation: [] },
    itinerary: [{ dayNumber: 1, city: "苏州", theme: "过密", activities: [1, 2, 3, 4, 5].map((number) => activity(`活动${number}`)), estimatedBudget: money, walkingDistanceKm: 12, transitMinutes: 60, transportationNotes: [], tip: "过密" }]
  };
  await withMockedDeepSeek(invalidPlan, async () => {
    await assert.rejects(() => reviseItinerary(trip, { instruction: "多安排一些", scope: "trip" }), (error) => error.code === "AI_INVALID_OUTPUT");
  });
});

test("局部重规划只修改指定日期并保留锁定活动", { concurrency: false }, async () => {
  const money = { min: 100, max: 200, currency: "CNY" };
  const activity = (id, title, locked = false) => ({ id, title, category: "attraction", timeSlot: "morning", durationMinutes: 120, reason: "测试", notes: [], reservationRequired: false, locked });
  const trip = {
    id: "trip-1",
    version: 2,
    title: "新疆之旅",
    destinations: ["新疆"],
    durationDays: 2,
    travelers: { count: 2, tripType: "friends" },
    budget: { perPerson: 1000, currency: "CNY", categories: {} },
    preferences: { interests: [], pace: "balanced", avoid: [], constraints: [] },
    itinerary: [
      { id: "day-1", dayNumber: 1, date: "第 1 天", city: "乌鲁木齐", theme: "旧主题一", activities: [activity("a-1", "旧活动一")], estimatedBudget: money, tip: "旧提示", locked: false },
      { id: "day-2", dayNumber: 2, date: "第 2 天", city: "乌鲁木齐", theme: "旧主题二", activities: [activity("a-2", "必须保留", true), activity("a-3", "可替换")], estimatedBudget: money, tip: "旧提示", locked: false }
    ]
  };
  const revisedByModel = {
    title: "新疆轻松之旅",
    changeSummary: ["第二天减少活动"],
    budgetSummary: {
      totalPerPerson: { min: 700, max: 900, currency: "CNY" },
      transport: { min: 250, max: 300, currency: "CNY" },
      accommodation: { min: 180, max: 240, currency: "CNY" },
      food: { min: 120, max: 160, currency: "CNY" },
      activities: { min: 50, max: 80, currency: "CNY" },
      contingency: { min: 100, max: 120, currency: "CNY" }
    },
    recommendations: {
      accommodationAreas: [{ city: "乌鲁木齐", area: "红山周边", suitableFor: "希望交通便利的旅行者", advantages: ["靠近公共交通"], cautions: ["价格为估算"], nightlyBudget: { min: 300, max: 500, currency: "CNY" }, recommendedNights: 2 }],
      transportation: [{ segment: "市内移动", mode: "地铁与出租车", recommendation: "根据距离组合使用", notes: ["出发前核对运营时间"] }]
    },
    itinerary: [
      { dayNumber: 1, city: "吐鲁番", theme: "模型不应改动", activities: [{ title: "错误改动", category: "nature", timeSlot: "morning", durationMinutes: 60, reason: "测试", notes: [], reservationRequired: false }, { title: "错误改动二", category: "nature", timeSlot: "afternoon", durationMinutes: 60, reason: "测试", notes: [], reservationRequired: false }], estimatedBudget: money, walkingDistanceKm: 4, transitMinutes: 30, transportationNotes: ["公交"], tip: "模型改动" },
      { dayNumber: 2, city: "乌鲁木齐", theme: "轻松漫步", activities: [{ title: "新活动", category: "nature", timeSlot: "afternoon", durationMinutes: 90, reason: "更轻松", notes: [], reservationRequired: false }, { title: "自由休息", category: "free_time", timeSlot: "evening", durationMinutes: 60, reason: "控制节奏", notes: [], reservationRequired: false }], estimatedBudget: { min: 80, max: 150, currency: "CNY" }, walkingDistanceKm: 2.5, transitMinutes: 20, transportationNotes: ["短途打车与步行"], tip: "放慢节奏" }
    ]
  };
  await withMockedDeepSeek([revisedByModel, { budgetSummary: revisedByModel.budgetSummary, recommendations: revisedByModel.recommendations }], async () => {
    const result = await reviseItinerary(trip, { instruction: "第二天轻松一点", scope: "days", affectedDayNumbers: [2], preserveLockedItems: true });
    assert.deepEqual(result.itinerary[0], trip.itinerary[0]);
    assert.equal(result.itinerary[1].theme, "轻松漫步");
    assert.equal(result.itinerary[1].activities[0].id, "a-2");
    assert.equal(result.itinerary[1].activities[0].locked, true);
    assert.deepEqual(result.revision.affectedDayNumbers, [2]);
    assert.equal(result.revision.previousVersion, 2);
    assert.equal(result.revision.version, 3);
    assert.equal(result.budgetEstimate.totalPerPerson.max, 900);
    assert.equal(result.budgetEstimate.status, "near_limit");
    assert.equal(result.recommendations.accommodationAreas[0].area, "红山周边");
    assert.equal(result.recommendations.transportation[0].mode, "地铁与出租车");
    assert.equal(result.itinerary[1].walkingDistanceKm, 2.5);
    assert.deepEqual(result.itinerary[1].transportationNotes, ["短途打车与步行"]);
  });
});
