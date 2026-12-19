import {
  generateOneTimePassword,
  hashDemoPassword,
} from "./demo-password.js";
import { sendDemoUserInviteEmail, sendDemoUserResetEmail } from "./email.js";
import { cookieIsSecure, cookieValue, escapeHtml, readBodyObject, timingSafeEqual } from "./http.js";

const FLASH_COOKIE = "sphere_admin_notice";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROLES = ["team", "prospect"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USER_ACTIONS = "disable|enable|reset-password|expiry|sign-out|unlock";

export function matchDemoUsersPath(path) {
  if (path === "/admin/users") return { kind: "collection" };
  const match = path.match(new RegExp(`^/admin/users/([0-9a-f-]+)/(${USER_ACTIONS})$`, "i"));
  if (!match) return null;
  return { kind: "action", id: match[1], action: match[2].toLowerCase() };
}

export async function handleDemoUsers(request, env, route, ui) {
  if (route.kind === "collection" && request.method === "GET") {
    return listUsersPage(request, env, ui);
  }
  if (route.kind === "collection" && request.method === "POST") {
    return addUser(request, env, ui);
  }
  if (route.kind === "action" && request.method === "POST") {
    return mutateUser(request, env, route.id, route.action, ui);
  }
  return ui.text("Not found", 404);
}

async function listUsersPage(request, env, ui) {
  const session = await ui.loadSession(request, env);
  if (!session) return ui.loginPage(request, "", 200);
  const notice = readFlashNotice(request);
  const response = await usersPage(request, env, session.csrf_token, ui, notice ? { notice } : {});
  if (!notice) return response;
  return withFlashCookie(response, request, env, ui, "", 0);
}

async function addUser(request, env, ui) {
  const session = await requireMutationSession(request, env, ui);
  if (session.response) return session.response;
  const body = await readBodyObject(request);
  if (!csrfOk(body, session.csrf_token)) return expiredPage(request, ui);

  const email = normalizeEmail(body.email);
  const name = String(body.name || "").trim();
  const role = String(body.role || "");
  const expiry = parseExpiresAt(body.expires_at);
  if (!email) return usersPage(request, env, session.csrf_token, ui, { error: "Enter a valid email address." }, 400);
  if (!name) return usersPage(request, env, session.csrf_token, ui, { error: "Enter a name." }, 400);
  if (!ROLES.includes(role)) return usersPage(request, env, session.csrf_token, ui, { error: "Choose team or prospect." }, 400);
  if (!expiry.ok) return usersPage(request, env, session.csrf_token, ui, { error: "Enter a valid expiry or leave it blank." }, 400);

  const pepper = demoPepper(env);
  if (!pepper) {
    return usersPage(request, env, session.csrf_token, ui, { error: "The demo password pepper is not configured." }, 500);
  }

  const existing = await env.DB.prepare("SELECT id FROM demo_users WHERE email = ?").bind(email).first();
  if (existing) {
    return usersPage(request, env, session.csrf_token, ui, { error: "That email is already in use." }, 409);
  }

  const oneTimePassword = generateOneTimePassword();
  const passwordHash = await hashDemoPassword(oneTimePassword, pepper);
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare(
      `INSERT INTO demo_users (
        id, email, name, password_hash, role, active, expires_at, must_change_password,
        failed_attempts, locked_until, last_login_at, created_at, updated_at, created_by
      ) VALUES (?, ?, ?, ?, ?, 1, ?, 1, 0, NULL, NULL, ?, ?, 'admin')`
    )
      .bind(id, email, name, passwordHash, role, expiry.value, now, now)
      .run();
  } catch (err) {
    if (isUniqueEmailError(err)) {
      return usersPage(request, env, session.csrf_token, ui, { error: "That email is already in use." }, 409);
    }
    throw err;
  }

  const mail = await deliverDemoUserEmail(() =>
    sendDemoUserInviteEmail(env, { email, name, expires_at: expiry.value }, oneTimePassword)
  );
  return redirectWithNotice(
    request,
    env,
    ui,
    credentialNotice("invite", email, oneTimePassword, mail)
  );
}

async function mutateUser(request, env, id, action, ui) {
  const session = await requireMutationSession(request, env, ui);
  if (session.response) return session.response;
  if (!UUID_RE.test(id)) return ui.text("Not found", 404);
  const body = await readBodyObject(request);
  if (!csrfOk(body, session.csrf_token)) return expiredPage(request, ui);

  const user = await env.DB.prepare("SELECT id, email, name, expires_at FROM demo_users WHERE id = ?").bind(id).first();
  if (!user) return ui.text("Not found", 404);
  const now = new Date().toISOString();

  if (action === "disable") {
    await env.DB.prepare("UPDATE demo_users SET active = 0, updated_at = ? WHERE id = ?").bind(now, id).run();
    await deleteUserSessions(env, id);
    return redirectUsers(request, ui);
  }
  if (action === "enable") {
    await env.DB.prepare("UPDATE demo_users SET active = 1, updated_at = ? WHERE id = ?").bind(now, id).run();
    return redirectUsers(request, ui);
  }
  if (action === "reset-password") {
    const pepper = demoPepper(env);
    if (!pepper) {
      return usersPage(request, env, session.csrf_token, ui, { error: "The demo password pepper is not configured." }, 500);
    }
    const oneTimePassword = generateOneTimePassword();
    const passwordHash = await hashDemoPassword(oneTimePassword, pepper);
    await env.DB.prepare(
      `UPDATE demo_users
       SET password_hash = ?, must_change_password = 1, failed_attempts = 0, locked_until = NULL, updated_at = ?
       WHERE id = ?`
    )
      .bind(passwordHash, now, id)
      .run();
    await deleteUserSessions(env, id);
    const mail = await deliverDemoUserEmail(() => sendDemoUserResetEmail(env, user, oneTimePassword));
    return redirectWithNotice(
      request,
      env,
      ui,
      credentialNotice("reset", user.email, oneTimePassword, mail)
    );
  }
  if (action === "expiry") {
    const expiry = parseExpiresAt(body.expires_at);
    if (!expiry.ok) {
      return usersPage(request, env, session.csrf_token, ui, { error: "Enter a valid expiry or leave it blank." }, 400);
    }
    await env.DB.prepare("UPDATE demo_users SET expires_at = ?, updated_at = ? WHERE id = ?")
      .bind(expiry.value, now, id)
      .run();
    return redirectUsers(request, ui);
  }
  if (action === "sign-out") {
    await deleteUserSessions(env, id);
    return redirectUsers(request, ui);
  }
  if (action === "unlock") {
    await env.DB.prepare(
      "UPDATE demo_users SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?"
    )
      .bind(now, id)
      .run();
    return redirectUsers(request, ui);
  }
  return ui.text("Not found", 404);
}

async function requireMutationSession(request, env, ui) {
  const session = await ui.loadSession(request, env);
  if (!session) {
    return { response: ui.loginPage(request, "Sign in to update a demo user.", 401) };
  }
  return session;
}

function csrfOk(body, csrfToken) {
  return timingSafeEqual(String(body.csrf || ""), csrfToken);
}

function expiredPage(request, ui) {
  return ui.html(
    ui.layout(
      "Demo users",
      `<main><p class="alert" role="alert">The page expired. Reload it and try again.</p><p><a href="${ui.route(request, "/users")}">Back to demo users</a></p></main>`
    ),
    403
  );
}

function redirectUsers(request, ui) {
  return new Response(null, {
    status: 303,
    headers: ui.redirectHeaders({ Location: ui.route(request, "/users") }),
  });
}

function redirectWithNotice(request, env, ui, notice) {
  const response = redirectUsers(request, ui);
  return withFlashCookie(response, request, env, ui, notice, 60);
}

function readFlashNotice(request) {
  const raw = cookieValue(request, FLASH_COOKIE);
  if (!raw) return "";
  try {
    return decodeURIComponent(raw).slice(0, 1000);
  } catch {
    return "";
  }
}

function withFlashCookie(response, request, env, ui, notice, maxAge) {
  const headers = new Headers(response.headers);
  headers.append("Set-Cookie", flashCookie(request, env, ui, notice, maxAge));
  return new Response(response.body, { status: response.status, headers });
}

function flashCookie(request, env, ui, notice, maxAge) {
  const parts = [
    `${FLASH_COOKIE}=${encodeURIComponent(notice)}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/",
    `Max-Age=${maxAge}`,
  ];
  const domain = ui.cookieDomain(request);
  if (domain) parts.push(`Domain=${domain}`);
  if (cookieIsSecure(request, env)) parts.push("Secure");
  return parts.join("; ");
}

async function usersPage(request, env, csrf, ui, banner = {}, status = 200) {
  const users = await loadUsers(env);
  return ui.html(usersDocument(request, csrf, users, banner, ui), status);
}

async function loadUsers(env) {
  const now = new Date().toISOString();
  const rows = await env.DB.prepare(
    `SELECT
       u.id, u.email, u.name, u.role, u.active, u.expires_at, u.must_change_password,
       u.failed_attempts, u.locked_until, u.last_login_at, u.created_at,
       (
         SELECT COUNT(*) FROM demo_sessions s
         WHERE s.user_id = u.id AND s.expires_at > ?
       ) AS session_count
     FROM demo_users u
     ORDER BY u.created_at DESC`
  )
    .bind(now)
    .all();
  return rows.results || [];
}

async function deleteUserSessions(env, userId) {
  await env.DB.prepare("DELETE FROM demo_sessions WHERE user_id = ?").bind(userId).run();
}

function usersDocument(request, csrf, users, banner, ui) {
  const notice = banner.notice
    ? `<p class="notice" role="status">${escapeHtml(banner.notice)}</p>`
    : "";
  const error = banner.error
    ? `<p class="alert" role="alert">${escapeHtml(banner.error)}</p>`
    : "";
  const bodyRows = users.length
    ? users.map((user) => renderUserRow(request, user, csrf, ui)).join("")
    : `<tr><td colspan="9">No demo users yet.</td></tr>`;

  return ui.layout(
    "Demo users",
    `<header>
      <h1>SPHERE demo users</h1>
      <form method="post" action="${ui.route(request, "/logout")}"><button type="submit">Sign out</button></form>
    </header>
    <main>
      ${adminSectionNav(request, "users", ui)}
      ${notice}
      ${error}
      <p class="note">Add a person to email them a one-time password. The password is also shown once on this page.</p>
      <form class="stack" method="post" action="${ui.route(request, "/users")}">
        <input type="hidden" name="csrf" value="${escapeHtml(csrf)}" />
        <label for="email">Email</label>
        <input id="email" name="email" type="email" autocomplete="off" required />
        <label for="name">Name</label>
        <input id="name" name="name" type="text" autocomplete="off" required />
        <label for="role">Role</label>
        <select id="role" name="role" required>
          <option value="prospect">prospect</option>
          <option value="team">team</option>
        </select>
        <label for="expires_at">Expiry</label>
        <input id="expires_at" name="expires_at" type="datetime-local" />
        <p class="note">Leave expiry blank for no end date. Times are stored in UTC.</p>
        <button type="submit">Add user</button>
      </form>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Email</th>
              <th scope="col">Name</th>
              <th scope="col">Role</th>
              <th scope="col">Status</th>
              <th scope="col">Expiry</th>
              <th scope="col">Password</th>
              <th scope="col">Last sign-in</th>
              <th scope="col">Lockout</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </div>
    </main>`
  );
}

function renderUserRow(request, user, csrf, ui) {
  const id = escapeHtml(user.id);
  const token = escapeHtml(csrf);
  const active = Number(user.active) === 1;
  const locked = isLocked(user);
  const expiryValue = datetimeLocalValue(user.expires_at);
  const toggleAction = active ? "disable" : "enable";
  const toggleLabel = active ? "Disable" : "Enable";
  const passwordBadge = Number(user.must_change_password) === 1
    ? `<span class="badge">Must change password</span>`
    : "Set";
  const lockout = locked
    ? `Locked until ${ui.formatWhen(user.locked_until)}. Failed attempts ${Number(user.failed_attempts) || 0}.`
    : `Failed attempts ${Number(user.failed_attempts) || 0}.`;
  const sessions = Number(user.session_count) || 0;

  return `<tr>
    <td>${escapeHtml(user.email)}</td>
    <td>${escapeHtml(user.name)}</td>
    <td>${escapeHtml(user.role)}</td>
    <td>${active ? "active" : "disabled"}</td>
    <td>${escapeHtml(user.expires_at ? ui.formatWhen(user.expires_at) : "Never")}</td>
    <td>${passwordBadge}</td>
    <td>${escapeHtml(user.last_login_at ? ui.formatWhen(user.last_login_at) : "Never")}</td>
    <td class="lockout">${escapeHtml(lockout)}<br />Sessions ${sessions}.</td>
    <td class="actions">
      ${actionForm(request, id, token, toggleAction, toggleLabel, ui)}
      ${actionForm(request, id, token, "reset-password", "Reset password", ui)}
      ${actionForm(request, id, token, "sign-out", "Sign out everywhere", ui)}
      ${actionForm(request, id, token, "unlock", "Unlock", ui)}
      <form method="post" action="${ui.route(request, `/users/${id}/expiry`)}">
        <input type="hidden" name="csrf" value="${token}" />
        <label for="expires-${id}">Expiry</label>
        <input id="expires-${id}" name="expires_at" type="datetime-local" value="${escapeHtml(expiryValue)}" />
        <button type="submit">Save expiry</button>
      </form>
    </td>
  </tr>`;
}

function actionForm(request, id, csrf, action, label, ui) {
  return `<form method="post" action="${ui.route(request, `/users/${id}/${action}`)}">
    <input type="hidden" name="csrf" value="${csrf}" />
    <button type="submit">${escapeHtml(label)}</button>
  </form>`;
}

export function adminSectionNav(request, current, ui) {
  const requestsHref = ui.route(request);
  const usersHref = ui.route(request, "/users");
  const requestsCurrent = current === "requests" ? ` aria-current="page"` : "";
  const usersCurrent = current === "users" ? ` aria-current="page"` : "";
  return `<nav class="tabs" aria-label="Admin sections">
    <a href="${requestsHref}"${requestsCurrent}>Demo requests</a>
    <a href="${usersHref}"${usersCurrent}>Demo users</a>
  </nav>`;
}

function demoPepper(env) {
  return typeof env.DEMO_PASSWORD_PEPPER === "string" && env.DEMO_PASSWORD_PEPPER
    ? env.DEMO_PASSWORD_PEPPER
    : "";
}

function normalizeEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return "";
  return email;
}

function parseExpiresAt(value) {
  const raw = String(value || "").trim();
  if (!raw) return { ok: true, value: null };
  let iso = raw;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) iso = `${raw}T00${":"}00${":"}00.000Z`;
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) iso = `${raw}${":"}00.000Z`;
  else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(raw)) iso = `${raw.replace(" ", "T")}.000Z`;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return { ok: false };
  return { ok: true, value: date.toISOString() };
}

function datetimeLocalValue(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().slice(0, 16);
}

function isLocked(user) {
  if (!user.locked_until) return false;
  return String(user.locked_until) > new Date().toISOString();
}

function isUniqueEmailError(err) {
  const message = String((err && err.message) || err || "");
  return /unique/i.test(message) && /email/i.test(message);
}

async function deliverDemoUserEmail(send) {
  try {
    return await send();
  } catch {
    console.error("demo user email failed");
    return { sent: false, reason: "error" };
  }
}

function credentialNotice(kind, email, oneTimePassword, mail) {
  const label = kind === "reset" ? "Password reset" : "Invite";
  const mailLine = mail && mail.sent
    ? `${label} email sent to ${email}.`
    : `${label} email failed to send to ${email}. Share the temporary password manually.`;
  return `One-time password for ${email} is ${oneTimePassword}. ${mailLine} Copy it now. It will not be shown again.`;
}
