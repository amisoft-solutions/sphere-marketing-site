import assert from "node:assert/strict";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  REQUEST_TYPE_BOTH,
  REQUEST_TYPE_DEMO,
  REQUEST_TYPE_TOUR,
} from "../../shared/demo-request-validate.js";

function radio(value, checked = false) {
  return {
    name: "requestType",
    type: "radio",
    value,
    checked,
  };
}

function installDom({ hash = "", search = "" } = {}) {
  const radios = [
    radio(REQUEST_TYPE_DEMO, true),
    radio(REQUEST_TYPE_TOUR),
    radio(REQUEST_TYPE_BOTH),
  ];
  const listeners = { hashchange: [] };
  const location = {
    hash,
    search,
  };
  globalThis.window = globalThis;
  globalThis.document = {
    readyState: "complete",
    querySelectorAll(selector) {
      if (selector === 'input[name="requestType"]') return radios;
      if (selector === "a[href]") return [];
      return [];
    },
    querySelector() {
      return null;
    },
    getElementById() {
      return null;
    },
    addEventListener() {},
  };
  globalThis.location = location;
  globalThis.history = {
    replaceState(_state, _title, url) {
      const next = String(url || "");
      const hashIndex = next.indexOf("#");
      location.hash = hashIndex === -1 ? "" : next.slice(hashIndex);
    },
  };
  globalThis.addEventListener = (type, handler) => {
    if (!listeners[type]) listeners[type] = [];
    listeners[type].push(handler);
  };
  return {
    radios,
    location,
    selected() {
      const current = radios.find((item) => item.checked);
      return current ? current.value : "";
    },
    choose(value) {
      radios.forEach((item) => {
        item.checked = item.value === value;
      });
    },
    go(nextHash) {
      location.hash = nextHash;
      for (const handler of listeners.hashchange || []) handler();
    },
  };
}

async function loadForm(options) {
  const dom = installDom(options);
  const href = pathToFileURL(new URL("../../demo-form.js", import.meta.url).pathname).href;
  await import(`${href}?case=${encodeURIComponent(JSON.stringify(options || {}))}&t=${Date.now()}-${Math.random()}`);
  return dom;
}

test("a tour hash keeps Product tour after navigating to another section", async () => {
  const form = await loadForm({ hash: "#contact?type=tour" });
  assert.equal(form.selected(), REQUEST_TYPE_TOUR);
  form.go("#capabilities");
  assert.equal(form.selected(), REQUEST_TYPE_TOUR);
  form.go("#who");
  assert.equal(form.selected(), REQUEST_TYPE_TOUR);
  form.go("#delivery");
  assert.equal(form.selected(), REQUEST_TYPE_TOUR);
});

test("a manual Product tour or Both choice stays selected after a non-contact hash", async () => {
  const form = await loadForm({ hash: "#demo-request-form" });
  assert.equal(form.selected(), REQUEST_TYPE_DEMO);

  form.choose(REQUEST_TYPE_TOUR);
  form.go("#capabilities");
  assert.equal(form.selected(), REQUEST_TYPE_TOUR);

  form.choose(REQUEST_TYPE_BOTH);
  form.go("#who");
  assert.equal(form.selected(), REQUEST_TYPE_BOTH);
});
