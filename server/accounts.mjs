import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const deriveKey = promisify(scrypt);
const cookieName = "wanderly_session";
const sessionSeconds = 7 * 24 * 60 * 60;
const attemptWindow = 10 * 60 * 1000;

function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, code });
}

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

export function createAccounts(db, { claimLocalTrips }) {
  const attempts = new Map();

  function sessionToken(request) {
    return request.headers.cookie?.match(/(?:^|;\s*)wanderly_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  }

  function setCookie(request, response, token = "") {
    const secure = request.socket.encrypted || request.headers.origin?.startsWith("https://");
    response.setHeader("set-cookie", `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? sessionSeconds : 0}${secure ? "; Secure" : ""}`);
  }

  function limitAttempts(request) {
    const now = Date.now();
    for (const [address, attempt] of attempts) if (attempt.until <= now) attempts.delete(address);
    const key = request.socket.remoteAddress;
    const attempt = attempts.get(key) ?? { count: 0, until: now + attemptWindow };
    if (attempt.count >= 20 || (!attempts.has(key) && attempts.size >= 2048)) {
      fail(429, "AUTH_RATE_LIMIT", "尝试次数过多，请稍后再试");
    }
    attempt.count += 1;
    attempts.set(key, attempt);
  }

  function status(request) {
    const token = sessionToken(request);
    const user = token ? db.findAccountSession(hashToken(token), Date.now()) ?? null : null;
    return { user, firstLocalAccount: claimLocalTrips && !db.hasAccounts() };
  }

  async function authenticate(request, response, body, register) {
    limitAttempts(request);
    const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    const password = body.password;
    if (!/^[a-z0-9_]{3,24}$/.test(username) || typeof password !== "string" || password.length < 8 || password.length > 128) {
      fail(400, "VALIDATION_ERROR", "用户名须为 3–24 位字母、数字或下划线，密码须为 8–128 位");
    }
    let account = db.findAccount(username);
    if (register) {
      const salt = randomBytes(16).toString("hex");
      const key = await deriveKey(password, salt, 64);
      account = { id: randomUUID(), username, salt, passwordHash: key.toString("hex") };
      if (!db.createAccount(account, claimLocalTrips)) fail(409, "USERNAME_TAKEN", "该用户名已被使用");
    } else {
      const key = await deriveKey(password, account?.salt ?? "wanderly-invalid-account", 64);
      if (!account || !timingSafeEqual(key, Buffer.from(account.passwordHash, "hex"))) {
        fail(401, "INVALID_LOGIN", "用户名或密码错误");
      }
    }

    const oldToken = sessionToken(request);
    if (oldToken) db.deleteAccountSession(hashToken(oldToken));
    db.deleteExpiredAccountSessions(Date.now());
    const token = randomBytes(32).toString("hex");
    db.saveAccountSession(hashToken(token), account.id, Date.now() + sessionSeconds * 1000);
    setCookie(request, response, token);
    return { user: { id: account.id, username: account.username }, firstLocalAccount: false };
  }

  function logout(request, response) {
    const token = sessionToken(request);
    if (token) db.deleteAccountSession(hashToken(token));
    setCookie(request, response);
    return status({ headers: {} });
  }

  return { status, authenticate, logout };
}
