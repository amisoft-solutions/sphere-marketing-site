import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_DEMO_LOGIN_URL,
  demoLoginUrl,
  formatDemoUserExpiry,
  renderDemoUserInviteEmail,
  renderDemoUserResetEmail,
} from "../src/email.js";
import worker from "../src/index.js";
import { verifyDemoPassword } from "../src/demo-password.js";
import { createDb, makeEnv } from "./helpers.js";

const ADMIN = "https://admin.spheresce.com";
const FROM = "Logic Pursuits <no-reply@spheresce.com>";
const LOGIN = "https://demo.spheresce.com/login.html";
const BANNED = [["Ami", "soft"].join(""), ["ATU", "LIT"].join(""), ["MA", "RS"].join("")];

function cookieFrom(response) {
  const header = response.headers.get("Set-Cookie") || "";
  const match = header.match(/sphere_admin=([^;]*)/);
  return match ? match[1] : "";
}

async function signIn(env) {
  const login = await worker.fetch(
    new Request(`${ADMIN}/login`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "CF-Connecting-IP": "203.0.113.120" },
      body: `password=${encodeURIComponent(env.ADMIN_PASSWORD)}`,
    }),
    env
  );
  assert.equal(login.status, 303);
  return cookieFrom(login);
}

async function usersPage(env, cookie) {
  return worker.fetch(
    new Request(`${ADMIN}/users`, { headers: cookie ? { Cookie: `sphere_admin=${cookie}` } : {} }),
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

async function followUsersNotice(env, cookie, response) {
  assert.equal(response.status, 303);
  const notice = flashCookieFrom(response);
  assert.ok(notice);
  const page = await worker.fetch(
    new Request(`${ADMIN}/users`, {
      headers: { Cookie: `sphere_admin=${cookie}; sphere_admin_notice=${encodeURIComponent(notice)}` },
    }),
    env
  );
  const html = await page.text();
  assert.equal(page.status, 200);
  return { page, html, notice };
}

async function postUsers(env, cookie, path, body) {
  return worker.fetch(
    new Request(`${ADMIN}${path}`, {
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

function mailEnv(db, overrides = {}) {
  const sends = [];
  const env = makeEnv(db, {
    EMAIL_FROM: FROM,
    DEMO_LOGIN_URL: LOGIN,
    SEND_EMAIL: {
      send: async (message) => {
        sends.push(message);
      },
    },
    ...overrides,
  });
  env.sends = sends;
  return env;
}

function assertNoBannedBrands(value) {
  const text = String(value);
  for (const word of BANNED) {
    const pattern = word === BANNED[2] ? new RegExp(`\\b${word}\\b`, "i") : new RegExp(word, "i");
    assert.equal(pattern.test(text), false, text);
  }
}

function proseWithoutLinks(value) {
  return String(value)
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/https?:\/\/\S+/g, "");
}

function assertNoBannedPunctuation(value) {
  const prose = proseWithoutLinks(value).replace(/(?:\d{4}-\d{2}-\d{2}T)?\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?/g, " ");
  assert.equal(prose.includes(":"), false, prose);
  assert.equal(prose.includes(";"), false, prose);
  assert.equal(prose.includes("\u2014"), false, prose);
}

function captureConsole() {
  const lines = [];
  const original = { log: console.log, error: console.error, warn: console.warn };
  console.log = (...args) => {
    lines.push(args.map(String).join(" "));
  };
  console.error = (...args) => {
    lines.push(args.map(String).join(" "));
  };
  console.warn = (...args) => {
    lines.push(args.map(String).join(" "));
  };
  return {
    lines,
    restore() {
      console.log = original.log;
      console.error = original.error;
      console.warn = original.warn;
    },
  };
}

test("demo login URL defaults to the SPHERE demo sign-in page", () => {
  assert.equal(DEFAULT_DEMO_LOGIN_URL, LOGIN);
  assert.equal(demoLoginUrl({}), LOGIN);
  assert.equal(demoLoginUrl({ DEMO_LOGIN_URL: "  " }), LOGIN);
  assert.equal(demoLoginUrl({ DEMO_LOGIN_URL: "https://demo.example/login.html" }), "https://demo.example/login.html");
  assert.equal(formatDemoUserExpiry("2026-12-31T15:30:00.000Z"), "December 31, 2026 at 15:30 UTC");
});

test("invite email includes credentials, login link, and first sign-in note", () => {
  const rendered = renderDemoUserInviteEmail(
    { name: "Alex Kim", email: "alex.kim@examplecorp.com" },
    "TempPassWord12345678",
    LOGIN
  );
  assert.equal(rendered.subject, "Your SPHERE demo access");
  assert.match(rendered.text, /^Hello Alex Kim,\n/);
  assert.match(rendered.text, /Username - alex.kim@examplecorp.com/);
  assert.match(rendered.text, /Temporary password - TempPassWord12345678/);
  assert.match(rendered.text, /Sign in - https:\/\/demo\.spheresce\.com\/login\.html/);
  assert.match(rendered.text, /You will be prompted to set your own password on first sign-in\./);
  assert.equal(rendered.text.includes("expires on"), false);
  assert.match(rendered.text, /\nThanks,\nthe SPHERE team\nhello@spheresce\.com$/);
  assert.match(rendered.html, /Hello Alex Kim,/);
  assert.match(rendered.html, /Username - alex.kim@examplecorp.com/);
  assert.match(rendered.html, /href="https:\/\/demo\.spheresce\.com\/login\.html"/);
  assert.match(rendered.html, /the SPHERE team/);
  assert.match(rendered.html, /hello@spheresce\.com/);
  assertNoBannedBrands(rendered.subject);
  assertNoBannedBrands(rendered.text);
  assertNoBannedBrands(rendered.html);
  assertNoBannedPunctuation(rendered.text);
  assertNoBannedPunctuation(rendered.html);
});

test("invite email includes the UTC expiry when one is set", () => {
  const rendered = renderDemoUserInviteEmail(
    { name: "Alex Kim", email: "alex.kim@examplecorp.com", expires_at: "2026-12-31T15:30:00.000Z" },
    "TempPassWord12345678",
    LOGIN
  );
  assert.match(rendered.text, /This account expires on December 31, 2026 at 15:30 UTC\./);
  assert.match(rendered.html, /This account expires on December 31, 2026 at 15:30 UTC\./);
  assertNoBannedPunctuation(rendered.text);
  assertNoBannedPunctuation(rendered.html);
});

test("invite HTML escapes interpolated fields", () => {
  const rendered = renderDemoUserInviteEmail(
    {
      name: `Ann <script> & "quotes"`,
      email: `ann+<x>@examplecorp.com`,
      expires_at: "2026-12-31T15:30:00.000Z",
    },
    `pw<>&"'`,
    `https://demo.spheresce.com/login.html?next=<x>`
  );
  assert.match(rendered.html, /Ann &lt;script&gt; &amp; &quot;quotes&quot;/);
  assert.match(rendered.html, /ann\+&lt;x&gt;@examplecorp.com/);
  assert.match(rendered.html, /pw&lt;&gt;&amp;&quot;&#39;/);
  assert.match(rendered.html, /href="https:\/\/demo\.spheresce\.com\/login\.html\?next=&lt;x&gt;"/);
  assert.equal(rendered.html.includes("<script>"), false);
  assert.match(rendered.text, /Hello Ann <script> & "quotes",/);
  assertNoBannedBrands(rendered.html);
});

test("reset email includes credentials, login link, and new password note", () => {
  const rendered = renderDemoUserResetEmail(
    { name: "Alex Kim", email: "alex.kim@examplecorp.com" },
    "ResetPassWord1234567",
    LOGIN
  );
  assert.equal(rendered.subject, "Your SPHERE demo password was reset");
  assert.match(rendered.text, /Username - alex.kim@examplecorp.com/);
  assert.match(rendered.text, /Temporary password - ResetPassWord1234567/);
  assert.match(rendered.text, /Sign in - https:\/\/demo\.spheresce\.com\/login\.html/);
  assert.match(rendered.text, /You will be prompted to set a new password on sign-in\./);
  assert.equal(rendered.text.includes("expires on"), false);
  assert.match(rendered.text, /\nThanks,\nthe SPHERE team\nhello@spheresce\.com$/);
  assertNoBannedBrands(rendered.subject);
  assertNoBannedBrands(rendered.text);
  assertNoBannedBrands(rendered.html);
  assertNoBannedPunctuation(rendered.text);
  assertNoBannedPunctuation(rendered.html);
});

test("reset email includes the UTC expiry when one is set", () => {
  const rendered = renderDemoUserResetEmail(
    { name: "Alex Kim", email: "alex.kim@examplecorp.com", expiresAt: "2027-01-15T08:05:00.000Z" },
    "ResetPassWord1234567",
    LOGIN
  );
  assert.match(rendered.text, /This account expires on January 15, 2027 at 08:05 UTC\./);
  assert.match(rendered.html, /This account expires on January 15, 2027 at 08:05 UTC\./);
});

test("reset HTML escapes interpolated fields", () => {
  const rendered = renderDemoUserResetEmail(
    { name: `<b>Alex</b>`, email: `alex&kim@examplecorp.com` },
    `a<b>&c`,
    LOGIN
  );
  assert.match(rendered.html, /&lt;b&gt;Alex&lt;\/b&gt;/);
  assert.match(rendered.html, /alex&amp;kim@examplecorp.com/);
  assert.match(rendered.html, /a&lt;b&gt;&amp;c/);
  assert.equal(rendered.html.includes("<b>Alex</b>"), false);
  assertNoBannedBrands(rendered.html);
});

test("adding a user emails the invite and still shows the one-time password", async () => {
  const db = createDb();
  const env = mailEnv(db);
  const cookie = await signIn(env);
  const csrf = csrfFrom(await (await usersPage(env, cookie)).text());
  const created = await postUsers(
    env,
    cookie,
    "/users",
    `csrf=${encodeURIComponent(csrf)}&email=Alex.Kim%40ExampleCorp.com&name=Alex%20Kim&role=prospect`
  );
  const shown = await followUsersNotice(env, cookie, created);
  const password = oneTimePasswordFrom(shown.html);
  assert.match(shown.html, /Invite email sent to alex.kim@examplecorp.com/);
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].to, "alex.kim@examplecorp.com");
  assert.deepEqual(env.sends[0].from, { name: "Logic Pursuits", email: "no-reply@spheresce.com" });
  assert.equal(env.sends[0].subject, "Your SPHERE demo access");
  assert.match(env.sends[0].text, /Username - alex.kim@examplecorp.com/);
  assert.match(env.sends[0].text, new RegExp(`Temporary password - ${password}`));
  assert.match(env.sends[0].text, /https:\/\/demo\.spheresce\.com\/login\.html/);
  assert.match(env.sends[0].text, /You will be prompted to set your own password on first sign-in\./);
  assert.equal(env.sends[0].text.includes("expires on"), false);
  assertNoBannedBrands(env.sends[0].subject);
  assertNoBannedBrands(env.sends[0].text);
  assertNoBannedBrands(env.sends[0].html);
  const row = db.prepare("SELECT * FROM demo_users").get();
  assert.equal(await verifyDemoPassword(password, row.password_hash, env.DEMO_PASSWORD_PEPPER), true);
});

test("adding a user with expiry includes that UTC time in the invite", async () => {
  const db = createDb();
  const env = mailEnv(db);
  const cookie = await signIn(env);
  const csrf = csrfFrom(await (await usersPage(env, cookie)).text());
  const created = await postUsers(
    env,
    cookie,
    "/users",
    `csrf=${encodeURIComponent(csrf)}&email=alex.kim@examplecorp.com&name=Alex%20Kim&role=prospect&expires_at=2026-12-31T15:30`
  );
  const shown = await followUsersNotice(env, cookie, created);
  assert.equal(shown.page.status, 200);
  assert.equal(env.sends.length, 1);
  assert.match(env.sends[0].text, /This account expires on December 31, 2026 at 15:30 UTC\./);
  assert.match(env.sends[0].html, /This account expires on December 31, 2026 at 15:30 UTC\./);
});

test("resetting a password emails the new secret and still shows it on screen", async () => {
  const db = createDb();
  const env = mailEnv(db);
  const cookie = await signIn(env);
  const csrf = csrfFrom(await (await usersPage(env, cookie)).text());
  await postUsers(
    env,
    cookie,
    "/users",
    `csrf=${encodeURIComponent(csrf)}&email=alex.kim@examplecorp.com&name=Alex%20Kim&role=prospect`
  );
  env.sends.length = 0;
  const user = db.prepare("SELECT id FROM demo_users").get();
  const reset = await postUsers(env, cookie, `/users/${user.id}/reset-password`, `csrf=${encodeURIComponent(csrf)}`);
  const shown = await followUsersNotice(env, cookie, reset);
  const password = oneTimePasswordFrom(shown.html);
  assert.match(shown.html, /Password reset email sent to alex.kim@examplecorp.com/);
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].to, "alex.kim@examplecorp.com");
  assert.equal(env.sends[0].subject, "Your SPHERE demo password was reset");
  assert.match(env.sends[0].text, new RegExp(`Temporary password - ${password}`));
  assert.match(env.sends[0].text, /You will be prompted to set a new password on sign-in\./);
  assert.equal(env.sends[0].text.includes("expires on"), false);
  assertNoBannedBrands(env.sends[0].subject);
  assertNoBannedBrands(env.sends[0].text);
  assertNoBannedBrands(env.sends[0].html);
  const row = db.prepare("SELECT password_hash FROM demo_users WHERE id = ?").get(user.id);
  assert.equal(await verifyDemoPassword(password, row.password_hash, env.DEMO_PASSWORD_PEPPER), true);
});

test("resetting a password includes expiry in the email when the user has one", async () => {
  const db = createDb();
  const env = mailEnv(db);
  const cookie = await signIn(env);
  const csrf = csrfFrom(await (await usersPage(env, cookie)).text());
  await postUsers(
    env,
    cookie,
    "/users",
    `csrf=${encodeURIComponent(csrf)}&email=alex.kim@examplecorp.com&name=Alex%20Kim&role=prospect&expires_at=2027-01-15T08:05`
  );
  env.sends.length = 0;
  const user = db.prepare("SELECT id FROM demo_users").get();
  const reset = await postUsers(env, cookie, `/users/${user.id}/reset-password`, `csrf=${encodeURIComponent(csrf)}`);
  await followUsersNotice(env, cookie, reset);
  assert.equal(env.sends.length, 1);
  assert.match(env.sends[0].text, /This account expires on January 15, 2027 at 08:05 UTC\./);
  assert.match(env.sends[0].html, /This account expires on January 15, 2027 at 08:05 UTC\./);
});

test("invite HTML escaping is used when adding a user with a crafted name", async () => {
  const db = createDb();
  const env = mailEnv(db);
  const cookie = await signIn(env);
  const csrf = csrfFrom(await (await usersPage(env, cookie)).text());
  const created = await postUsers(
    env,
    cookie,
    "/users",
    `csrf=${encodeURIComponent(csrf)}&email=alex.kim@examplecorp.com&name=${encodeURIComponent(`Ann <script>alert(1)</script>`)}&role=team`
  );
  const shown = await followUsersNotice(env, cookie, created);
  assert.equal(shown.html.includes("<script>alert(1)</script>"), false);
  assert.match(shown.html, /Ann &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.equal(env.sends[0].html.includes("<script>"), false);
  assert.match(env.sends[0].html, /Ann &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

async function assertMailFailureKeepsUser(overrides, action) {
  const db = createDb();
  const env = mailEnv(db, overrides);
  const cookie = await signIn(env);
  const csrf = csrfFrom(await (await usersPage(env, cookie)).text());
  const logs = captureConsole();
  try {
    if (action === "add") {
      const created = await postUsers(
        env,
        cookie,
        "/users",
        `csrf=${encodeURIComponent(csrf)}&email=alex.kim@examplecorp.com&name=Alex%20Kim&role=prospect`
      );
      assert.notEqual(created.status, 500);
      const shown = await followUsersNotice(env, cookie, created);
      const password = oneTimePasswordFrom(shown.html);
      assert.match(shown.html, /Invite email failed to send to alex.kim@examplecorp.com/);
      assert.match(shown.html, /Share the temporary password manually/);
      const row = db.prepare("SELECT * FROM demo_users").get();
      assert.equal(row.email, "alex.kim@examplecorp.com");
      assert.equal(await verifyDemoPassword(password, row.password_hash, env.DEMO_PASSWORD_PEPPER), true);
      assert.equal(logs.lines.some((line) => line.includes(password)), false);
      return;
    }

    await postUsers(
      env,
      cookie,
      "/users",
      `csrf=${encodeURIComponent(csrf)}&email=alex.kim@examplecorp.com&name=Alex%20Kim&role=prospect`
    );
    const user = db.prepare("SELECT id, password_hash FROM demo_users").get();
    const reset = await postUsers(env, cookie, `/users/${user.id}/reset-password`, `csrf=${encodeURIComponent(csrf)}`);
    assert.notEqual(reset.status, 500);
    const shown = await followUsersNotice(env, cookie, reset);
    const password = oneTimePasswordFrom(shown.html);
    assert.match(shown.html, /Password reset email failed to send to alex.kim@examplecorp.com/);
    assert.match(shown.html, /Share the temporary password manually/);
    const row = db.prepare("SELECT password_hash FROM demo_users WHERE id = ?").get(user.id);
    assert.notEqual(row.password_hash, user.password_hash);
    assert.equal(await verifyDemoPassword(password, row.password_hash, env.DEMO_PASSWORD_PEPPER), true);
    assert.equal(logs.lines.some((line) => line.includes(password)), false);
  } finally {
    logs.restore();
  }
}

test("add user keeps the D1 row and password when SEND_EMAIL throws", async () => {
  await assertMailFailureKeepsUser({
    SEND_EMAIL: {
      send: async () => {
        throw new Error("mailbox unavailable");
      },
    },
  }, "add");
});

test("add user keeps the D1 row and password when SEND_EMAIL is absent", async () => {
  await assertMailFailureKeepsUser({ SEND_EMAIL: undefined }, "add");
});

test("add user keeps the D1 row and password when SEND_EMAIL is unconfigured", async () => {
  await assertMailFailureKeepsUser({ SEND_EMAIL: {}, EMAIL_FROM: "" }, "add");
});

test("reset password keeps the D1 write and password when SEND_EMAIL throws", async () => {
  await assertMailFailureKeepsUser({
    SEND_EMAIL: {
      send: async () => {
        throw new Error("mailbox unavailable");
      },
    },
  }, "reset");
});

test("reset password keeps the D1 write and password when SEND_EMAIL is absent", async () => {
  await assertMailFailureKeepsUser({ SEND_EMAIL: undefined }, "reset");
});

test("reset password keeps the D1 write and password when SEND_EMAIL is unconfigured", async () => {
  await assertMailFailureKeepsUser({ SEND_EMAIL: {}, EMAIL_FROM: "" }, "reset");
});

test("a custom DEMO_LOGIN_URL is used in invite mail", async () => {
  const db = createDb();
  const env = mailEnv(db, { DEMO_LOGIN_URL: "https://demo.example/login.html" });
  const cookie = await signIn(env);
  const csrf = csrfFrom(await (await usersPage(env, cookie)).text());
  const created = await postUsers(
    env,
    cookie,
    "/users",
    `csrf=${encodeURIComponent(csrf)}&email=alex.kim@examplecorp.com&name=Alex%20Kim&role=prospect`
  );
  await followUsersNotice(env, cookie, created);
  assert.match(env.sends[0].text, /https:\/\/demo\.example\/login\.html/);
  assert.equal(env.sends[0].text.includes("https://demo.spheresce.com/login.html"), false);
});
