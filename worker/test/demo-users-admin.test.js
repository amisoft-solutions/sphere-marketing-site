import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.js";
import { verifyDemoPassword } from "../src/demo-password.js";
import { createDb, makeEnv } from "./helpers.js";

const ADMIN = "https://admin.spheresce.com";
const WORKERS = "https://worker.test";

function cookieFrom(response) {
  const header = response.headers.get("Set-Cookie") || "";
  const match = header.match(/sphere_admin=([^;]*)/);
  return match ? match[1] : "";
}

async function signIn(env, base = ADMIN) {
  const loginPath = base === ADMIN ? "/login" : "/admin/login";
  const login = await worker.fetch(
    new Request(`${base}${loginPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "CF-Connecting-IP": "203.0.113.90" },
      body: `password=${encodeURIComponent(env.ADMIN_PASSWORD)}`,
    }),
    env
  );
  assert.equal(login.status, 303);
  return cookieFrom(login);
}

async function usersPage(env, cookie, base = ADMIN) {
  const path = base === ADMIN ? "/users" : "/admin/users";
  return worker.fetch(
    new Request(`${base}${path}`, { headers: cookie ? { Cookie: `sphere_admin=${cookie}` } : {} }),
    env
  );
}

function csrfFrom(html) {
  const match = html.match(/name="csrf" value="([^"]+)"/);
  assert.ok(match);
  return match[1];
}

function oneTimePasswordFrom(html) {
  const match = html.match(/One-time password for [^ ]+ is ([A-Za-z0-9]+)\./);
  assert.ok(match, html);
  return match[1];
}

function flashCookieFrom(response) {
  const cookies = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("Set-Cookie") || ""];
  for (const header of cookies) {
    const match = String(header).match(/sphere_admin_notice=([^;]*)/);
    if (match) return decodeURIComponent(match[1]);
  }
  return "";
}

async function followUsersNotice(env, cookie, response, base = ADMIN) {
  assert.equal(response.status, 303);
  const notice = flashCookieFrom(response);
  assert.ok(notice);
  const path = base === ADMIN ? "/users" : "/admin/users";
  const page = await worker.fetch(
    new Request(`${base}${path}`, {
      headers: { Cookie: `sphere_admin=${cookie}; sphere_admin_notice=${encodeURIComponent(notice)}` },
    }),
    env
  );
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(page.headers.get("Set-Cookie") || "", /sphere_admin_notice=;|sphere_admin_notice=.*Max-Age=0/);
  return { page, html, notice };
}

async function postUsers(env, cookie, path, body, base = ADMIN) {
  return worker.fetch(
    new Request(`${base}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: cookie ? `sphere_admin=${cookie}` : "",
      },
      body,
    }),
    env
  );
}

test("unauthenticated demo users pages show the sign-in form", async () => {
  const db = createDb();
  const env = makeEnv(db);
  const page = await usersPage(env, "");
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /type="password"/);
  assert.match(html, /action="\/login"/);
  assert.equal(html.includes("Add user"), false);
  assert.equal(page.headers.get("Cache-Control"), "private, no-store");
  assert.equal(page.headers.get("X-Robots-Tag"), "noindex");
  assert.equal(page.headers.get("Referrer-Policy"), "no-referrer");
  assert.equal(page.headers.get("X-Content-Type-Options"), "nosniff");

  const workers = await usersPage(env, "", WORKERS);
  const workersHtml = await workers.text();
  assert.equal(workers.status, 200);
  assert.match(workersHtml, /action="\/admin\/login"/);
});

test("signed-in queue and users pages link to each other", async () => {
  const db = createDb();
  const env = makeEnv(db);
  const cookie = await signIn(env);
  const queue = await worker.fetch(new Request(`${ADMIN}/`, { headers: { Cookie: `sphere_admin=${cookie}` } }), env);
  const queueHtml = await queue.text();
  assert.equal(queue.status, 200);
  assert.match(queueHtml, /href="\/users"/);
  assert.match(queueHtml, />Demo users</);
  assert.match(queueHtml, />Demo requests</);

  const page = await usersPage(env, cookie);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /href="\/"/);
  assert.match(html, /Add user/);
  assert.match(html, /No demo users yet/);
  assert.equal(html.includes(env.DEMO_PASSWORD_PEPPER), false);
  assert.equal(html.includes(env.ADMIN_PASSWORD), false);
});

test("every demo user mutation requires a session and a CSRF token", async () => {
  const db = createDb();
  const env = makeEnv(db);
  const cookie = await signIn(env);
  const page = await usersPage(env, cookie);
  const csrf = csrfFrom(await page.text());

  const unauth = await postUsers(env, "", "/users", "email=alex.kim@examplecorp.com&name=Alex&role=prospect");
  assert.equal(unauth.status, 401);
  assert.match(await unauth.text(), /type="password"/);

  const add = await postUsers(
    env,
    cookie,
    "/users",
    `csrf=${encodeURIComponent(csrf)}&email=Alex.Kim@ExampleCorp.com&name=Alex%20Kim&role=prospect`
  );
  assert.equal(add.status, 303);
  const user = db.prepare("SELECT * FROM demo_users").get();
  assert.equal(user.email, "alex.kim@examplecorp.com");

  const actions = [
    ["/users", `email=other@examplecorp.com&name=Other&role=team`],
    [`/users/${user.id}/disable`, ""],
    [`/users/${user.id}/enable`, ""],
    [`/users/${user.id}/reset-password`, ""],
    [`/users/${user.id}/expiry`, "expires_at=2026-12-31T12:00"],
    [`/users/${user.id}/sign-out`, ""],
    [`/users/${user.id}/unlock`, ""],
  ];
  for (const [path, extra] of actions) {
    const missing = await postUsers(env, cookie, path, extra);
    assert.equal(missing.status, 403, path);
    const forged = await postUsers(env, cookie, path, `csrf=wrong${extra ? `&${extra}` : ""}`);
    assert.equal(forged.status, 403, path);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM demo_users").get().n, 1);
  assert.equal(db.prepare("SELECT active FROM demo_users WHERE id = ?").get(user.id).active, 1);
});

test("adding a user normalizes email, shows the one-time password once, and stores only a hash", async () => {
  const db = createDb();
  const env = makeEnv(db);
  const cookie = await signIn(env);
  const csrf = csrfFrom(await (await usersPage(env, cookie)).text());

  const created = await postUsers(
    env,
    cookie,
    "/users",
    `csrf=${encodeURIComponent(csrf)}&email=%20Alex.Kim%40ExampleCorp.com%20&name=Alex%20Kim&role=prospect&expires_at=2026-12-31T15:30`
  );
  const shown = await followUsersNotice(env, cookie, created);
  const createdHtml = shown.html;
  const password = oneTimePasswordFrom(createdHtml);
  assert.equal(password.length >= 16, true);
  const row = db.prepare("SELECT * FROM demo_users").get();
  assert.equal(row.email, "alex.kim@examplecorp.com");
  assert.equal(row.name, "Alex Kim");
  assert.equal(row.role, "prospect");
  assert.equal(row.active, 1);
  assert.equal(row.must_change_password, 1);
  assert.equal(row.created_by, "admin");
  assert.equal(row.expires_at, "2026-12-31T15:30:00.000Z");
  assert.equal(row.password_hash.includes(password), false);
  assert.equal(await verifyDemoPassword(password, row.password_hash, env.DEMO_PASSWORD_PEPPER), true);
  assert.equal(createdHtml.includes(row.password_hash), false);

  const refreshed = await (await usersPage(env, cookie)).text();
  assert.equal(refreshed.includes(password), false);
  assert.match(refreshed, /alex.kim@examplecorp.com/);
  assert.match(refreshed, /Must change password/);
  assert.match(refreshed, /Never/);

  const duplicate = await postUsers(
    env,
    cookie,
    "/users",
    `csrf=${encodeURIComponent(csrf)}&email=alex.kim@examplecorp.com&name=Alex%20Kim&role=team`
  );
  assert.equal(duplicate.status, 409);
  assert.match(await duplicate.text(), /already in use/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM demo_users").get().n, 1);
});

test("adding a user fails clearly when the pepper is missing", async () => {
  const db = createDb();
  const env = makeEnv(db, { DEMO_PASSWORD_PEPPER: "" });
  const cookie = await signIn(env);
  const csrf = csrfFrom(await (await usersPage(env, cookie)).text());
  const created = await postUsers(
    env,
    cookie,
    "/users",
    `csrf=${encodeURIComponent(csrf)}&email=alex.kim@examplecorp.com&name=Alex%20Kim&role=prospect`
  );
  assert.equal(created.status, 500);
  assert.match(await created.text(), /pepper is not configured/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM demo_users").get().n, 0);
});

test("disable deletes sessions, enable restores access, and sign-out clears sessions", async () => {
  const db = createDb();
  const env = makeEnv(db);
  const cookie = await signIn(env);
  const csrf = csrfFrom(await (await usersPage(env, cookie)).text());
  await postUsers(
    env,
    cookie,
    "/users",
    `csrf=${encodeURIComponent(csrf)}&email=alex.kim@examplecorp.com&name=Alex%20Kim&role=team`
  );
  const user = db.prepare("SELECT id FROM demo_users").get();
  db.prepare(
    "INSERT INTO demo_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)"
  ).run("c".repeat(64), user.id, "2026-12-19T00:00:00.000Z", "2099-01-01T00:00:00.000Z");

  const disabled = await postUsers(env, cookie, `/users/${user.id}/disable`, `csrf=${encodeURIComponent(csrf)}`);
  assert.equal(disabled.status, 303);
  assert.equal(disabled.headers.get("Location"), "/users");
  assert.equal(db.prepare("SELECT active FROM demo_users WHERE id = ?").get(user.id).active, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM demo_sessions WHERE user_id = ?").get(user.id).n, 0);

  const listed = await (await usersPage(env, cookie)).text();
  assert.match(listed, /disabled/);
  assert.match(listed, />Enable</);

  const enabled = await postUsers(env, cookie, `/users/${user.id}/enable`, `csrf=${encodeURIComponent(csrf)}`);
  assert.equal(enabled.status, 303);
  assert.equal(db.prepare("SELECT active FROM demo_users WHERE id = ?").get(user.id).active, 1);

  db.prepare(
    "INSERT INTO demo_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)"
  ).run("d".repeat(64), user.id, "2026-12-19T00:00:00.000Z", "2099-01-01T00:00:00.000Z");
  const signedOut = await postUsers(env, cookie, `/users/${user.id}/sign-out`, `csrf=${encodeURIComponent(csrf)}`);
  assert.equal(signedOut.status, 303);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM demo_sessions WHERE user_id = ?").get(user.id).n, 0);
  assert.equal(db.prepare("SELECT active FROM demo_users WHERE id = ?").get(user.id).active, 1);
});

test("reset password shows a new secret once, clears lockout, and deletes sessions", async () => {
  const db = createDb();
  const env = makeEnv(db);
  const cookie = await signIn(env);
  const csrf = csrfFrom(await (await usersPage(env, cookie)).text());
  const created = await postUsers(
    env,
    cookie,
    "/users",
    `csrf=${encodeURIComponent(csrf)}&email=alex.kim@examplecorp.com&name=Alex%20Kim&role=prospect`
  );
  const firstPassword = oneTimePasswordFrom((await followUsersNotice(env, cookie, created)).html);
  const user = db.prepare("SELECT * FROM demo_users").get();
  db.prepare(
    "UPDATE demo_users SET failed_attempts = 4, locked_until = ?, must_change_password = 0 WHERE id = ?"
  ).run("2099-01-01T00:00:00.000Z", user.id);
  db.prepare(
    "INSERT INTO demo_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)"
  ).run("e".repeat(64), user.id, "2026-12-19T00:00:00.000Z", "2099-01-01T00:00:00.000Z");

  const reset = await postUsers(env, cookie, `/users/${user.id}/reset-password`, `csrf=${encodeURIComponent(csrf)}`);
  const shown = await followUsersNotice(env, cookie, reset);
  const resetHtml = shown.html;
  const secondPassword = oneTimePasswordFrom(resetHtml);
  assert.notEqual(secondPassword, firstPassword);
  const updated = db.prepare("SELECT * FROM demo_users WHERE id = ?").get(user.id);
  assert.equal(updated.must_change_password, 1);
  assert.equal(updated.failed_attempts, 0);
  assert.equal(updated.locked_until, null);
  assert.equal(await verifyDemoPassword(secondPassword, updated.password_hash, env.DEMO_PASSWORD_PEPPER), true);
  assert.equal(await verifyDemoPassword(firstPassword, updated.password_hash, env.DEMO_PASSWORD_PEPPER), false);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM demo_sessions WHERE user_id = ?").get(user.id).n, 0);

  const refreshed = await (await usersPage(env, cookie)).text();
  assert.equal(refreshed.includes(secondPassword), false);
});

test("expiry and unlock update the stored user", async () => {
  const db = createDb();
  const env = makeEnv(db);
  const cookie = await signIn(env);
  const csrf = csrfFrom(await (await usersPage(env, cookie)).text());
  await postUsers(
    env,
    cookie,
    "/users",
    `csrf=${encodeURIComponent(csrf)}&email=alex.kim@examplecorp.com&name=Alex%20Kim&role=prospect`
  );
  const user = db.prepare("SELECT id FROM demo_users").get();

  const saved = await postUsers(
    env,
    cookie,
    `/users/${user.id}/expiry`,
    `csrf=${encodeURIComponent(csrf)}&expires_at=2027-01-15T08:00`
  );
  assert.equal(saved.status, 303);
  assert.equal(db.prepare("SELECT expires_at FROM demo_users WHERE id = ?").get(user.id).expires_at, "2027-01-15T08:00:00.000Z");

  const cleared = await postUsers(
    env,
    cookie,
    `/users/${user.id}/expiry`,
    `csrf=${encodeURIComponent(csrf)}&expires_at=`
  );
  assert.equal(cleared.status, 303);
  assert.equal(db.prepare("SELECT expires_at FROM demo_users WHERE id = ?").get(user.id).expires_at, null);

  db.prepare("UPDATE demo_users SET failed_attempts = 5, locked_until = ? WHERE id = ?").run(
    "2099-01-01T00:00:00.000Z",
    user.id
  );
  const lockedPage = await (await usersPage(env, cookie)).text();
  assert.match(lockedPage, /Locked until/);
  assert.match(lockedPage, /Failed attempts 5/);

  const unlocked = await postUsers(env, cookie, `/users/${user.id}/unlock`, `csrf=${encodeURIComponent(csrf)}`);
  assert.equal(unlocked.status, 303);
  const row = db.prepare("SELECT failed_attempts, locked_until FROM demo_users WHERE id = ?").get(user.id);
  assert.equal(row.failed_attempts, 0);
  assert.equal(row.locked_until, null);
});

test("demo users page escapes stored names and emails", async () => {
  const db = createDb();
  const env = makeEnv(db);
  const cookie = await signIn(env);
  db.prepare(
    `INSERT INTO demo_users (
      id, email, name, password_hash, role, active, expires_at, must_change_password,
      failed_attempts, locked_until, last_login_at, created_at, updated_at, created_by
    ) VALUES (?, ?, ?, ?, 'prospect', 1, NULL, 1, 0, NULL, NULL, ?, ?, 'admin')`
  ).run(
    "11111111-1111-4111-8111-111111111111",
    "xss@examplecorp.com",
    `<script>alert(1)</script>`,
    "pbkdf2-sha256$50000$AAECAwQFBgcICQoLDA0ODw$aDe4h7jzabk3i9yvvcFog1YLtrHO3-O2fyQTPG4AnH8",
    "2026-12-19T00:00:00.000Z",
    "2026-12-19T00:00:00.000Z"
  );
  const html = await (await usersPage(env, cookie)).text();
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.equal(html.includes("<script>alert(1)</script>"), false);
});

test("workers.dev demo user routes stay under /admin/users", async () => {
  const db = createDb();
  const env = makeEnv(db);
  const cookie = await signIn(env, WORKERS);
  const page = await usersPage(env, cookie, WORKERS);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /action="\/admin\/users"/);
  assert.match(html, /href="\/admin\/users"/);
  const rootUsers = await worker.fetch(new Request(`${WORKERS}/users`), env);
  assert.equal(rootUsers.status, 404);
});
