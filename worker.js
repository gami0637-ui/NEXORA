const COOKIE_NAME = "nx_session";
const SESSION_SECONDS = 60 * 60 * 24 * 30;
// Cloudflare Workers Web Crypto currently rejects PBKDF2 values above 100,000.
const PASSWORD_ITERATIONS = 100000;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers }
  });
}
function error(message, status = 400) { return json({ error: message }, status); }
function toHex(bytes) { return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join(""); }
function storedPasswordIterations(stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return null;
  const iterations = Number(parts[1]);
  return Number.isSafeInteger(iterations) && iterations > 0 ? iterations : null;
}
function fromHex(value) { return new Uint8Array(value.match(/.{1,2}/g).map(x => parseInt(x, 16))); }
function randomHex(size) { const bytes = crypto.getRandomValues(new Uint8Array(size)); return toHex(bytes); }
async function sha256(value) { return toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))); }
async function passwordHash(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: PASSWORD_ITERATIONS }, key, 256);
  return "pbkdf2$" + PASSWORD_ITERATIONS + "$" + toHex(salt) + "$" + toHex(bits);
}
async function verifyPassword(password, stored) {
  try {
    const parts = stored.split("$");
    if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
    const iterations = Number(parts[1]);
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > PASSWORD_ITERATIONS) return false;
    const salt = fromHex(parts[2]);
    const expected = parts[3];
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
    return constantTimeEqual(toHex(bits), expected);
  } catch { return false; }
}
function cookieValue(request, name) {
  const raw = request.headers.get("Cookie") || "";
  const item = raw.split(";").map(v => v.trim()).find(v => v.startsWith(name + "="));
  return item ? decodeURIComponent(item.slice(name.length + 1)) : "";
}
function sessionCookie(token) {
  return COOKIE_NAME + "=" + encodeURIComponent(token) + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + SESSION_SECONDS;
}
function clearSessionCookie() {
  return COOKIE_NAME + "=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
}
async function readBody(request) {
  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > 550000) throw new Error("Слишком большой запрос.");
  const text = await request.text();
  if (text.length > 550000) throw new Error("Слишком большой запрос.");
  try { return JSON.parse(text || "{}"); } catch { throw new Error("Некорректные данные запроса."); }
}
function validUsername(value) {
  return typeof value === "string" && /^[\p{L}\p{N}_]{3,20}$/u.test(value.trim());
}
function validPassword(value) {
  return typeof value === "string" && value.length >= 8 && value.length <= 128;
}
function publicUser(row) {
  return { id: row.id, username: row.username, role: row.role, avatarData: row.avatar_data || null, email: row.email || "", emailVerified: !!row.email_verified_at };
}
async function findUser(request, env) {
  const token = cookieValue(request, COOKIE_NAME);
  if (!token) return null;
  const digest = await sha256(token);
  const row = await env.DB.prepare(
    "SELECT u.id,u.username,u.role,u.avatar_data,u.email,u.email_verified_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?"
  ).bind(digest, Math.floor(Date.now() / 1000)).first();
  return row || null;
}
async function startSession(env, userId) {
  const token = randomHex(32);
  const digest = await sha256(token);
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("INSERT INTO sessions (token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)")
    .bind(digest, userId, now, now + SESSION_SECONDS).run();
  return token;
}
function hasRole(user, allowed) { return !!user && allowed.includes(user.role); }
async function requireUser(request, env) {
  const user = await findUser(request, env);
  return user;
}

// The first registered account is the one-time project owner.
// No public secret or client-controlled role field is used.
async function promoteFirstAccountToCreator(env, userId) {
  const creator = await env.DB.prepare("SELECT id FROM users WHERE role='creator' LIMIT 1").first();
  if (creator) return false;
  const first = await env.DB.prepare("SELECT id FROM users ORDER BY created_at ASC, rowid ASC LIMIT 1").first();
  if (!first || first.id !== userId) return false;
  try {
    const result = await env.DB.prepare("UPDATE users SET role='creator' WHERE id=? AND role='user'")
      .bind(userId).run();
    return (result.meta?.changes || 0) === 1;
  } catch {
    // A competing first-login request may have assigned the unique creator role.
    return false;
  }
}
async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin) return error("Запрос с другого сайта запрещён.", 403);
  if (!env.DB) return error("База данных ещё не подключена. Настрой D1 для NEXORA.", 503);

  async function sendNexoraEmail(to, subject, html) {
    if (!env.RESEND_API_KEY) throw new Error("Не настроен RESEND_API_KEY в Cloudflare.");
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "NEXORA <onboarding@resend.dev>", to: [to], subject, html })
    });
    if (!response.ok) {
      const detail = await response.text();
      throw new Error("Resend не отправил письмо. В тестовом режиме получатель должен совпадать с почтой аккаунта Resend. " + detail.slice(0, 300));
    }
  }
  function validEmail(value) {
    return typeof value === "string" && value.length <= 254 && /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(value.trim());
  }
  async function createEmailCode(email, purpose, userId) {
    const recent = await env.DB.prepare("SELECT created_at FROM email_codes WHERE email=? AND purpose=? AND created_at>? ORDER BY created_at DESC LIMIT 1")
      .bind(email, purpose, Math.floor(Date.now()/1000)-60).first();
    if (recent) throw new Error("Подожди минуту перед повторной отправкой кода.");
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
    const salt = randomHex(16);
    const digest = await sha256(email + "|" + purpose + "|" + code + "|" + salt);
    const now = Math.floor(Date.now()/1000);
    await env.DB.prepare("DELETE FROM email_codes WHERE email=? AND purpose=?").bind(email,purpose).run();
    await env.DB.prepare("INSERT INTO email_codes (user_id,email,purpose,code_hash,salt,attempts,created_at,expires_at) VALUES (?,?,?,?,?,0,?,?)")
      .bind(userId || null,email,purpose,digest,salt,now,now+600).run();
    return code;
  }

  if (method === "GET" && path === "/api/version") {
    const row = await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='latest_version'").first();
    const link = await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='download_url'").first();
    return json({ version: row?.setting_value || "В разработке", downloadUrl: link?.setting_value || "" });
  }

  if (method === "POST" && path === "/api/auth/register") {
    const body = await readBody(request);
    if (!validUsername(body.username) || !validPassword(body.password)) return error("Имя: 3–20 букв, цифр или _. Пароль: минимум 8 символов.");
    const id = crypto.randomUUID();
    const hash = await passwordHash(body.password);
    try {
      await env.DB.prepare("INSERT INTO users (id,username,username_norm,password_hash,role,created_at) VALUES (?,?,?,?,?,?)")
        .bind(id, body.username.trim(), body.username.trim().toLocaleLowerCase(), hash, "user", new Date().toISOString()).run();
    } catch { return error("Это имя пользователя уже занято.", 409); }
    await promoteFirstAccountToCreator(env, id);
    const createdUser = await env.DB.prepare("SELECT id,username,role,avatar_data,email,email_verified_at FROM users WHERE id=?").bind(id).first();
    const token = await startSession(env, id);
    return json({ user: publicUser(createdUser) }, 201, { "Set-Cookie": sessionCookie(token) });
  }

  if (method === "POST" && path === "/api/auth/login") {
    const body = await readBody(request);
    const username = String(body.username || "").trim();
    const row = await env.DB.prepare("SELECT id,username,username_norm,password_hash,role,avatar_data,email,email_verified_at FROM users WHERE username_norm=?")
      .bind(username.toLocaleLowerCase()).first();
    if (!row) return error("Неверное имя пользователя или пароль.", 401);
    const storedIterations = storedPasswordIterations(row.password_hash);
    if (storedIterations && storedIterations > PASSWORD_ITERATIONS) {
      return error("Этот аккаунт создан до обновления системы паролей. Открой NEXORA в браузере, где ты уже вошёл, и обнови пароль в разделе «Безопасность». Для старого формата оставь поле «Текущий пароль» пустым, введи новый пароль и сохрани. Затем войди в Chrome с новым паролем.", 409);
    }
    if (!(await verifyPassword(String(body.password || ""), row.password_hash))) return error("Неверное имя пользователя или пароль.", 401);
    const promoted = await promoteFirstAccountToCreator(env, row.id);
    if (promoted) row.role = "creator";
    const token = await startSession(env, row.id);
    return json({ user: publicUser(row) }, 200, { "Set-Cookie": sessionCookie(token) });
  }

  if (method === "POST" && path === "/api/auth/logout") {
    const token = cookieValue(request, COOKIE_NAME);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await sha256(token)).run();
    return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie() });
  }

  if (method === "GET" && path === "/api/auth/me") {
    const user = await requireUser(request, env);
    if (!user) return error("Не выполнен вход.", 401);
    const promoted = await promoteFirstAccountToCreator(env, user.id);
    if (promoted) user.role = "creator";
    return json({ user: publicUser(user) });
  }

  if (method === "POST" && path === "/api/account/email/request") {
    const user = await requireUser(request, env);
    if (!user) return error("Сначала войди в аккаунт.", 401);
    const body = await readBody(request);
    const email = String(body.email || "").trim().toLowerCase();
    if (!validEmail(email)) return error("Укажи корректный адрес электронной почты.");
    const existing = await env.DB.prepare("SELECT id FROM users WHERE email=? AND id!=?").bind(email,user.id).first();
    if (existing) return error("Эта почта уже привязана к другому аккаунту.", 409);
    const code = await createEmailCode(email,"verify",user.id);
    await sendNexoraEmail(email,"Подтверждение почты NEXORA",
      "<div style='font-family:Arial,sans-serif;color:#21152f'><h2>Подтверждение почты NEXORA</h2><p>Твой код подтверждения:</p><p style='font-size:32px;font-weight:bold;letter-spacing:8px'>" + code + "</p><p>Код действует 10 минут. Если ты не запрашивал его, проигнорируй письмо.</p></div>");
    return json({ok:true,message:"Код отправлен на почту."});
  }

  if (method === "POST" && path === "/api/account/email/verify") {
    const user = await requireUser(request, env);
    if (!user) return error("Сначала войди в аккаунт.", 401);
    const body = await readBody(request);
    const email = String(body.email || "").trim().toLowerCase();
    const code = String(body.code || "").trim();
    const row = await env.DB.prepare("SELECT * FROM email_codes WHERE user_id=? AND email=? AND purpose='verify' ORDER BY created_at DESC LIMIT 1")
      .bind(user.id,email).first();
    if (!row || row.expires_at < Math.floor(Date.now()/1000) || row.attempts >= 5) return error("Код истёк или не найден. Запроси новый код.", 400);
    const digest = await sha256(email + "|verify|" + code + "|" + row.salt);
    if (digest !== row.code_hash) {
      await env.DB.prepare("UPDATE email_codes SET attempts=attempts+1 WHERE user_id=? AND email=? AND purpose='verify'").bind(user.id,email).run();
      return error("Неверный код подтверждения.", 400);
    }
    try {
      await env.DB.prepare("UPDATE users SET email=?,email_verified_at=? WHERE id=?")
        .bind(email,new Date().toISOString(),user.id).run();
    } catch { return error("Эта почта уже используется другим аккаунтом.",409); }
    await env.DB.prepare("DELETE FROM email_codes WHERE user_id=? AND purpose='verify'").bind(user.id).run();
    const updated = await env.DB.prepare("SELECT id,username,role,avatar_data,email,email_verified_at FROM users WHERE id=?").bind(user.id).first();
    return json({ok:true,user:publicUser(updated)});
  }

  if (method === "POST" && path === "/api/auth/password-reset/request") {
    const body = await readBody(request);
    const email = String(body.email || "").trim().toLowerCase();
    if (validEmail(email)) {
      const row = await env.DB.prepare("SELECT id FROM users WHERE email=? AND email_verified_at IS NOT NULL").bind(email).first();
      if (row) {
        const code = await createEmailCode(email,"reset",row.id);
        await sendNexoraEmail(email,"Сброс пароля NEXORA",
          "<div style='font-family:Arial,sans-serif;color:#21152f'><h2>Сброс пароля NEXORA</h2><p>Код для смены пароля:</p><p style='font-size:32px;font-weight:bold;letter-spacing:8px'>" + code + "</p><p>Код действует 10 минут. Если ты не запрашивал сброс, проигнорируй письмо.</p></div>");
      }
    }
    return json({ok:true,message:"Если аккаунт с подтверждённой почтой существует, код отправлен."});
  }

  if (method === "POST" && path === "/api/auth/password-reset/confirm") {
    const body = await readBody(request);
    const email = String(body.email || "").trim().toLowerCase();
    const code = String(body.code || "").trim();
    if (!validEmail(email) || !/^\\d{6}$/.test(code) || !validPassword(body.newPassword)) return error("Проверь почту, шестизначный код и новый пароль (минимум 8 символов).");
    const row = await env.DB.prepare("SELECT user_id,code_hash,salt,attempts,expires_at FROM email_codes WHERE email=? AND purpose='reset' ORDER BY created_at DESC LIMIT 1").bind(email).first();
    if (!row || row.expires_at < Math.floor(Date.now()/1000) || row.attempts >= 5) return error("Код истёк или не найден. Запроси новый.",400);
    const digest = await sha256(email + "|reset|" + code + "|" + row.salt);
    if (digest !== row.code_hash) {
      await env.DB.prepare("UPDATE email_codes SET attempts=attempts+1 WHERE email=? AND purpose='reset'").bind(email).run();
      return error("Неверный код.",400);
    }
    const hash = await passwordHash(body.newPassword);
    await env.DB.prepare("UPDATE users SET password_hash=? WHERE id=?").bind(hash,row.user_id).run();
    await env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(row.user_id).run();
    await env.DB.prepare("DELETE FROM email_codes WHERE email=? AND purpose='reset'").bind(email).run();
    return json({ok:true,message:"Пароль изменён. Теперь войди с новым паролем."});
  }

  if (method === "PATCH" && path === "/api/account/profile") {
    const user = await requireUser(request, env);
    if (!user) return error("Сначала войди в аккаунт.", 401);
    const body = await readBody(request);
    const username = String(body.username || "").trim();
    const avatar = body.avatarData === null ? null : String(body.avatarData || "");
    if (!validUsername(username)) return error("Имя должно содержать 3–20 букв, цифр или _.");
    if (avatar && (avatar.length > 400000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(avatar))) {
      return error("Аватар должен быть изображением до 300 КБ.");
    }
    try {
      await env.DB.prepare("UPDATE users SET username=?,username_norm=?,avatar_data=? WHERE id=?")
        .bind(username, username.toLocaleLowerCase(), avatar || null, user.id).run();
    } catch { return error("Такое имя пользователя уже занято.", 409); }
    const updated = await env.DB.prepare("SELECT id,username,role,avatar_data FROM users WHERE id=?").bind(user.id).first();
    return json({ user: publicUser(updated) });
  }

  if (method === "PUT" && path === "/api/account/password") {
    const user = await requireUser(request, env);
    if (!user) return error("Сначала войди в аккаунт.", 401);
    const body = await readBody(request);
    const row = await env.DB.prepare("SELECT password_hash FROM users WHERE id=?").bind(user.id).first();
    if (!row) return error("Аккаунт не найден.", 404);
    const storedIterations = storedPasswordIterations(row.password_hash);
    const legacyPassword = storedIterations !== null && storedIterations > PASSWORD_ITERATIONS;
    if (legacyPassword) {
      if (String(body.currentPassword || "")) return error("Для старого формата оставь поле «Текущий пароль» пустым. Активная сессия уже подтверждает доступ к аккаунту.", 403);
    } else if (!(await verifyPassword(String(body.currentPassword || ""), row.password_hash))) {
      return error("Текущий пароль указан неверно.", 403);
    }
    if (!validPassword(body.newPassword)) return error("Новый пароль должен содержать от 8 до 128 символов.");
    const hash = await passwordHash(body.newPassword);
    await env.DB.prepare("UPDATE users SET password_hash=? WHERE id=?").bind(hash, user.id).run();
    await env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(user.id).run();
    const token = await startSession(env, user.id);
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(token) });
  }

  if (method === "GET" && path === "/api/reviews") {
    const result = await env.DB.prepare(
      "SELECT r.id,r.rating,r.body,r.created_at,u.username,u.avatar_data,u.role FROM reviews r JOIN users u ON u.id=r.user_id WHERE r.status='approved' ORDER BY r.created_at DESC LIMIT 50"
    ).all();
    return json({ reviews: result.results || [] });
  }

  if (method === "POST" && path === "/api/reviews") {
    const user = await requireUser(request, env);
    if (!user) return error("Чтобы оставить отзыв, войди в аккаунт.", 401);
    const body = await readBody(request);
    const rating = Number(body.rating);
    const reviewText = String(body.body || "").trim();
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return error("Выбери оценку от 1 до 5.");
    if (reviewText.length < 10 || reviewText.length > 600) return error("Отзыв должен содержать от 10 до 600 символов.");
    await env.DB.prepare("INSERT INTO reviews (user_id,rating,body,status,created_at) VALUES (?,?,?,?,?)")
      .bind(user.id, rating, reviewText, "pending", new Date().toISOString()).run();
    return json({ ok: true, message: "Отзыв отправлен на проверку." }, 201);
  }

  if (method === "GET" && path === "/api/admin/reviews") {
    const user = await requireUser(request, env);
    if (!hasRole(user, ["creator", "admin", "moderator"])) return error("Недостаточно прав.", 403);
    const result = await env.DB.prepare(
      "SELECT r.id,r.rating,r.body,r.status,r.created_at,u.username,u.role FROM reviews r JOIN users u ON u.id=r.user_id ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END,r.created_at DESC LIMIT 100"
    ).all();
    return json({ reviews: result.results || [] });
  }

  if (path.startsWith("/api/admin/reviews/") && method === "PATCH") {
    const user = await requireUser(request, env);
    if (!hasRole(user, ["creator", "admin", "moderator"])) return error("Недостаточно прав.", 403);
    const id = Number(path.split("/").pop());
    if (!Number.isSafeInteger(id) || id < 1) return error("Некорректный отзыв.");
    const body = await readBody(request);
    if (!["approved", "rejected"].includes(body.status)) return error("Неизвестный статус.");
    await env.DB.prepare("UPDATE reviews SET status=?,moderated_by=?,moderated_at=? WHERE id=?")
      .bind(body.status, user.id, new Date().toISOString(), id).run();
    return json({ ok: true });
  }

  if (path.startsWith("/api/admin/reviews/") && method === "DELETE") {
    const user = await requireUser(request, env);
    if (!hasRole(user, ["creator", "admin", "moderator"])) return error("Недостаточно прав.", 403);
    const id = Number(path.split("/").pop());
    if (!Number.isSafeInteger(id) || id < 1) return error("Некорректный отзыв.");
    await env.DB.prepare("DELETE FROM reviews WHERE id=?").bind(id).run();
    return json({ ok: true });
  }

  if (method === "POST" && path === "/api/admin/roles") {
    const user = await requireUser(request, env);
    if (!hasRole(user, ["creator"])) return error("Назначать роли может только Создатель.", 403);
    const body = await readBody(request);
    const username = String(body.username || "").trim();
    const role = String(body.role || "");
    if (!validUsername(username) || !["user", "admin", "moderator"].includes(role)) return error("Проверь имя пользователя и роль.");
    const result = await env.DB.prepare("UPDATE users SET role=? WHERE username_norm=? AND role!='creator'")
      .bind(role, username.toLocaleLowerCase()).run();
    if (!result.meta?.changes) return error("Пользователь не найден или это аккаунт Создателя.", 404);
    return json({ ok: true });
  }

  if (method === "PUT" && path === "/api/admin/version") {
    const user = await requireUser(request, env);
    if (!hasRole(user, ["creator", "admin"])) return error("Обновлять версию могут только администраторы и Создатель.", 403);
    const body = await readBody(request);
    const version = String(body.version || "").trim();
    if (!/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,23}$/.test(version)) return error("Укажи корректную версию, например 1.0.0.");
    const downloadUrl = String(body.downloadUrl || "").trim();
    if (downloadUrl) {
      try { if (new URL(downloadUrl).protocol !== "https:") return error("Ссылка на установщик должна начинаться с https://."); }
      catch { return error("Укажи корректную ссылку на установщик."); }
    }
    const updatedAt = new Date().toISOString();
    await env.DB.prepare("INSERT INTO app_settings (setting_key,setting_value,updated_at) VALUES ('latest_version',?,?) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at")
      .bind(version, updatedAt).run();
    await env.DB.prepare("INSERT INTO app_settings (setting_key,setting_value,updated_at) VALUES ('download_url',?,?) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at")
      .bind(downloadUrl, updatedAt).run();
    return json({ version, downloadUrl });
  }

  return error("API-маршрут не найден.", 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await handleApi(request, env); }
      catch (err) {
        return error(err instanceof Error ? err.message : "Внутренняя ошибка сервера.", 500);
      }
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("NEXORA static assets binding is not configured.", { status: 503 });
  }
};