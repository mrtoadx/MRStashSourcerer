// Options page. Reads/writes storage.local directly; background reacts via storage.onChanged.

const DEFAULTS = {
  search: {
    urlTemplate: "http://terropox:9999/scenes?q={q}",
    openInNewTab: true,
    menuTitle: 'Search scenes for "%s"'
  },
  jd: {
    host: "http://192.168.1.123:9666",
    rules: [
      {
        name: "Def",
        enabled: true,
        match: "^https?://(www\\.)?xyz\\.(net|com)/",
        thumbnailSelector: ".post_el_small",
        urlExtractor: {
          type: "querySelectorAll_attr",
          selector: "a.extlink",
          attribute: "href",
          labelFrom: "parent_text",
          preferQuality: true
        },
        packageNameTemplate: "{thumbAttr:a.post_time@title}",
        position: "tr",
        hoverOnly: false
      }
    ]
  }
};

const HELP = `Rule object:
{
  "name": "Display name",
  "enabled": true,
  "match": "regex tested against location.href",
  "thumbnailSelector": "CSS selector for the card",
  "urlExtractor": { "type": "querySelectorAll_attr", "selector": "a.extlink",
                    "attribute": "href", "labelFrom": "parent_text", "preferQuality": true },
  "packageNameTemplate": "MySite - {thumbAttr:a.post_time@title}",
  "position": "tr | tl | br | bl",
  "hoverOnly": false
}

Extractor types:
  querySelector_attr     { selector, attribute }              first match, single URL
  querySelectorAll_attr  { selector, attribute,               all matches, multi URL
                           labelFrom, preferQuality }
  querySelector_text     { selector }
  self_attr              { attribute }
  dataset                { key }                              reads data-{key} on the thumb
  regex_replace          { fromSelector, fromAttribute, pattern, replacement, flags? }

Multi-URL + quality (querySelectorAll_attr):
  labelFrom:     "parent_text" (default) | "self_text" | "self_attr:NAME"
  preferQuality: true  -> keep only highest-quality link(s) per card
                 false -> send every matching link per card
  Tags low->high: 480p/SD, 720p/HD, 1080p/FullHD, 1440p/2K, 2160p/4K, 4320p/8K.
  If no quality detected, all links are sent.

Template placeholders: {pageTitle} {host} {pathname} {path[N]} {url}
  {thumbText:SEL}  {thumbAttr:SEL@ATTR}`;

const $ = (id) => document.getElementById(id);

async function load() {
  const stored = await browser.storage.local.get(["search", "jd"]);
  const search = Object.assign({}, DEFAULTS.search, stored.search || {});
  const jd = Object.assign({}, DEFAULTS.jd, stored.jd || {});

  $("searchUrl").value = search.urlTemplate || "";
  $("menuTitle").value = search.menuTitle || "";
  $("openInNewTab").checked = search.openInNewTab !== false;
  $("jdHost").value = jd.host || "";
  $("rules").value = JSON.stringify(jd.rules || [], null, 2);
  $("helpBlock").textContent = HELP;
  validateRules();
}

function validateRules() {
  const status = $("rulesStatus");
  try {
    const parsed = JSON.parse($("rules").value);
    if (!Array.isArray(parsed)) throw new Error("Top-level must be an array");
    status.textContent = parsed.length + " rule(s) — valid JSON";
    status.className = "status ok";
    return { ok: true, parsed };
  } catch (e) {
    status.textContent = "Error: " + e.message;
    status.className = "status error";
    return { ok: false, error: e.message };
  }
}

async function save() {
  const v = validateRules();
  const ss = $("saveStatus");
  if (!v.ok) { ss.textContent = "Fix rules JSON first"; ss.className = "save-status error"; return; }

  const searchUrl = $("searchUrl").value.trim();
  const jdHost = $("jdHost").value.trim().replace(/\/+$/, "");
  if (jdHost && !/^https?:\/\//.test(jdHost)) {
    ss.textContent = "JD host must start with http(s)://"; ss.className = "save-status error"; return;
  }

  await browser.storage.local.set({
    search: {
      urlTemplate: searchUrl,
      menuTitle: $("menuTitle").value.trim() || 'Search scenes for "%s"',
      openInNewTab: $("openInNewTab").checked
    },
    jd: {
      host: jdHost,
      rules: v.parsed
    }
  });
  ss.textContent = "Saved";
  ss.className = "save-status ok";
  setTimeout(() => { ss.textContent = ""; }, 2500);
}

$("rules").addEventListener("input", validateRules);

$("format").addEventListener("click", () => {
  const v = validateRules();
  if (v.ok) $("rules").value = JSON.stringify(v.parsed, null, 2);
});

$("reset").addEventListener("click", () => {
  if (!confirm("Reset all settings to defaults?")) return;
  $("searchUrl").value = DEFAULTS.search.urlTemplate;
  $("menuTitle").value = DEFAULTS.search.menuTitle;
  $("openInNewTab").checked = DEFAULTS.search.openInNewTab;
  $("jdHost").value = DEFAULTS.jd.host;
  $("rules").value = JSON.stringify(DEFAULTS.jd.rules, null, 2);
  validateRules();
});

$("save").addEventListener("click", save);

$("testJd").addEventListener("click", async () => {
  const el = $("testResult");
  el.textContent = "Testing…";
  el.className = "test-result";
  // Save host first so background tests the current value.
  const jdHost = $("jdHost").value.trim().replace(/\/+$/, "");
  const cur = await browser.storage.local.get("jd");
  await browser.storage.local.set({ jd: Object.assign({}, DEFAULTS.jd, cur.jd || {}, { host: jdHost }) });
  const res = await browser.runtime.sendMessage({ type: "jd-test" });
  if (res && res.ok) { el.textContent = "HTTP " + res.status + " — reachable"; el.className = "test-result ok"; }
  else { el.textContent = "Unreachable: " + ((res && res.error) || "?"); el.className = "test-result error"; }
});

load();
