const placeholders = new Set(["your_api_key_here", "your_deepseek_api_key", "changeme", "your_key"]);

export function getAiConfig(env = process.env) {
  const configured = String(env.DEEPSEEK_API_KEY || "").trim();
  const apiKey = configured && !placeholders.has(configured.toLowerCase()) ? configured : undefined;
  const timeout = Number(env.DEEPSEEK_TIMEOUT_MS || 45_000);
  const effort = String(env.DEEPSEEK_REASONING_EFFORT || "low").trim().toLowerCase();
  return {
    apiKey,
    model: String(env.DEEPSEEK_MODEL || "").trim() || "deepseek-flash",
    timeoutMs: Number.isFinite(timeout) && timeout >= 1000 ? Math.min(timeout, 180_000) : 45_000,
    reasoningEffort: ["none", "low", "high", "max"].includes(effort) ? effort : "low"
  };
}
