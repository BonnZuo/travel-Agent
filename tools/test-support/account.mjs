import { randomBytes } from "node:crypto";

export async function registerIsolatedAccount(base) {
  const response = await fetch(base + "/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "verification", password: randomBytes(24).toString("hex") }),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`验证账号注册失败（HTTP ${response.status}）`);
  return response.headers.get("set-cookie").split(";")[0];
}

export function authenticatedFetch(cookie, url, options = {}) {
  const headers = new Headers(options.headers);
  headers.set("cookie", cookie);
  return fetch(url, { ...options, headers });
}
