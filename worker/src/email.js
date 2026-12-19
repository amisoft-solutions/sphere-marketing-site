/**
 * Admin notification email. Off unless NOTIFY_EMAIL_ENABLED is the string "true".
 * The recipient is NOTIFY_TO (Worker secret or var). Never the person who submitted the form.
 * The message never includes a demo video or a viewing link.
 *
 * Approval mail is separate. It is off unless APPROVAL_EMAIL_ENABLED is "true".
 * That message goes to the requester and includes the demo video link.
 */

import { requestIncludesDemo, requestIncludesTour, REQUEST_TYPE_DEMO } from "../../shared/demo-request-validate.js";
import { escapeHtml } from "./http.js";
import { signTourToken, signVideoToken } from "./video-token.js";

export function notificationsEnabled(env) {
  return String(env && env.NOTIFY_EMAIL_ENABLED != null ? env.NOTIFY_EMAIL_ENABLED : "false").toLowerCase() === "true";
}

function labeled(label, value) {
  const text = value == null ? "" : String(value).trim();
  return text ? `${label} - ${text}` : `${label} -`;
}

export function renderAdminNotification(record, adminUrl) {
  const lines = [
    "A new SPHERE demo request is waiting for review.",
    "",
    labeled("Name", record.fullName),
    labeled("Job title", record.jobTitle),
    labeled("Organization", record.organization),
    labeled("Work email", record.workEmail),
    labeled("Phone", record.phone),
  ];
  appendFilled(lines, "Country or region", record.country);
  appendFilled(lines, "Organization type", record.organizationType);
  appendFilled(lines, "Interested in", record.interest);
  appendFilled(lines, "Heard about SPHERE", record.heardAbout);
  const consent = consentAnswer(record);
  if (consent) lines.push(labeled("Consent to be contacted", consent));
  lines.push(
    labeled("Request type", record.requestType),
    labeled("Status", record.status),
    labeled("Submitted", record.createdAt),
    "",
    "The requester is not emailed by this system.",
  );
  if (adminUrl) {
    lines.push("", `Review the queue. ${adminUrl}`);
  }
  return lines.join("\n");
}

function consentAnswer(record) {
  if (!record) return "";
  const value = Object.hasOwn(record, "consentToContact") ? record.consentToContact : record.consent_to_contact;
  if (value == null || value === "") return "";
  return value ? "yes" : "no";
}

function appendFilled(lines, label, value) {
  if (value == null) return;
  const text = String(value).trim();
  if (!text) return;
  lines.push(labeled(label, text));
}

export async function maybeNotify(env, record, options = {}) {
  if (!notificationsEnabled(env)) {
    return { sent: false, reason: "disabled" };
  }

  const to = typeof env.NOTIFY_TO === "string" ? env.NOTIFY_TO.trim() : "";
  if (!to || !to.includes("@")) {
    return { sent: false, reason: "missing-recipient" };
  }
  if (to.toLowerCase() === String(record.workEmail || "").trim().toLowerCase()) {
    return { sent: false, reason: "recipient-is-requester" };
  }

  const provider = String(env.EMAIL_PROVIDER || "off").toLowerCase();
  const subject = "New SPHERE demo request";
  const text = renderAdminNotification(record, options.adminUrl || "");

  if (provider === "off" || provider === "") {
    return { sent: false, reason: "provider-off" };
  }

  if (provider === "cloudflare_email") {
    const from = typeof env.EMAIL_FROM === "string" ? env.EMAIL_FROM.trim() : "";
    if (!from) return { sent: false, reason: "missing-from" };
    if (!env.SEND_EMAIL || typeof env.SEND_EMAIL.send !== "function") {
      return { sent: false, reason: "missing-binding" };
    }
    await env.SEND_EMAIL.send({ to, from: parseFromAddress(from), subject, text });
    return { sent: true, provider };
  }

  if (provider === "resend") {
    const from = typeof env.EMAIL_FROM === "string" ? env.EMAIL_FROM.trim() : "";
    if (!from || !env.RESEND_API_KEY) return { sent: false, reason: "missing-resend-config" };
    const fetchImpl = options.fetch || fetch;
    const response = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject,
        text,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { sent: false, reason: "provider-error" };
    return { sent: true, provider };
  }

  return { sent: false, reason: "unknown-provider" };
}

export const REQUIRED_VIDEO_URL = "https://video.spheresce.com";
export const REQUIRED_TOUR_URL = "https://tour.spheresce.com";

export function approvalEmailEnabled(env) {
  return String(env && env.APPROVAL_EMAIL_ENABLED != null ? env.APPROVAL_EMAIL_ENABLED : "false").toLowerCase() === "true";
}

export function parseFromAddress(value) {
  const raw = String(value || "").trim();
  const named = raw.match(/^(.*?)<([^>]+)>$/);
  if (!named) return raw;
  const name = named[1].trim().replace(/^"|"$/g, "");
  const email = named[2].trim();
  if (!name || !email) return raw;
  return { name, email };
}

export function videoLinkTtlDays(env) {
  const parsed = Number(env && env.VIDEO_LINK_TTL_DAYS);
  if (!Number.isFinite(parsed) || parsed < 1) return 7;
  return Math.floor(parsed);
}

export function tourLinkTtlHours(env) {
  const parsed = Number(env && env.TOUR_LINK_TTL_HOURS);
  if (!Number.isFinite(parsed) || parsed < 1) return 48;
  return Math.floor(parsed);
}

export async function createVideoLink(env, requestId, now = Date.now(), notBeforeEpoch = 0) {
  const base = typeof env.VIDEO_URL === "string" ? env.VIDEO_URL.trim() : "";
  if (base !== REQUIRED_VIDEO_URL || !env.VIDEO_LINK_SECRET) {
    throw new Error("Approval email is not configured.");
  }
  const days = videoLinkTtlDays(env);
  let expiryEpoch = Math.floor(now / 1000) + days * 86400;
  if (expiryEpoch <= notBeforeEpoch) expiryEpoch = notBeforeEpoch + 1;
  const token = await signVideoToken(env.VIDEO_LINK_SECRET, requestId, expiryEpoch);
  return {
    link: `${base}/v/${token}`,
    expiresAt: new Date(expiryEpoch * 1000).toISOString(),
    expiryEpoch,
    days,
  };
}

export async function createTourLink(env, requestId, now = Date.now(), notBeforeEpoch = 0) {
  const base = typeof env.TOUR_URL === "string" ? env.TOUR_URL.trim() : "";
  if (base !== REQUIRED_TOUR_URL || !env.VIDEO_LINK_SECRET) {
    throw new Error("Approval email is not configured.");
  }
  const hours = tourLinkTtlHours(env);
  let expiryEpoch = Math.floor(now / 1000) + hours * 3600;
  if (expiryEpoch <= notBeforeEpoch) expiryEpoch = notBeforeEpoch + 1;
  const token = await signTourToken(env.VIDEO_LINK_SECRET, requestId, expiryEpoch);
  return {
    link: `${base}/t/${token}`,
    expiresAt: new Date(expiryEpoch * 1000).toISOString(),
    expiryEpoch,
    hours,
  };
}

export function formatVideoExpiry(value) {
  let millis = NaN;
  if (value instanceof Date) millis = value.getTime();
  else if (typeof value === "number") millis = value < 1e12 ? value * 1000 : value;
  else if (typeof value === "string" && value.trim()) millis = Date.parse(value);
  if (!Number.isFinite(millis)) return "";
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(millis));
  return `${formatted} UTC`;
}

export const DEFAULT_DEMO_LOGIN_URL = "https://demo.spheresce.com/login.html";
export const DEMO_TEAM_CONTACT = "hello@spheresce.com";

export function demoLoginUrl(env) {
  const raw = typeof env?.DEMO_LOGIN_URL === "string" ? env.DEMO_LOGIN_URL.trim() : "";
  return raw || DEFAULT_DEMO_LOGIN_URL;
}

export function formatDemoUserExpiry(value) {
  let millis = NaN;
  if (value instanceof Date) millis = value.getTime();
  else if (typeof value === "number") millis = value < 1e12 ? value * 1000 : value;
  else if (typeof value === "string" && value.trim()) millis = Date.parse(value);
  if (!Number.isFinite(millis)) return "";
  const date = new Date(millis);
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(date);
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  const clock = [hours, minutes].join(":");
  return `${formatted} at ${clock} UTC`;
}

function demoUserFields(user, oneTimePassword, loginUrl) {
  const name = String((user && (user.name || user.fullName)) || "").trim();
  const email = String((user && (user.email || user.workEmail)) || "").trim();
  const password = String(oneTimePassword || "");
  const url = String(loginUrl || DEFAULT_DEMO_LOGIN_URL).trim() || DEFAULT_DEMO_LOGIN_URL;
  const expiresAt = user && (user.expires_at || user.expiresAt);
  const expiry = formatDemoUserExpiry(expiresAt);
  return { name, email, password, url, expiry };
}

function demoCredentialCopy(kind) {
  if (kind === "reset") {
    return {
      subject: "Your SPHERE demo password was reset",
      intro: "Your SPHERE demo password was reset.",
      prompt: "You will be prompted to set a new password on sign-in.",
    };
  }
  return {
    subject: "Your SPHERE demo access",
    intro: "A SPHERE demo account is ready for you.",
    prompt: "You will be prompted to set your own password on first sign-in.",
  };
}

export function renderDemoUserCredentialEmail(kind, user, oneTimePassword, loginUrl) {
  const copy = demoCredentialCopy(kind);
  const fields = demoUserFields(user, oneTimePassword, loginUrl);
  const greeting = fields.name ? `Hello ${fields.name},` : "Hello,";
  const expiryLine = fields.expiry ? `This account expires on ${fields.expiry}.` : "";
  const textLines = [
    greeting,
    "",
    copy.intro,
    "",
    `Username - ${fields.email}`,
    `Temporary password - ${fields.password}`,
    `Sign in - ${fields.url}`,
    "",
    copy.prompt,
  ];
  if (expiryLine) textLines.push(expiryLine);
  textLines.push("", "Thanks,", "the SPHERE team", DEMO_TEAM_CONTACT);

  const htmlParts = [
    `<p>${fields.name ? `Hello ${escapeHtml(fields.name)},` : "Hello,"}</p>`,
    `<p>${escapeHtml(copy.intro)}</p>`,
    `<p>Username - ${escapeHtml(fields.email)}<br />Temporary password - ${escapeHtml(fields.password)}<br />Sign in - <a href="${escapeHtml(fields.url)}">${escapeHtml(fields.url)}</a></p>`,
    `<p>${escapeHtml(copy.prompt)}</p>`,
  ];
  if (expiryLine) htmlParts.push(`<p>${escapeHtml(expiryLine)}</p>`);
  htmlParts.push(
    "<p>Thanks,</p>",
    "<p>the SPHERE team</p>",
    `<p>${escapeHtml(DEMO_TEAM_CONTACT)}</p>`
  );

  return { subject: copy.subject, text: textLines.join("\n"), html: htmlParts.join("") };
}

export function renderDemoUserInviteEmail(user, oneTimePassword, loginUrl) {
  return renderDemoUserCredentialEmail("invite", user, oneTimePassword, loginUrl);
}

export function renderDemoUserResetEmail(user, oneTimePassword, loginUrl) {
  return renderDemoUserCredentialEmail("reset", user, oneTimePassword, loginUrl);
}

async function sendDemoUserCredentialEmail(env, kind, user, oneTimePassword) {
  try {
    const to = String((user && (user.email || user.workEmail)) || "").trim();
    const fromRaw = typeof env?.EMAIL_FROM === "string" ? env.EMAIL_FROM.trim() : "";
    if (!to || !fromRaw) return { sent: false, reason: "unconfigured" };
    if (!env?.SEND_EMAIL || typeof env.SEND_EMAIL.send !== "function") {
      return { sent: false, reason: "missing-binding" };
    }
    const message = renderDemoUserCredentialEmail(kind, user, oneTimePassword, demoLoginUrl(env));
    const result = await env.SEND_EMAIL.send({
      to,
      from: parseFromAddress(fromRaw),
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    if (result && (result.sent === false || result.success === false)) {
      return { sent: false, reason: "provider-error" };
    }
    return { sent: true };
  } catch {
    console.error("demo user email failed");
    return { sent: false, reason: "error" };
  }
}

export async function sendDemoUserInviteEmail(env, user, oneTimePassword) {
  return sendDemoUserCredentialEmail(env, "invite", user, oneTimePassword);
}

export async function sendDemoUserResetEmail(env, user, oneTimePassword) {
  return sendDemoUserCredentialEmail(env, "reset", user, oneTimePassword);
}

function requestTypeOf(row) {
  const value = row && (row.request_type || row.requestType);
  return typeof value === "string" && value.trim() ? value.trim() : REQUEST_TYPE_DEMO;
}

function expiryLineFor(expiresAt, tour) {
  const expiry = formatVideoExpiry(expiresAt);
  if (tour) {
    return expiry
      ? `This tour link is just for you and expires on ${expiry}.`
      : "This tour link is just for you.";
  }
  return expiry
    ? `This link is just for you and expires on ${expiry}.`
    : "This link is just for you.";
}

export function renderApprovalEmail(row, link, expiresAt, tourLink, tourExpiresAt) {
  const name = String((row && (row.full_name || row.fullName)) || "").trim();
  const requestType = requestTypeOf(row);
  const wantsDemo = requestIncludesDemo(requestType);
  const wantsTour = requestIncludesTour(requestType);
  const demoUrl = wantsDemo ? String(link || "").trim() : "";
  const tourUrl = wantsTour ? String(tourLink || "").trim() : "";
  const demoExpiry = wantsDemo ? expiresAt : "";
  const tourExpiry = wantsTour ? (tourExpiresAt || (wantsDemo ? "" : expiresAt)) : "";
  const greeting = name ? `Hello ${name},` : "Hello,";
  const followUp = wantsDemo
    ? "Someone from Logic Pursuits will contact you soon to schedule a live demo."
    : "Someone from Logic Pursuits will contact you soon.";
  const textLines = [greeting, ""];
  const htmlParts = [`<p>${name ? `Hello ${escapeHtml(name)},` : "Hello,"}</p>`];
  if (wantsDemo) {
    const demoExpiryLine = expiryLineFor(demoExpiry, false);
    textLines.push("Here is a quick overview video to help you get started.", demoUrl, "", demoExpiryLine, "");
    htmlParts.push(
      "<p>Here is a quick overview video to help you get started.</p>",
      `<p><a href="${escapeHtml(demoUrl)}">${escapeHtml(demoUrl)}</a></p>`,
      `<p>${escapeHtml(demoExpiryLine)}</p>`
    );
  }
  if (wantsTour) {
    const tourExpiryLine = expiryLineFor(tourExpiry, wantsDemo);
    textLines.push("Here is a product tour to help you get started.", tourUrl, "", tourExpiryLine, "");
    htmlParts.push(
      "<p>Here is a product tour to help you get started.</p>",
      `<p><a href="${escapeHtml(tourUrl)}">${escapeHtml(tourUrl)}</a></p>`,
      `<p>${escapeHtml(tourExpiryLine)}</p>`
    );
  }
  textLines.push(followUp, "", "Thanks,", "Logic Pursuits");
  htmlParts.push(`<p>${followUp}</p>`, "<p>Thanks,</p>", "<p>Logic Pursuits</p>");
  const subject = wantsDemo && wantsTour
    ? "Your SPHERE demo and product tour"
    : wantsTour
      ? "Your SPHERE product tour"
      : "Your SPHERE demo";
  return { subject, text: textLines.join("\n"), html: htmlParts.join("") };
}

export async function sendApprovalEmail(env, row) {
  if (!approvalEmailEnabled(env)) return { sent: false, reason: "disabled" };
  const to = String((row && (row.work_email || row.workEmail)) || "").trim();
  const fromRaw = typeof env.EMAIL_FROM === "string" ? env.EMAIL_FROM.trim() : "";
  if (!to || !fromRaw) throw new Error("Approval email is not configured.");
  if (!env.SEND_EMAIL || typeof env.SEND_EMAIL.send !== "function") {
    throw new Error("Email sending is not configured.");
  }
  const requestType = requestTypeOf(row);
  const wantsDemo = requestIncludesDemo(requestType);
  const wantsTour = requestIncludesTour(requestType);
  if (!wantsDemo && !wantsTour) throw new Error("Approval email is not configured.");
  const requestId = row.id || row.requestId;
  let videoLink = null;
  let tourLink = null;
  if (wantsDemo) {
    const previous = row && row.video_link_expires_at ? Math.floor(Date.parse(row.video_link_expires_at) / 1000) : 0;
    const natural = Math.floor(Date.now() / 1000) + videoLinkTtlDays(env) * 86400;
    const notBefore = row && row.approval_email_sent_at ? Math.max(previous, natural) : previous;
    videoLink = await createVideoLink(env, requestId, Date.now(), notBefore);
  }
  if (wantsTour) {
    const previous = row && row.tour_link_expires_at ? Math.floor(Date.parse(row.tour_link_expires_at) / 1000) : 0;
    const natural = Math.floor(Date.now() / 1000) + tourLinkTtlHours(env) * 3600;
    const notBefore = row && row.approval_email_sent_at ? Math.max(previous, natural) : previous;
    tourLink = await createTourLink(env, requestId, Date.now(), notBefore);
  }
  const message = renderApprovalEmail(
    row,
    videoLink ? videoLink.link : "",
    videoLink ? videoLink.expiresAt : "",
    tourLink ? tourLink.link : "",
    tourLink ? tourLink.expiresAt : ""
  );
  await env.SEND_EMAIL.send({
    to,
    from: parseFromAddress(fromRaw),
    subject: message.subject,
    text: message.text,
    html: message.html,
  });
  return {
    sent: true,
    expiresAt: videoLink ? videoLink.expiresAt : null,
    tourExpiresAt: tourLink ? tourLink.expiresAt : null,
    link: videoLink ? videoLink.link : null,
    tourLink: tourLink ? tourLink.link : null,
  };
}
