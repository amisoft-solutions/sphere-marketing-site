import {
  REQUEST_TYPE_BOTH,
  REQUEST_TYPE_DEMO,
  REQUEST_TYPE_TOUR,
  validateDemoRequest,
} from "./shared/demo-request-validate.js";

var FIELD_IDS = {
  fullName: "full-name",
  jobTitle: "job-title",
  organization: "organization",
  workEmail: "work-email",
  phone: "phone",
  requestType: "request-type",
};

var FORM_HASH = "#demo-request-form";

var RETRY = "Something went wrong while sending your request. Please try again.";
var submitting = false;

function reducedMotion() {
  return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function requestTypeFromQuery(query) {
  var type = new URLSearchParams(query || "").get("type");
  if (type === "tour") return REQUEST_TYPE_TOUR;
  if (type === "both") return REQUEST_TYPE_BOTH;
  if (type === "demo") return REQUEST_TYPE_DEMO;
  return "";
}

function requestTypeFromHref(href) {
  var hashIndex = href.indexOf("#");
  if (hashIndex === -1) return "";
  var hash = href.slice(hashIndex);
  var queryIndex = hash.indexOf("?");
  if (queryIndex === -1) {
    if (hash === "#contact" || hash === FORM_HASH) return REQUEST_TYPE_DEMO;
    return "";
  }
  return requestTypeFromQuery(hash.slice(queryIndex + 1));
}

function setRequestType(value) {
  var radios = document.querySelectorAll('input[name="requestType"]');
  var next = value || REQUEST_TYPE_DEMO;
  radios.forEach(function (radio) {
    radio.checked = radio.value === next;
  });
}

function presetRequestType(value) {
  setRequestType(value || REQUEST_TYPE_DEMO);
}

function scrollToForm() {
  var form = document.getElementById("demo-request-form");
  if (!form) return;
  form.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
}

function closeNav() {
  var nav = document.getElementById("site-nav");
  var toggle = document.querySelector(".nav-toggle");
  if (nav) nav.classList.remove("open");
  if (toggle) toggle.setAttribute("aria-expanded", "false");
}

function isContactHash(hash) {
  return hash === "#contact" || hash.indexOf("#contact?") === 0;
}

function isFormLink(href) {
  return href === FORM_HASH
    || href === "#contact"
    || href === "#contact?type=demo"
    || href === "#contact?type=tour"
    || href.indexOf("#contact?") === 0;
}

function bindDemoLinks() {
  document.querySelectorAll("a[href]").forEach(function (link) {
    var href = link.getAttribute("href") || "";
    if (!isFormLink(href)) return;
    link.addEventListener("click", function (event) {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      closeNav();
      presetRequestType(requestTypeFromHref(href) || REQUEST_TYPE_DEMO);
      if (href === FORM_HASH) return;
      event.preventDefault();
      if (window.history && window.history.pushState) {
        window.history.pushState({ demoRequest: true }, "", FORM_HASH);
      }
      scrollToForm();
    });
  });
}

function applyLocationPreset() {
  var hash = window.location.hash || "";
  var searchType = requestTypeFromQuery(window.location.search);
  var hashQuery = hash.indexOf("?") === -1 ? "" : hash.slice(hash.indexOf("?") + 1);
  var hashType = requestTypeFromQuery(hashQuery);
  if (hash === FORM_HASH) {
    if (hashType || searchType) presetRequestType(hashType || searchType);
    return;
  }
  if (!isContactHash(hash) && !(hash === "" && (searchType === REQUEST_TYPE_DEMO || searchType === REQUEST_TYPE_TOUR || searchType === REQUEST_TYPE_BOTH))) {
    presetRequestType(REQUEST_TYPE_DEMO);
    return;
  }
  presetRequestType(hashType || searchType || REQUEST_TYPE_DEMO);
  if (window.history && window.history.replaceState) {
    window.history.replaceState({ demoRequest: true }, "", (window.location.search || "") + FORM_HASH);
  }
  scrollToForm();
}

function init() {
  bindDemoLinks();
  applyLocationPreset();
  window.addEventListener("hashchange", applyLocationPreset);

  var form = document.getElementById("demo-request-form");
  if (!form) return;
  var status = document.getElementById("demo-form-status");
  var submit = document.getElementById("demo-submit");
  var loaded = document.getElementById("form-loaded-at");
  if (loaded && !loaded.value) loaded.value = String(Date.now());
  if (submit) submit.disabled = false;

  form.addEventListener("input", function (event) {
    var target = event.target;
    if (!target) return;
    if (target.name === "requestType") clearField("request-type");
    if (!target.id) return;
    clearField(target.id);
    if (status && status.classList.contains("is-error")) {
      status.hidden = true;
      status.textContent = "";
      status.className = "form-status";
    }
  });

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    submitForm(form, status, submit);
  });
}

async function submitForm(form, status, submit) {
  if (submitting) return;
  clearAll();
  var body = readBody(form);
  var result;
  try {
    result = validateDemoRequest(body, Date.now());
  } catch (err) {
    showStatus(status, RETRY, true);
    return;
  }
  if (!result.ok) {
    presentInvalid(status, result);
    return;
  }

  var config = window.SPHERE_DEMO_CONFIG || {};
  var endpoint = typeof config.endpoint === "string" ? config.endpoint.trim() : "";
  if (!endpoint || endpoint.indexOf("<account>") !== -1) {
    showStatus(status, "This form is not available yet. Please try again later.", true);
    if (status) status.focus();
    return;
  }

  submitting = true;
  form.setAttribute("aria-busy", "true");
  if (submit) {
    submit.disabled = true;
    submit.textContent = "Sending…";
  }

  try {
    var response = await fetch(endpoint, {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    var payload = null;
    try {
      payload = await response.json();
    } catch (err) {
      payload = null;
    }
    if (response.ok && payload && payload.ok) {
      showSuccess(form, status);
      return;
    }
    if (payload && payload.fields && Object.keys(payload.fields).length) {
      presentInvalid(status, { error: payload.error, fields: payload.fields });
      return;
    }
    showStatus(status, (payload && payload.error) || RETRY, true);
    if (status) status.focus();
  } catch (err) {
    showStatus(status, RETRY, true);
    if (status) status.focus();
  } finally {
    submitting = false;
    form.removeAttribute("aria-busy");
    if (submit && !form.hidden) {
      submit.disabled = false;
      submit.textContent = "Request a demo";
    }
  }
}

function readBody(form) {
  return {
    requestType: valueOf(form, "requestType"),
    fullName: valueOf(form, "fullName"),
    jobTitle: valueOf(form, "jobTitle"),
    organization: valueOf(form, "organization"),
    workEmail: valueOf(form, "workEmail"),
    phone: valueOf(form, "phone"),
    faxNumber: valueOf(form, "fax_number"),
    formLoadedAt: Number(valueOf(form, "formLoadedAt")),
  };
}

function valueOf(form, name) {
  var el = form.elements[name];
  if (!el) return "";
  if (typeof el.value === "string") return el.value;
  return "";
}

function clearField(id) {
  var input = document.getElementById(id);
  var error = document.getElementById(id + "-error");
  if (input) input.setAttribute("aria-invalid", "false");
  if (error) error.textContent = "";
}

function clearAll() {
  Object.keys(FIELD_IDS).forEach(function (key) {
    clearField(FIELD_IDS[key]);
  });
}

function presentInvalid(status, result) {
  var fields = result.fields || {};
  var first = null;
  Object.keys(FIELD_IDS).forEach(function (key) {
    var id = FIELD_IDS[key];
    var message = fields[key] || "";
    var input = document.getElementById(id);
    var error = document.getElementById(id + "-error");
    if (!message || !input || !error) return;
    input.setAttribute("aria-invalid", "true");
    error.textContent = message;
    if (!first && input.type !== "hidden") first = input;
  });
  var summary = result.error || "Please check the highlighted fields and try again.";
  if (!first && fields.requestType) summary = fields.requestType;
  showStatus(status, summary, true);
  if (first) {
    if (typeof first.focus === "function") first.focus();
    var radio = first.querySelector && first.querySelector('input[name="requestType"]');
    if (radio && typeof radio.focus === "function") radio.focus();
  } else if (status) status.focus();
}

function showStatus(status, message, isError) {
  if (!status) return;
  status.hidden = false;
  status.className = "form-status " + (isError ? "is-error" : "is-success");
  status.textContent = message;
}

function showSuccess(form, status) {
  form.hidden = true;
  showStatus(status, "Thank you. The SPHERE team will review the request and follow up.", false);
  if (status) status.focus();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
