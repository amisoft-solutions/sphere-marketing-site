import { requestIncludesTour } from "../../shared/demo-request-validate.js";
import { cookieValue } from "./http.js";
import { parseByteRange } from "./video.js";
import { verifyTourToken } from "./video-token.js";

export const TOUR_HOST = "tour.spheresce.com";
export const TOUR_COOKIE = "sphere_tour";
export const TOUR_DENIED_LOCATION = "https://www.spheresce.com/#contact?type=tour";

const TOUR_PREFIX = "tour/";
const SEGMENT_RE = /^\/video\/seg(\d{4})\.ts$/;

const ALLOWLIST = {
  "/": { key: "tour/index.html", type: "text/html; charset=utf-8", page: true },
  "/index.html": { key: "tour/index.html", type: "text/html; charset=utf-8", page: true },
  "/video/index.m3u8": { key: "tour/video/index.m3u8", type: "application/vnd.apple.mpegurl" },
  "/vendor/hls.min.js": { key: "tour/vendor/hls.min.js", type: "application/javascript; charset=utf-8" },
  "/tour.vtt": { key: "tour/tour.vtt", type: "text/vtt; charset=utf-8" },
  "/chapters.vtt": { key: "tour/chapters.vtt", type: "text/vtt; charset=utf-8" },
  "/poster.jpg": { key: "tour/poster.jpg", type: "image/jpeg" },
};

export async function handleTour(request, env) {
  try {
    const url = new URL(request.url);
    const pathname = url.pathname;
    if (request.method !== "GET" && request.method !== "HEAD") {
      return deny(pathname);
    }
    const tokenMatch = pathname.match(/^\/t\/([^/]+)$/);
    if (tokenMatch) return await consumeTourLink(request, env, tokenMatch[1]);
    const access = await authorizeTourCookie(request, env);
    if (!access.ok) return deny(pathname);
    if (hasUnsafePath(request.url, pathname)) return notFound();
    const asset = resolveTourAsset(pathname);
    if (!asset) return notFound();
    return await serveTourAsset(request, env, asset);
  } catch (err) {
    console.error("tour request failed", err && err.message);
    return unavailable(request);
  }
}

async function consumeTourLink(request, env, rawToken) {
  const access = await authorizeTourToken(env, rawToken);
  if (!access.ok) return redirectDenied();
  const maxAge = Math.max(0, access.expiry - Math.floor(Date.now() / 1000));
  return new Response(null, {
    status: 302,
    headers: tourHeaders({
      Location: "/",
      "Set-Cookie": tourCookie(access.token, access.expiry, maxAge),
    }),
  });
}

async function authorizeTourCookie(request, env) {
  const token = cookieValue(request, TOUR_COOKIE);
  if (!token) return { ok: false, reason: "invalid" };
  return authorizeTourToken(env, token);
}

async function authorizeTourToken(env, rawToken) {
  let decoded = rawToken;
  try {
    decoded = decodeURIComponent(rawToken);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  const checked = await verifyTourToken(env && env.VIDEO_LINK_SECRET, decoded);
  if (!checked.ok) return checked;
  if (!env || !env.DB) return { ok: false, reason: "revoked" };
  const row = await env.DB.prepare(
    "SELECT status, request_type, tour_link_expires_at FROM demo_requests WHERE id = ?"
  ).bind(checked.id).first();
  if (!row || row.status !== "approved" || !requestIncludesTour(row.request_type) || !row.tour_link_expires_at) {
    return { ok: false, reason: "revoked" };
  }
  const storedEpoch = Math.floor(Date.parse(row.tour_link_expires_at) / 1000);
  if (storedEpoch !== checked.expiry) return { ok: false, reason: "revoked" };
  return { ...checked, token: decoded };
}

function hasUnsafePath(rawUrl, pathname) {
  const raw = String(rawUrl || "");
  if (raw.includes("..") || raw.includes("\\") || /%2e/i.test(raw) || /%2f/i.test(raw) || /%5c/i.test(raw)) {
    return true;
  }
  return pathname.includes("..") || pathname.includes("//") || pathname.includes("\\");
}

function resolveTourAsset(pathname) {
  if (Object.hasOwn(ALLOWLIST, pathname)) return ALLOWLIST[pathname];
  const segment = SEGMENT_RE.exec(pathname);
  if (!segment) return null;
  return { key: `${TOUR_PREFIX}video/seg${segment[1]}.ts`, type: "video/mp2t" };
}

async function serveTourAsset(request, env, asset) {
  if (!env || !env.VIDEO_BUCKET) return unavailable(request);
  const head = await env.VIDEO_BUCKET.head(asset.key);
  if (!head) return notFound();
  const size = Number(head.size);
  const range = parseByteRange(request.headers.get("Range"), size);
  if (!range.ok) {
    return new Response(request.method === "HEAD" ? null : "Range not satisfiable", {
      status: 416,
      headers: tourHeaders({
        "Content-Type": "text/plain; charset=utf-8",
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes */${size}`,
      }),
    });
  }
  const object = await env.VIDEO_BUCKET.get(
    asset.key,
    range.full ? undefined : { range: { offset: range.offset, length: range.length } }
  );
  if (!object) return notFound();
  const headers = tourHeaders({
    "Content-Type": asset.type,
    "Accept-Ranges": "bytes",
  });
  if (range.full) {
    headers["Content-Length"] = String(size);
    return new Response(request.method === "HEAD" ? null : object.body, { status: 200, headers });
  }
  headers["Content-Length"] = String(range.length);
  headers["Content-Range"] = `bytes ${range.start}-${range.end}/${size}`;
  return new Response(request.method === "HEAD" ? null : object.body, { status: 206, headers });
}

function deny(pathname) {
  if (pathname === "/" || pathname === "/index.html") return redirectDenied();
  return new Response("Forbidden", {
    status: 403,
    headers: tourHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
  });
}

function redirectDenied() {
  return new Response(null, {
    status: 302,
    headers: tourHeaders({ Location: TOUR_DENIED_LOCATION }),
  });
}

function notFound() {
  return new Response("Not found", {
    status: 404,
    headers: tourHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
  });
}

function unavailable(request) {
  const text = "This tour is temporarily unavailable. Please try again later.";
  return new Response(request.method === "HEAD" ? null : text, {
    status: 404,
    headers: tourHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
  });
}

function tourCookie(token, expiryEpoch, maxAge) {
  const parts = [
    `${TOUR_COOKIE}=${token}`,
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${maxAge}`,
    `Expires=${new Date(expiryEpoch * 1000).toUTCString()}`,
  ];
  return parts.join("; ");
}

function tourHeaders(extra = {}) {
  return {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex",
    "X-Content-Type-Options": "nosniff",
    ...extra,
  };
}
