// Background event page: owns the selection context menu and all JD network I/O.
importScripts("defaults.js");

const MENU_ID = "scenes-search-selection";

// ── Build the search URL from template + selection ────────────────────
function buildSearchUrl(template, selection) {
  const enc = encodeURIComponent(selection);
  if (template.includes("{q}")) return template.replace(/\{q\}/g, enc);
  // No placeholder: append.
  return template + enc;
}

// ── (Re)create the context menu using the current title ───────────────
async function refreshMenu() {
  const cfg = await loadConfig();
  await browser.menus.removeAll();
  browser.menus.create({
    id: MENU_ID,
    title: cfg.search.menuTitle || 'Search scenes for "%s"',
    contexts: ["selection"]
  });
}

browser.runtime.onInstalled.addListener(refreshMenu);
browser.runtime.onStartup.addListener(refreshMenu);

// Rebuild the menu label if the user edits it in options.
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.search) refreshMenu();
});

// ── Menu click → open the library search ──────────────────────────────
browser.menus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID) return;
  const sel = (info.selectionText || "").trim();
  if (!sel) return;
  const cfg = await loadConfig();
  const url = buildSearchUrl(cfg.search.urlTemplate, sel);
  if (cfg.search.openInNewTab) {
    browser.tabs.create({ url, active: true });
  } else {
    browser.tabs.update(tab.id, { url });
  }
});

// ── JD send, performed here so it isn't subject to page CORS ───────────
async function jdSend({ urls, source, packageName }) {
  const cfg = await loadConfig();
  const host = (cfg.jd.host || "").replace(/\/+$/, "");
  if (!host) return { ok: false, error: "no JD host configured" };

  const list = (Array.isArray(urls) ? urls : [urls]).filter(Boolean);
  if (!list.length) return { ok: false, error: "no urls" };

  const body = new URLSearchParams();
  body.set("urls", list.join("\n"));
  body.set("source", source || "");
  body.set("referer", source || "");
  if (packageName) body.set("package", packageName);

  try {
    const resp = await fetch(host + "/flash/add", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString()
    });
    if (resp.status >= 200 && resp.status < 400) return { ok: true };
    return { ok: false, error: "HTTP " + resp.status };
  } catch (e) {
    return { ok: false, error: (e && e.message) || "unreachable" };
  }
}

async function jdTest() {
  const cfg = await loadConfig();
  const host = (cfg.jd.host || "").replace(/\/+$/, "");
  if (!host) return { ok: false, error: "no host" };
  try {
    const resp = await fetch(host + "/", { method: "GET" });
    return { ok: true, status: resp.status };
  } catch (e) {
    return { ok: false, error: (e && e.message) || "refused" };
  }
}

// ── Message router for the content script ─────────────────────────────
browser.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || !msg.type) return;
  if (msg.type === "jd-send") return jdSend(msg.payload || {});
  if (msg.type === "jd-test") return jdTest();
  if (msg.type === "get-config") return loadConfig();
  if (msg.type === "notify") {
    browser.notifications.create({
      type: "basic",
      title: msg.title || "Scenes Toolkit",
      message: msg.message || ""
    });
    return Promise.resolve({ ok: true });
  }
});
