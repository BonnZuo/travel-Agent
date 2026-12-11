import assert from "node:assert/strict";
import test from "node:test";
import { extractTripIntent, generateItinerary, reviseItinerary } from "./planner.mjs";

const money = (min = 10, max = 20, currency = "CNY") => ({ min, max, currency });
const summary = (min = 10, max = 20) => ({
  totalPerPerson: money(min * 5, max * 5),
  ...Object.fromEntries(["transport", "accommodation", "food", "activities", "contingency"].map((key) => [key, money(min, max)]))
});
const activity = (title, timeSlot = "morning") => ({ title, category: "attraction", timeSlot, durationMinutes: 60, reason: "测试", notes: [], reservationRequired: false });
const plan = () => ({
  title: "苏州之旅", budgetSummary: summary(), recommendations: { accommodationAreas: [], transportation: [] },
  itinerary: [1, 2].map((dayNumber) => ({ dayNumber, city: "苏州", theme: `第${dayNumber}天`, activities: [activity(`园林${dayNumber}`), activity(`休息${dayNumber}`, "afternoon")], estimatedBudget: money(20, 40), walkingDistanceKm: 3, transitMinutes: 20, transportationNotes: ["步行和公交"], tip: "提前核对开放时间" }))
});
const trip = () => ({
  id: "trip-reliability", version: 1, title: "苏州之旅", originalPrompt: "去苏州2天，两人，人均1000",
  origin: "上海", destinations: ["苏州"], durationDays: 2, travelers: { count: 2, tripType: "friends" },
  preferences: { interests: ["园林"], pace: "relaxed", avoid: [], constraints: ["少走路"] },
  budget: { perPerson: 1000, currency: "CNY", categories: {} }, budgetEstimate: { totalPerPerson: money(50, 100) },
  itinerary: plan().itinerary.map((day) => ({ ...day, id: `day-${day.dayNumber}`, date: `第 ${day.dayNumber} 天`, locked: false, activities: day.activities.map((item, index) => ({ ...item, id: `a-${day.dayNumber}-${index}`, locked: false })) }))
});
const intent = (overrides = {}) => ({
  origin: "上海", destinations: ["苏州"], travelTiming: "十月", durationDays: 2,
  travelers: { count: 2, tripType: "friends" }, budget: { perPerson: 1000, currency: "CNY", hasBudget: true },
  preferences: { interests: ["园林"], pace: "relaxed", avoid: [], constraints: ["少走路"] },
  followUpQuestions: [], updatedFields: [], ...overrides
});
async function mock(payloads, run) {
  const oldFetch = globalThis.fetch;
  const oldKey = process.env.DEEPSEEK_API_KEY;
  const calls = [];
  process.env.DEEPSEEK_API_KEY = "local-test-placeholder";
  globalThis.fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    assert.ok(payloads.length, "unexpected extra model call");
    return { ok: true, json: async () => ({ status: "completed", output_text: JSON.stringify(payloads.shift()) }) };
  };
  try { await run(calls); }
  finally {
    globalThis.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = oldKey;
  }
}

test("只采纳声明修改的子字段，保留其他确认信息和无障碍字段", async () => {
  const current = { ...trip(), travelTiming: "十月", travelers: { count: 2, tripType: "family", hasSeniors: true, mobilityNeeds: true } };
  const response = intent({ destinations: ["京都"], durationDays: 5, travelers: { count: 3, tripType: "couple" }, budget: { perPerson: 8000, currency: "JPY", hasBudget: true }, preferences: { interests: ["购物"], pace: "packed", avoid: [], constraints: [] }, updatedFields: ["travelers.count"] });
  await mock([response], async () => {
    const result = await extractTripIntent("改成三个人", current);
    assert.deepEqual(result.intent.destinations, ["苏州"]);
    assert.equal(result.intent.durationDays, 2);
    assert.deepEqual(result.intent.travelers, { count: 3, tripType: "family", hasSeniors: true, mobilityNeeds: true });
    assert.deepEqual(result.intent.preferences, current.preferences);
    assert.deepEqual(result.intent.budget, current.budget);
    assert.deepEqual(result.changedFields, ["travelers"]);
  });
});

test("重规划输入分离数据库元数据和锁定说明，避免模型照抄不合Schema的字段", async () => {
  const current = trip();
  current.itinerary[0].locked = true;
  current.itinerary[1].activities[0].locked = true;
  const revised = { ...plan(), changeSummary: ["替换未锁定活动"] };
  revised.itinerary[1].activities[1].title = "室内展览";
  await mock([revised, { budgetSummary: summary(), recommendations: revised.recommendations }], async calls => {
    const result = await reviseItinerary(current, { instruction: "只改第二天", scope: "days", affectedDayNumbers: [2] });
    const input = JSON.parse(calls[0].body.input);
    assert.deepEqual(input.protectedContent.lockedDayNumbers, [1]);
    assert.deepEqual(input.protectedContent.lockedActivities, [{ dayNumber: 2, activityIndex: 0, title: current.itinerary[1].activities[0].title }]);
    for (const day of input.trip.itinerary) {
      assert.equal(day.id, undefined); assert.equal(day.date, undefined); assert.equal(day.locked, undefined);
      for (const activity of day.activities) { assert.equal(activity.id, undefined); assert.equal(activity.locked, undefined); }
    }
    assert.deepEqual(result.itinerary[0], current.itinerary[0]);
    assert.deepEqual(result.itinerary[1].activities[0], current.itinerary[1].activities[0]);
    assert.equal(result.itinerary[1].activities[1].title, "室内展览");
  });
});

test("明确取消预算不会因模型仍返回金额而保留旧预算", async () => {
  await mock([intent({ budget: { hasBudget: false, perPerson: 1000, currency: "CNY" }, updatedFields: ["budget"] })], async () => {
    const result = await extractTripIntent("先不限制预算", trip());
    assert.equal(result.intent.budget, undefined);
    assert.deepEqual(result.changedFields, ["budget"]);
  });
});

test("明确清空目的地后重新追问，而非恢复旧目的地", async () => {
  await mock([intent({ destinations: [], updatedFields: ["destinations"], followUpQuestions: ["你想改去哪里？"] })], async () => {
    const result = await extractTripIntent("先取消苏州，目的地再考虑", trip());
    assert.equal(result.isReady, false);
    assert.deepEqual(result.missingFields, ["destinations"]);
  });
});

test("生成使用确认字段作为优先约束并按日号排序", async () => {
  const candidate = plan(); candidate.itinerary.reverse();
  const current = trip(); current.destinations = ["杭州"]; current.originalPrompt = "去苏州，人均5000";
  await mock([candidate], async (calls) => {
    const result = await generateItinerary(current);
    assert.match(calls[0].body.instructions, /确认.*最高优先级/);
    assert.deepEqual(JSON.parse(calls[0].body.input.split("\n").slice(1).join("\n")).destinations, ["杭州"]);
    assert.deepEqual(result.itinerary.map((day) => day.dayNumber), [1, 2]);
  });
});

test("拒绝缺失嵌套字段的模型结果而非延迟到页面报错", async () => {
  const candidate = plan(); delete candidate.itinerary[0].activities[0].notes;
  await mock([candidate], async () => {
    await assert.rejects(() => generateItinerary(trip()), (error) => error.status === 502 && error.code === "AI_INVALID_OUTPUT");
  });
});

test("预算总区间从五个分项合计，不信任矛盾的模型总数", async () => {
  const candidate = plan(); candidate.budgetSummary.totalPerPerson = money(1, 2);
  await mock([candidate], async () => {
    const result = await generateItinerary(trip());
    assert.deepEqual(result.budgetEstimate.totalPerPerson, money(50, 100));
  });
});

test("拒绝倒置的预算区间与混合币种", async () => {
  for (const replacement of [money(200, 100), money(10, 20, "JPY")]) {
    const candidate = plan(); candidate.itinerary[0].estimatedBudget = replacement;
    await mock([candidate], async () => {
      await assert.rejects(() => generateItinerary(trip()), (error) => error.status === 502 && error.code === "AI_INVALID_OUTPUT");
    });
  }
});

test("恢复锁定活动后再次检查活动上限", async () => {
  const current = trip(); current.itinerary[1].activities[0].locked = true;
  const candidate = { ...plan(), changeSummary: ["调整第二天"] };
  candidate.itinerary[1].activities = [1, 2, 3, 4].map((n) => activity(`新活动${n}`));
  await mock([candidate], async () => {
    await assert.rejects(() => reviseItinerary(current, { instruction: "重排第二天", scope: "days", affectedDayNumbers: [2] }), (error) => error.code === "AI_INVALID_OUTPUT" && /锁定.*活动/.test(error.message));
  });
});

test("移动强度单独变化也进入受影响日期", async () => {
  const candidate = { ...plan(), changeSummary: ["降低步行"] }; candidate.itinerary[1].walkingDistanceKm = 1;
  await mock([candidate], async (calls) => {
    const result = await reviseItinerary(trip(), { instruction: "第二天减少步行", scope: "days", affectedDayNumbers: [2] });
    assert.deepEqual(result.revision.affectedDayNumbers, [2]);
    assert.equal(calls.length, 1);
  });
});

test("预算和建议根据恢复保护内容后的最终行程重新汇总", async () => {
  const current = trip(); current.itinerary[1].activities[0].locked = true;
  const candidate = { ...plan(), changeSummary: ["第二天调整"] };
  candidate.itinerary[0].city = "不该采纳的城市";
  candidate.itinerary[1].activities = [activity("新公园"), activity("自由休息", "afternoon")];
  const corrected = { budgetSummary: summary(20, 40), recommendations: { accommodationAreas: [], transportation: [] } };
  await mock([candidate, corrected], async (calls) => {
    const result = await reviseItinerary(current, { instruction: "第二天轻松些", scope: "days", affectedDayNumbers: [2] });
    assert.equal(calls.length, 2);
    const actual = JSON.parse(calls[1].body.input).trip.itinerary;
    assert.equal(actual[0].city, "苏州");
    assert.equal(actual[1].activities.some((item) => item.title === current.itinerary[1].activities[0].title), true);
    assert.deepEqual(result.itinerary[0], current.itinerary[0]);
    assert.deepEqual(result.itinerary[1].activities[0], current.itinerary[1].activities[0]);
    assert.equal(result.budgetEstimate.totalPerPerson.max, 200);
    assert.equal(result.revision.budgetDelta, 100);
  });
});

test("二次汇总失败时不返回可保存的半成品且不修改原对象", async () => {
  const current = trip(); const before = structuredClone(current);
  const candidate = { ...plan(), changeSummary: ["第二天调整"] }; candidate.itinerary[0].city = "错误改动";
  await mock([candidate, { budgetSummary: {} }], async () => {
    await assert.rejects(() => reviseItinerary(current, { instruction: "第二天调整", scope: "days", affectedDayNumbers: [2] }), (error) => error.code === "AI_INVALID_OUTPUT");
    assert.deepEqual(current, before);
  });
});

test("同时恢复多个缺失的锁定活动时保持原有相对顺序", async () => {
  const current = trip(); current.itinerary[1].activities.forEach((item) => { item.locked = true; });
  const candidate = { ...plan(), changeSummary: ["第二天添加休息"] };
  candidate.itinerary[1].activities = [activity("新活动"), activity("新休息", "afternoon")];
  await mock([candidate, { budgetSummary: summary(), recommendations: { accommodationAreas: [], transportation: [] } }], async () => {
    const result = await reviseItinerary(current, { instruction: "保留两个锁定活动，添加休息", scope: "days", affectedDayNumbers: [2] });
    assert.deepEqual(result.itinerary[1].activities.slice(0, 2), current.itinerary[1].activities);
  });
});

test("恢复锁定活动后产生已知时间重叠时拒绝保存", async () => {
  const current = trip();
  Object.assign(current.itinerary[1].activities[0], { locked: true, startTime: "09:30", durationMinutes: 120 });
  const candidate = { ...plan(), changeSummary: ["第二天调整"] };
  candidate.itinerary[1].activities = [{ ...activity("新活动"), startTime: "10:00", durationMinutes: 60 }, activity("自由休息", "afternoon")];
  await mock([candidate], async () => {
    await assert.rejects(() => reviseItinerary(current, { instruction: "第二天调整", scope: "days", affectedDayNumbers: [2] }), (error) => error.code === "AI_INVALID_OUTPUT" && /时间冲突/.test(error.message));
  });
});

test("已有总预算为零时仍按零计算预算变化", async () => {
  const current = trip(); current.budgetEstimate.totalPerPerson = money(0, 0);
  await mock([{ ...plan(), changeSummary: ["核对预算"] }], async () => {
    const result = await reviseItinerary(current, { instruction: "核对预算", scope: "trip" });
    assert.equal(result.revision.budgetDelta, 100);
  });
});
