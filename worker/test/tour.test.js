import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.js";
import { handleTour } from "../src/tour.js";
import { signTourToken, signVideoToken, verifyTourToken, verifyVideoToken } from "../src/video-token.js";
import { createDb, makeEnv } from "./helpers.js";

const SECRET = "test-video-secret";
const ID = "66666666-6666-4666-8666-666666666666";
const TOUR = "https://tour.spheresce.com";
const DENIED = "https://www.spheresce.com/#contact?type=tour";

const ASSETS = {
  "tour/index.html": { type: "html", body: "<!DOCTYPE html><title>SPHERE tour</title><p>Tour player</p>" },
  "tour/video/index.m3u8": { type: "m3u8", body: "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:8.0,\nseg0000.ts\n" },
  "tour/video/seg0000.ts": { type: "ts", body: "0123456789abcdef" },
  "tour/vendor/hls.min.js": { type: "js", body: "window.Hls=function(){};" },
  "tour/tour.vtt": { type: "vtt", body: "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello\n" },
  "tour/chapters.vtt": { type: "vtt", body: "WEBVTT\n\n00:00:00.000 --> 00:00:08.000\nIntro\n" },
  "tour/poster.jpg": { type: "jpg", body: "jpeg-bytes-here" },
};

function bytesOf(value) {
  return new TextEncoder().encode(value);
}

function bucket() {
  return {
    async head(key) {
      const asset = ASSETS[key];
      return asset ? { size: bytesOf(asset.body).length } : null;
    },
    async get(key, options = {}) {
      const asset = ASSETS[key];
      if (!asset) return null;
      const bytes = bytesOf(asset.body);
      let offset = 0;
      let length = bytes.length;
      if (options.range) {
        offset = options.range.offset;
        length = options.range.length;
      }
      const slice = bytes.slice(offset, offset + length);
      return {
        size: bytes.length,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(slice);
            controller.close();
          },
        }),
      };
    },
  };
}

function tourEnv(db) {
  return makeEnv(db, {
    VIDEO_LINK_SECRET: SECRET,
    VIDEO_BUCKET: bucket(),
    TOUR_URL: TOUR,
    TOUR_LINK_TTL_HOURS: "48",
  });
}

async function approvedTour(db, {
  status = "approved",
  requestType = "Product tour request",
  expiryEpoch,
  secret = SECRET,
} = {}) {
  const expiry = expiryEpoch ?? Math.floor(Date.now() / 1000) + 3600;
  const token = await signTourToken(secret, ID, expiry);
  db.prepare(
    `INSERT INTO demo_requests (
      id, created_at, updated_at, status, request_type, full_name, job_title, organization,
      work_email, phone, consent_to_contact, tour_link_expires_at
    ) VALUES (?, ?, ?, ?, ?, 'Jordan Lee', 'Role', 'Org', 'person@example.com', '+1 202 555 0199', 0, ?)`
  ).run(
    ID,
    "2026-11-24T00:00:00.000Z",
    "2026-11-24T00:00:00.000Z",
    status,
    requestType,
    new Date(expiry * 1000).toISOString()
  );
  return { token, expiry };
}

function cookieFrom(response) {
  const header = response.headers.get("Set-Cookie") || "";
  const match = header.match(/sphere_tour=([^;]*)/);
  return match ? match[1] : "";
}

function assertTourHeaders(response) {
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
  assert.equal(response.headers.get("X-Robots-Tag"), "noindex");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
}

async function openTour(env, token) {
  const start = await worker.fetch(new Request(`${TOUR}/t/${token}`), env);
  assert.equal(start.status, 302);
  assert.equal(start.headers.get("Location"), "/");
  const cookie = cookieFrom(start);
  assert.ok(cookie);
  return cookie;
}

test("tour tokens verify, expire, and stay distinct from demo tokens", async () => {
  const expiry = Math.floor(Date.now() / 1000) + 100;
  const tourToken = await signTourToken(SECRET, ID, expiry);
  const demoToken = await signVideoToken(SECRET, ID, expiry);
  const ok = await verifyTourToken(SECRET, tourToken);
  assert.equal(ok.ok, true);
  assert.equal(ok.id, ID);
  assert.equal((await verifyVideoToken(SECRET, tourToken)).ok, false);
  assert.equal((await verifyTourToken(SECRET, demoToken)).ok, false);
  const expired = await verifyTourToken(SECRET, tourToken, expiry + 1);
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, "expired");
});

test("a valid tour link sets a cookie and serves the allowlisted player files", async () => {
  const db = createDb();
  const { token, expiry } = await approvedTour(db);
  const env = tourEnv(db);
  const start = await worker.fetch(new Request(`${TOUR}/t/${token}`), env);
  assert.equal(start.status, 302);
  assert.equal(start.headers.get("Location"), "/");
  assertTourHeaders(start);
  const setCookie = start.headers.get("Set-Cookie") || "";
  assert.match(setCookie, /sphere_tour=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Path=\//);
  assert.match(setCookie, /Max-Age=/);
  const cookie = cookieFrom(start);
  assert.equal(cookie, token);

  const paths = [
    ["/", "Tour player", "text/html; charset=utf-8"],
    ["/index.html", "Tour player", "text/html; charset=utf-8"],
    ["/video/index.m3u8", "#EXTM3U", "application/vnd.apple.mpegurl"],
    ["/video/seg0000.ts", "0123456789abcdef", "video/mp2t"],
    ["/tour.vtt", "WEBVTT", "text/vtt; charset=utf-8"],
    ["/chapters.vtt", "Intro", "text/vtt; charset=utf-8"],
    ["/poster.jpg", "jpeg-bytes-here", "image/jpeg"],
    ["/vendor/hls.min.js", "window.Hls", "application/javascript; charset=utf-8"],
  ];
  for (const [path, snippet, type] of paths) {
    const response = await worker.fetch(
      new Request(`${TOUR}${path}`, { headers: { Cookie: `sphere_tour=${cookie}` } }),
      env
    );
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("Content-Type"), type, path);
    assertTourHeaders(response);
    assert.match(await response.text(), new RegExp(snippet.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }

  const later = await worker.fetch(
    new Request(`${TOUR}/video/index.m3u8`, { headers: { Cookie: `sphere_tour=${cookie}` } }),
    env
  );
  assert.equal(later.status, 200);
  const checked = await verifyTourToken(SECRET, cookie);
  assert.equal(checked.expiry, expiry);
});

test("bare tour visits redirect and media requests stay forbidden without a cookie", async () => {
  const db = createDb();
  const env = tourEnv(db);
  for (const path of ["/", "/index.html"]) {
    const response = await worker.fetch(new Request(`${TOUR}${path}`), env);
    assert.equal(response.status, 302, path);
    assert.equal(response.headers.get("Location"), DENIED);
    assertTourHeaders(response);
  }
  for (const path of ["/video/index.m3u8", "/video/seg0000.ts", "/tour.vtt", "/poster.jpg", "/vendor/hls.min.js"]) {
    const response = await worker.fetch(new Request(`${TOUR}${path}`), env);
    assert.equal(response.status, 403, path);
    assertTourHeaders(response);
  }
});

test("expired, invalid, and revoked tour access is denied", async () => {
  const db = createDb();
  const expiredEpoch = Math.floor(Date.now() / 1000) - 10;
  const { token } = await approvedTour(db, { expiryEpoch: expiredEpoch });
  const env = tourEnv(db);
  const expired = await worker.fetch(new Request(`${TOUR}/t/${token}`), env);
  assert.equal(expired.status, 302);
  assert.equal(expired.headers.get("Location"), DENIED);

  const invalid = await worker.fetch(new Request(`${TOUR}/t/not-a-token`), env);
  assert.equal(invalid.status, 302);
  assert.equal(invalid.headers.get("Location"), DENIED);

  db.prepare("UPDATE demo_requests SET tour_link_expires_at = ? WHERE id = ?")
    .run(new Date((Math.floor(Date.now() / 1000) + 3600) * 1000).toISOString(), ID);
  const live = await signTourToken(SECRET, ID, Math.floor(Date.parse(db.prepare("SELECT tour_link_expires_at FROM demo_requests WHERE id = ?").get(ID).tour_link_expires_at) / 1000));
  const cookie = await openTour(env, live);

  db.prepare("UPDATE demo_requests SET status = 'rejected' WHERE id = ?").run(ID);
  const revokedStatus = await worker.fetch(
    new Request(`${TOUR}/`, { headers: { Cookie: `sphere_tour=${cookie}` } }),
    env
  );
  assert.equal(revokedStatus.status, 302);
  const revokedMedia = await worker.fetch(
    new Request(`${TOUR}/video/seg0000.ts`, { headers: { Cookie: `sphere_tour=${cookie}` } }),
    env
  );
  assert.equal(revokedMedia.status, 403);

  db.prepare("UPDATE demo_requests SET status = 'approved', tour_link_expires_at = ? WHERE id = ?")
    .run(new Date((Math.floor(Date.now() / 1000) + 7200) * 1000).toISOString(), ID);
  const rotated = await worker.fetch(
    new Request(`${TOUR}/video/index.m3u8`, { headers: { Cookie: `sphere_tour=${cookie}` } }),
    env
  );
  assert.equal(rotated.status, 403);

  db.prepare("UPDATE demo_requests SET tour_link_expires_at = NULL WHERE id = ?").run(ID);
  const cleared = await worker.fetch(
    new Request(`${TOUR}/`, { headers: { Cookie: `sphere_tour=${cookie}` } }),
    env
  );
  assert.equal(cleared.status, 302);
});

test("demo tokens cannot open the tour and tour tokens cannot open the demo", async () => {
  const db = createDb();
  const expiry = Math.floor(Date.now() / 1000) + 3600;
  const tourToken = await signTourToken(SECRET, ID, expiry);
  const demoToken = await signVideoToken(SECRET, ID, expiry);
  db.prepare(
    `INSERT INTO demo_requests (
      id, created_at, updated_at, status, request_type, full_name, job_title, organization,
      work_email, phone, consent_to_contact, video_link_expires_at, tour_link_expires_at
    ) VALUES (?, ?, ?, 'approved', 'Demo and product tour request', 'Jordan Lee', 'Role', 'Org', 'person@example.com', '+1 202 555 0199', 0, ?, ?)`
  ).run(
    ID,
    "2026-11-24T00:00:00.000Z",
    "2026-11-24T00:00:00.000Z",
    new Date(expiry * 1000).toISOString(),
    new Date(expiry * 1000).toISOString()
  );
  const env = tourEnv(db);
  const demoOnTour = await worker.fetch(new Request(`${TOUR}/t/${demoToken}`), env);
  assert.equal(demoOnTour.status, 302);
  assert.equal(demoOnTour.headers.get("Location"), DENIED);
  const demoCookie = await worker.fetch(
    new Request(`${TOUR}/`, { headers: { Cookie: `sphere_tour=${demoToken}` } }),
    env
  );
  assert.equal(demoCookie.status, 302);

  const tourOnDemo = await worker.fetch(new Request(`https://video.spheresce.com/v/${tourToken}`), env);
  assert.equal(tourOnDemo.status, 404);
});

test("disallowed tour paths stay closed and range requests work", async () => {
  const db = createDb();
  const { token } = await approvedTour(db, { requestType: "Demo and product tour request" });
  const env = tourEnv(db);
  const cookie = await openTour(env, token);

  for (const path of ["/video/%2e%2e%2findex.html", "/video/seg000.ts", "/video/seg00000.ts", "/secret.txt", "/tour/index.html", "/vendor/hls.LICENSE.txt"]) {
    const response = await worker.fetch(
      new Request(`${TOUR}${path}`, { headers: { Cookie: `sphere_tour=${cookie}` } }),
      env
    );
    assert.equal(response.status, 404, path);
    assertTourHeaders(response);
  }
  const traversal = await handleTour(
    {
      url: `${TOUR}/video/../secret.txt`,
      method: "GET",
      headers: { get: (name) => (String(name).toLowerCase() === "cookie" ? `sphere_tour=${cookie}` : null) },
    },
    env
  );
  assert.equal(traversal.status, 404);
  assertTourHeaders(traversal);

  const ranged = await worker.fetch(
    new Request(`${TOUR}/video/seg0000.ts`, {
      headers: { Cookie: `sphere_tour=${cookie}`, Range: "bytes=0-4" },
    }),
    env
  );
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get("Content-Range"), "bytes 0-4/16");
  assert.equal(ranged.headers.get("Content-Length"), "5");
  assert.equal(new TextDecoder().decode(await ranged.arrayBuffer()), "01234");
  assertTourHeaders(ranged);

  const unsat = await worker.fetch(
    new Request(`${TOUR}/video/seg0000.ts`, {
      headers: { Cookie: `sphere_tour=${cookie}`, Range: "bytes=100-120" },
    }),
    env
  );
  assert.equal(unsat.status, 416);
  assert.match(unsat.headers.get("Content-Range"), /bytes \*\/16/);
  assertTourHeaders(unsat);
});

test("the tour host does not serve admin, the API, or a demo-only approval", async () => {
  const db = createDb();
  const expiry = Math.floor(Date.now() / 1000) + 3600;
  const token = await signTourToken(SECRET, ID, expiry);
  db.prepare(
    `INSERT INTO demo_requests (
      id, created_at, updated_at, status, request_type, full_name, job_title, organization,
      work_email, phone, consent_to_contact, tour_link_expires_at
    ) VALUES (?, ?, ?, 'approved', 'Demo request', 'Jordan Lee', 'Role', 'Org', 'person@example.com', '+1 202 555 0199', 0, ?)`
  ).run(ID, "2026-11-24T00:00:00.000Z", "2026-11-24T00:00:00.000Z", new Date(expiry * 1000).toISOString());
  const env = tourEnv(db);
  const denied = await worker.fetch(new Request(`${TOUR}/t/${token}`), env);
  assert.equal(denied.status, 302);
  assert.equal(denied.headers.get("Location"), DENIED);

  const admin = await worker.fetch(new Request(`${TOUR}/admin`), env);
  assert.equal(admin.status, 403);
  const api = await worker.fetch(new Request(`${TOUR}/api/demo-requests`, { method: "POST" }), env);
  assert.equal(api.status, 403);
});
