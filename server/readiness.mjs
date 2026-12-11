import { readdir, readFile } from "node:fs/promises";
import { getAiConfig } from "./config.mjs";

export async function readinessReport({ env = process.env, version = process.versions.node } = {}) {
  const config = getAiConfig(env);
  const checks = [{ name: "Node.js 24 或更新版本", ok: Number(version.split(".")[0]) >= 24, detail: version }];
  try {
    const { compileSchema } = await import("./schema.mjs");
    const directory = new URL("../schemas/", import.meta.url);
    const schemas = (await readdir(directory)).filter((file) => file.endsWith(".json"));
    for (const file of schemas) compileSchema(JSON.parse(await readFile(new URL(file, directory), "utf8")));
    checks.push({ name: "依赖和数据结构", ok: true, detail: `${schemas.length} 份 Schema 已编译` });
  } catch {
    checks.push({ name: "依赖和数据结构", ok: false, detail: "请先运行 npm ci，并检查 schemas 目录" });
  }
  checks.push({ name: "DeepSeek 密钥", ok: Boolean(config.apiKey), detail: config.apiKey ? "已配置，尚未通过真实请求核验" : "请在 .env.local 填写 DEEPSEEK_API_KEY 并重启服务" });
  return {
    date: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date()),
    localReady: checks.slice(0, 2).every((check) => check.ok),
    aiReady: checks.every((check) => check.ok), model: config.model, timeoutMs: config.timeoutMs,
    networkRequests: 0, checks
  };
}
