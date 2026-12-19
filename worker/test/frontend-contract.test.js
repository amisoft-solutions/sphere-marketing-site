import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../../", import.meta.url);

function read(path) {
  return readFileSync(new URL(path, root), "utf8");
}

const banned = [["Ami", "soft"].join(""), ["ATU", "LIT"].join(""), ["MA", "RS"].join("")];

const customerFiles = [
  "index.html",
  "styles.css",
  "main.js",
  "demo-form.js",
  "config.js",
  "README.md",
  "shared/demo-request-validate.js",
  "scripts/assemble-site.sh",
  ".github/workflows/pages.yml",
  ".github/workflows/worker-tests.yml",
  "worker/src/index.js",
  "worker/src/admin.js",
  "worker/src/demo-users.js",
  "worker/src/demo-password.js",
  "worker/src/email.js",
  "worker/src/tour.js",
  "worker/src/video-token.js",
  "worker/src/http.js",
  "worker/src/cors.js",
  "worker/src/rate-limit.js",
  "worker/wrangler.toml",
  "worker/README.md",
  "worker/.dev.vars.example",
];

test("customer-facing files do not name other companies or an inbox", () => {
  const email = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
  // The internal alert inbox is config, not customer copy. Only these two files may name it.
  const internalInbox = ["info@amisoft", "solutions.net"].join("");
  const mayNameInbox = new Set(["worker/wrangler.toml", "worker/README.md"]);
  for (const path of customerFiles) {
    const raw = read(path);
    const text = mayNameInbox.has(path) ? raw.split(internalInbox).join("") : raw;
    for (const word of banned) {
      const pattern = word === banned[2] ? new RegExp(`\\b${word}\\b`, "i") : new RegExp(word, "i");
      assert.equal(pattern.test(text), false, `${path} contains ${word}`);
    }
    const allowedFrom = ["no-reply@", "spheresce.com"].join("");
    const allowedContact = ["hello@", "spheresce.com"].join("");
    const withoutAllowed = text.split(allowedFrom).join("").split(allowedContact).join("");
    assert.equal(email.test(withoutAllowed), false, `${path} contains an email address`);
    assert.equal(text.includes("mailto:"), false, path);
  }
});

test("the contact section keeps its copy and replaces the mailto with the form", () => {
  const html = read("index.html");
  assert.match(html, /See SPHERE on your next study/);
  assert.match(html, /Request a walkthrough tailored to biometrics workflows/);
  assert.match(html, /Serious booth conversation\. No invented case studies\./);
  assert.match(html, /One governed workspace from data to/);
  assert.match(html, /Built for biometrics teams who deliver studies/);
  assert.match(html, /Inspection-minded by design/);
  assert.match(html, /id="demo-request-form"/);
  assert.match(html, /name="fullName"/);
  assert.match(html, /name="jobTitle"/);
  assert.match(html, /name="organization"/);
  assert.match(html, /name="workEmail"/);
  assert.match(html, /name="phone"/);
  assert.match(html, /name="fax_number"/);
  assert.match(html, /name="requestType"/);
  assert.match(html, /value="Demo request"/);
  assert.match(html, /value="Product tour request"/);
  assert.match(html, /value="Demo and product tour request"/);
  assert.match(html, /Demo video/);
  assert.match(html, /Product tour/);
  assert.match(html, />\s*Both\s*</);
  assert.equal(html.includes('name="country"'), false);
  assert.equal(html.includes('name="organizationType"'), false);
  assert.equal(html.includes('name="interest"'), false);
  assert.equal(html.includes('name="heardAbout"'), false);
  assert.equal(html.includes('name="consentToContact"'), false);
  assert.match(html, /aria-describedby="full-name-error"/);
  assert.match(html, /aria-invalid="false"/);
  assert.equal((html.match(/href="#demo-request-form"/g) || []).length, 3);
  assert.equal(html.includes("#contact?type=demo"), false);
  assert.match(read("demo-form.js"), /#demo-request-form/);
  assert.match(read("demo-form.js"), /#contact\?type=demo/);
  assert.match(read("demo-form.js"), /#contact\?type=tour/);
  assert.match(read("demo-form.js"), /type === "tour"/);
  assert.match(read("demo-form.js"), /REQUEST_TYPE_TOUR/);
  assert.match(read("shared/demo-request-validate.js"), /Product tour request/);
  assert.match(read("shared/demo-request-validate.js"), /Demo and product tour request/);
  assert.match(read("main.js"), /site-nav/);
  assert.match(read("config.js"), /https:\/\/sphere-demo-requests\.aged-bonus-5453\.workers\.dev\/api\/demo-requests/);
  assert.equal(read("config.js").includes("<account>"), false);
  assert.equal(read("config.js").includes("Do not merge"), false);
  assert.match(read("demo-form.js"), /from "\.\/shared\/demo-request-validate\.js"/);
  assert.equal(read("demo-form.js").includes("worker/"), false);
  assert.match(read("demo-form.js"), /The SPHERE team will review the request and follow up/);
  assert.equal(existsSync(new URL("worker/src/validate.js", root)), false);
});

test("demo request migrations do not drop columns", () => {
  const names = readdirSync(new URL("worker/migrations/", root));
  assert.ok(names.includes("0001_init.sql"));
  assert.ok(names.includes("0004_consent_nullable.sql"));
  assert.ok(names.includes("0005_tour_link.sql"));
  assert.ok(names.includes("0006_demo_users.sql"));
  assert.match(read("worker/migrations/0005_tour_link.sql"), /ADD COLUMN tour_link_expires_at TEXT/);
  assert.match(read("worker/migrations/0006_demo_users.sql"), /CREATE TABLE demo_users/);
  assert.match(read("worker/migrations/0006_demo_users.sql"), /CREATE TABLE demo_sessions/);
  for (const name of names) {
    const sql = read(`worker/migrations/${name}`);
    assert.equal(/drop\s+column/i.test(sql), false, name);
    if (name !== "0004_consent_nullable.sql") assert.equal(/drop\s+table/i.test(sql), false, name);
  }
  const consent = read("worker/migrations/0004_consent_nullable.sql");
  assert.match(consent, /consent_to_contact INTEGER CHECK \(consent_to_contact IN \(0, 1\)\)/);
  assert.match(consent, /INSERT INTO demo_requests_consent/);
});

test("worker config matches production email settings and keeps localhost closed", () => {
  const toml = read("worker/wrangler.toml");
  assert.match(toml, /NOTIFY_EMAIL_ENABLED = "true"/);
  assert.match(toml, /NOTIFY_TO = "info@amisoftsolutions\.net"/);
  assert.equal(read("worker/src/email.js").includes("amisoft"), false);
  assert.match(toml, /EMAIL_PROVIDER = "cloudflare_email"/);
  assert.match(toml, /APPROVAL_EMAIL_ENABLED = "true"/);
  assert.match(toml, /\[\[send_email\]\]/);
  assert.match(toml, /allowed_sender_addresses = \["no-reply@spheresce.com"\]/);
  assert.equal(read("worker/src/email.js").includes("replyTo"), false);
  assert.equal(toml.includes("allowed_destination_addresses"), false);
  assert.equal(toml.includes("destination_address"), false);
  assert.match(toml, /ALLOW_LOCALHOST = "false"/);
  assert.match(toml, /TOUR_URL = "https:\/\/tour\.spheresce\.com"/);
  assert.match(toml, /TOUR_LINK_TTL_HOURS = "48"/);
  assert.match(toml, /DEMO_LOGIN_URL = "https:\/\/demo\.spheresce\.com\/login\.html"/);
  assert.equal(/^\s*ADMIN_PASSWORD\s*=/m.test(toml), false);
  assert.match(toml, /pattern = "tour\.spheresce\.com"/);
  assert.match(toml, /VIDEO_LINK_TTL_DAYS = "7"/);
  assert.match(toml, /database_id = "<d1-database-id>"/);
  assert.match(toml, /https:\/\/www\.spheresce\.com/);
  assert.equal(toml.includes("github.io"), false);
  assert.equal(/^\s*account_id\s*=/m.test(toml), false);
  assert.match(read("worker/.dev.vars.example"), /ALLOW_LOCALHOST=true/);
  assert.match(read("worker/README.md"), /npx wrangler d1 migrations apply sphere-demo-requests --remote/);
  assert.match(read("worker/README.md"), /NOTIFY_EMAIL_ENABLED/);
  assert.match(read("scripts/assemble-site.sh"), /worker is not included|worker\/ is not included|Refusing to publish worker/);
  assert.match(read(".github/workflows/pages.yml"), /assemble-site\.sh/);
  assert.match(read(".github/workflows/worker-tests.yml"), /npm test/);
});
