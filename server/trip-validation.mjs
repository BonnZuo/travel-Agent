import { readFile } from "node:fs/promises";
import { compileSchema } from "./schema.mjs";
import { dateForDay, invalidDate } from "./dates.mjs";

const tripSchema = JSON.parse(await readFile(new URL("../schemas/trip.schema.json", import.meta.url), "utf8"));
const dayListSchema = { type: "array", maxItems: 30, items: { $ref: "#/$defs/itineraryDay" }, $defs: tripSchema.$defs };
const contextFields = ["originalPrompt", "origin", "destinations", "travelTiming", "startDate", "endDate", "durationDays", "travelers", "budget", "preferences"];
const contextSchema = {
  type: "object", additionalProperties: false,
  properties: Object.fromEntries(contextFields.map((key) => [key, structuredClone(tripSchema.properties[key])])), $defs: structuredClone(tripSchema.$defs)
};
contextSchema.properties.durationDays.minimum = 0;
contextSchema.properties.destinations.minItems = 0;
contextSchema.properties.travelers.properties.count.minimum = 0;
contextSchema.$defs.budget.required = ["perPerson", "currency"];

export function assertClientSchema(schema, value) {
  const validate = compileSchema(schema);
  if (validate(value)) return value;
  const detail = validate.errors.slice(0, 3).map((error) => `${error.instancePath || "/"} ${error.message}`).join("；");
  throw invalidDate(`请求数据不符合要求：${detail}`);
}
export function assertIntentContext(value) {
  if (value === undefined) return;
  assertClientSchema(contextSchema, value);
  if (value.startDate && value.durationDays) dateForDay(value.startDate, value.durationDays);
}

function checkMoney(value, currency) {
  if (!value || typeof value !== "object") return;
  if (Object.hasOwn(value, "min") && Object.hasOwn(value, "max") && Object.hasOwn(value, "currency")) {
    if (value.min > value.max) throw invalidDate("费用下限不能高于上限");
    if (value.currency !== currency) throw invalidDate("同一行程的费用币种必须一致");
  }
  for (const item of Object.values(value)) if (item && typeof item === "object") checkMoney(item, currency);
}

export function normalizeItinerary(value, { durationDays, startDate, status, budget }) {
  if (!Array.isArray(value)) throw invalidDate("itinerary must be an array");
  const days = structuredClone(value);
  for (const day of days) {
    // Old records used a display label in the ISO date field. Accept that label on save, then remove it.
    if (day && day.date === `第 ${day.dayNumber} 天`) delete day.date;
  }
  assertClientSchema(dayListSchema, days);
  if (days.length === 0) {
    if (status === "ready") throw invalidDate("空草稿不能标记为已生成，请先生成行程");
    return days;
  }
  if (days.length !== durationDays) throw invalidDate("行程天数与逐日日程数量不一致，请一并更新日程或重新生成");
  days.sort((left, right) => left.dayNumber - right.dayNumber);
  const ids = new Set();
  const addId = (id) => { if (ids.has(id)) throw invalidDate("日期或活动 ID 重复"); ids.add(id); };
  const currency = budget?.currency || days[0].estimatedBudget.currency;
  for (const [index, day] of days.entries()) {
    if (day.dayNumber !== index + 1) throw invalidDate("行程日号必须从 1 连续排列且不得重复");
    addId(day.id);
    for (const activity of day.activities) addId(activity.id);
    day.date = dateForDay(startDate, day.dayNumber);
    checkMoney(day, currency);
    const timed = day.activities.filter((activity) => activity.startTime && activity.durationMinutes > 0)
      .map((activity) => { const [hours, minutes] = activity.startTime.split(":").map(Number); return { start: hours * 60 + minutes, end: hours * 60 + minutes + activity.durationMinutes }; })
      .sort((left, right) => left.start - right.start);
    if (timed.some((activity, position) => activity.end > 1440 || (position > 0 && activity.start < timed[position - 1].end))) throw invalidDate("活动存在明确时间重叠或超过当日范围");
  }
  return days;
}
