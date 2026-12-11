import { performance } from "node:perf_hooks";
import { compileSchema } from "./schema.mjs";

const expectedSchema = {
  type: "object", additionalProperties: false, required: ["isReady"],
  properties: {
    isReady: { type: "boolean" }, destinations: { type: "array", items: { type: "string" } },
    durationDays: { type: "integer", minimum: 0, maximum: 30 }, count: { type: "integer", minimum: 0, maximum: 20 },
    perPerson: { type: "number", minimum: 0 }, pace: { enum: ["relaxed", "balanced", "packed"] },
    missingFields: { type: "array", items: { enum: ["destinations", "durationDays", "travelers"] } }
  }
};
const validateCases = compileSchema({
  type: "array", minItems: 1, maxItems: 100,
  items: { type: "object", additionalProperties: false, required: ["id", "steps"], properties: {
    id: { type: "string", minLength: 1 },
    steps: { type: "array", minItems: 1, maxItems: 10, items: { type: "object", additionalProperties: false, required: ["prompt", "expected"], properties: { prompt: { type: "string", minLength: 1, maxLength: 5000 }, expected: expectedSchema } } }
  } }
});

export function validateEvaluationCases(cases) {
  if (!validateCases(cases)) throw new Error("评估任务格式无效，需提供 id、steps、prompt 和 expected.isReady");
  if (new Set(cases.map((item) => item.id)).size !== cases.length) throw new Error("评估任务 ID 不得重复");
  return cases;
}
const valueFor = (assessment, key) => ({
  isReady: assessment.isReady, destinations: assessment.intent.destinations, durationDays: assessment.intent.durationDays,
  count: assessment.intent.travelers.count, perPerson: assessment.intent.budget?.perPerson,
  pace: assessment.intent.preferences.pace, missingFields: [...(assessment.missingFields || [])].sort()
})[key];
function percentile(numbers, value) {
  if (!numbers.length) return null;
  const sorted = [...numbers].sort((left, right) => left - right);
  if (value === 0.5 && sorted.length % 2 === 0) return (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  return sorted[Math.ceil(sorted.length * value) - 1];
}

export async function evaluateCases(cases, { parse, generate }) {
  validateEvaluationCases(cases);
  const results = [];
  let passedChecks = 0, checkedFields = 0, generationSuccesses = 0, modelOperations = 0;
  const expectedFields = cases.reduce((n, item) => n + item.steps.reduce((count, step) => count + Object.keys(step.expected).length, 0), 0);
  const generationTimes = [];
  const generationTargets = cases.filter((item) => item.steps.at(-1).expected.isReady).length;
  for (const item of cases) {
    const started = performance.now(); const result = { id: item.id, passed: false, steps: [], generation: null };
    let current;
    try {
      for (const step of item.steps) {
        const beginning = performance.now(); modelOperations++;
        const assessment = await parse(step.prompt, current);
        const checks = Object.entries(step.expected).map(([key, expected]) => {
          const actual = valueFor(assessment, key); const reference = key === "missingFields" ? [...expected].sort() : expected;
          return { field: key, expected: reference, actual, passed: JSON.stringify(reference) === JSON.stringify(actual) };
        });
        checkedFields += checks.length; passedChecks += checks.filter((check) => check.passed).length;
        result.steps.push({ prompt: step.prompt, durationMs: Math.round(performance.now() - beginning), checks, assessment });
        if (checks.some((check) => !check.passed)) throw new Error("需求解析未满足任务的预期约束，已跳过生成");
        current = assessment.intent;
      }
      if (item.steps.at(-1).expected.isReady) {
        const beginning = performance.now(); modelOperations++;
        const generated = await generate({ ...current, itinerary: [], version: 1, status: "draft" });
        const elapsed = Math.round(performance.now() - beginning);
        if (!Array.isArray(generated.itinerary) || generated.itinerary.length !== current.durationDays) throw new Error("生成天数不符合确认需求");
        result.generation = { durationMs: elapsed, result: generated }; generationTimes.push(elapsed); generationSuccesses++;
      }
      result.passed = true;
    } catch (error) {
      result.error = { message: error.message, ...(error.status ? { status: error.status } : {}), ...(error.code ? { code: error.code } : {}) };
    }
    result.durationMs = Math.round(performance.now() - started); results.push(result);
  }
  return {
    mode: "live", scope: "固定任务的字段与结构检查，不含地图事实核查或真实用户评价",
    date: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date()),
    metrics: {
      cases: cases.length, passedCases: results.filter((item) => item.passed).length,
      expectedFields, checkedFields, passedFields: passedChecks, fieldAccuracy: expectedFields ? passedChecks / expectedFields : null,
      generationTargets, generationSuccesses, generationCompletionRate: generationTargets ? generationSuccesses / generationTargets : null,
      medianGenerationMs: percentile(generationTimes, 0.5), p90GenerationMs: percentile(generationTimes, 0.9),
      modelOperations
    }, results
  };
}
