(function () {
  "use strict";

  // ── Quality ranking (unchanged from the userscript) ─────────────────
  const QUALITY_ORDER = [
    "360p", "480p", "sd",
    "540p",
    "720p", "hd",
    "1080p", "fullhd", "full_hd", "fhd",
    "1440p", "2k",
    "2160p", "4k", "uhd",
    "4320p", "8k",
  ];

  function qualityRank(label) {
    if (!label) return -1;
    const l = label.toLowerCase();
    let best = -1;
    QUALITY_ORDER.forEach((tag, i) => {
      const re = new RegExp("(^|[^a-z0-9])" + tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([^a-z0-9]|$)", "i");
      if (re.test(l) && i > best) best = i;
    });
    return best;
  }

  // ── Extractor library (unchanged) ───────────────────────────────────
  const EXTRACTORS = {
    querySelector_attr(el, cfg) {
      const t = el.querySelector(cfg.selector);
      return t ? t.getAttribute(cfg.attribute || "href") : null;
    },
    querySelectorAll_attr(el, cfg) {
      const nodes = [...el.querySelectorAll(cfg.selector)];
      if (!nodes.length) return null;
      const items = nodes.map((n) => ({
        url: n.getAttribute(cfg.attribute || "href"),
        label: labelForNode(n, cfg.labelFrom),
      })).filter((it) => it.url);
      if (!items.length) return null;
      if (cfg.preferQuality) {
        let bestRank = -1;
        items.forEach((it) => { const r = qualityRank(it.label); if (r > bestRank) bestRank = r; });
        if (bestRank > -1) {
          return items.filter((it) => qualityRank(it.label) === bestRank).map((it) => it.url);
        }
      }
      return items.map((it) => it.url);
    },
    querySelector_text(el, cfg) {
      const t = el.querySelector(cfg.selector);
      return t ? t.textContent.trim() : null;
    },
    self_attr(el, cfg) {
      return el.getAttribute(cfg.attribute);
    },
    dataset(el, cfg) {
      return el.dataset[cfg.key] || null;
    },
    regex_replace(el, cfg) {
      const src = (el.querySelector(cfg.fromSelector) || el).getAttribute(cfg.fromAttribute || "src");
      if (!src) return null;
      try {
        return src.replace(new RegExp(cfg.pattern, cfg.flags || ""), cfg.replacement);
      } catch (e) {
        console.warn("[Scenes] regex_replace error", e);
        return null;
      }
    },
  };

  function labelForNode(node, labelFrom) {
    if (!labelFrom || labelFrom === "parent_text") {
      return node.parentElement ? node.parentElement.textContent : node.textContent;
    }
    if (labelFrom === "self_text") return node.textContent;
    const m = /^self_attr:(.+)$/.exec(labelFrom);
    if (m) return node.getAttribute(m[1].trim()) || "";
    return node.textContent;
  }

  function runExtractor(el, cfg) {
    if (!cfg || !cfg.type) return null;
    const fn = EXTRACTORS[cfg.type];
    if (!fn) { console.warn("[Scenes] Unknown extractor type:", cfg.type); return null; }
    try {
      const out = fn(el, cfg);
      if (out == null) return null;
      const arr = (Array.isArray(out) ? out : [out]).filter(Boolean);
      const seen = new Set();
      const deduped = arr.filter((u) => (seen.has(u) ? false : (seen.add(u), true)));
      return deduped.length ? deduped : null;
    } catch (e) {
      console.warn("[Scenes] Extractor error:", e);
      return null;
    }
  }

  // ── Template engine (unchanged) ─────────────────────────────────────
  function applyTemplate(tmpl, extra = {}, thumb = null) {
    if (!tmpl) return "";
    return tmpl.replace(/\{([^}]+)\}/g, (m, key) => {
      const pathIdx = key.match(/^path\[(\d+)\]$/);
      if (pathIdx) {
        const parts = location.pathname.split("/").filter(Boolean);
        return parts[Number(pathIdx[1]) - 1] || "";
      }
      const thumbText = key.match(/^thumbText:(.+)$/);
      if (thumbText && thumb) {
        const el = thumb.querySelector(thumbText[1].trim());
        return el ? el.textContent.trim() : "";
      }
      const thumbAttr = key.match(/^thumbAttr:(.+)@(.+)$/);
      if (thumbAttr && thumb) {
        const el = thumb.querySelector(thumbAttr[1].trim());
        return el ? (el.getAttribute(thumbAttr[2].trim()) || "") : "";
      }
      switch (key) {
        case "pageTitle": return document.title;
        case "host": return location.host;
        case "pathname": return location.pathname;
        case "url": return extra.url || "";
        default: return m;
      }
    }).trim();
  }

  function ruleMatches(rule) {
    if (rule.enabled === false) return false;
    if (!rule.match) return false;
    try { return new RegExp(rule.match).test(location.href); }
    catch (e) { console.warn("[Scenes] Bad regex in rule", rule.name, e); return false; }
  }

  // ── Sent-URL memory (per tab session) ───────────────────────────────
  const sentUrls = (() => {
    try { return new Set(JSON.parse(sessionStorage.getItem("scenes.sent") || "[]")); }
    catch { return new Set(); }
  })();
  const rememberSent = (u) => {
    sentUrls.add(u);
    try { sessionStorage.setItem("scenes.sent", JSON.stringify([...sentUrls])); } catch {}
  };
  const keyForUrls = (urls) => (Array.isArray(urls) ? urls : [urls]).slice().sort().join("|");

  // ── Icons ───────────────────────────────────────────────────────────
  const ICONS = {
    plus:    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    spinner: '<svg class="scenes-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M12 3a9 9 0 1 1-9 9"/></svg>',
    check:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l5 5L20 6"/></svg>',
    x:       '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  };

  function setState(btn, state, title, count) {
    btn.dataset.state = state;
    btn.classList.remove("scenes-state-idle", "scenes-state-sending", "scenes-state-sent", "scenes-state-error");
    btn.classList.add("scenes-state-" + state);
    const icon = ICONS[state === "sending" ? "spinner" : state === "sent" ? "check" : state === "error" ? "x" : "plus"];
    const badge = (count && count > 1 && state !== "error") ? '<span class="scenes-count">' + count + "</span>" : "";
    btn.innerHTML = icon + badge;
    if (title) btn.title = title;
  }

  function notify(text, isError) {
    browser.runtime.sendMessage({
      type: "notify",
      title: isError ? "JD failed" : "JDownloader",
      message: text
    }).catch(() => console.log("[Scenes]", text));
  }

  // ── Button attach + send-through-background ─────────────────────────
  function attachButton(thumb, rule) {
    if (thumb.dataset.scenesAttached) return;
    const urls = runExtractor(thumb, rule.urlExtractor);
    if (!urls || !urls.length) return;

    thumb.dataset.scenesAttached = "1";
    thumb.dataset.scenesHost = "1";

    const cs = getComputedStyle(thumb);
    if (cs.position === "static") thumb.style.position = "relative";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "scenes-btn scenes-pos-" + (rule.position || "tr") + (rule.hoverOnly ? " scenes-hover-only" : "");
    const alreadySent = sentUrls.has(keyForUrls(urls));
    const titleList = urls.length > 1
      ? "Send " + urls.length + " links to JDownloader:\n" + urls.join("\n")
      : "Send to JDownloader: " + urls[0];
    setState(btn, alreadySent ? "sent" : "idle", titleList, urls.length);

    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.dataset.state === "sending") return;
      setState(btn, "sending", "Sending…", urls.length);
      const pkg = rule.packageNameTemplate
        ? applyTemplate(rule.packageNameTemplate, { url: urls.join(", ") }, thumb)
        : undefined;
      browser.runtime.sendMessage({
        type: "jd-send",
        payload: { urls, source: location.href, packageName: pkg }
      }).then((res) => {
        if (res && res.ok) {
          rememberSent(keyForUrls(urls));
          setState(btn, "sent", "Sent " + urls.length + " link(s)", urls.length);
        } else {
          const err = (res && res.error) || "error";
          setState(btn, "error", "Failed: " + err, urls.length);
          setTimeout(() => { if (btn.dataset.state === "error") setState(btn, "idle", titleList, urls.length); }, 4000);
        }
      }).catch((e) => {
        setState(btn, "error", "Failed: " + (e.message || "msg error"), urls.length);
        setTimeout(() => { if (btn.dataset.state === "error") setState(btn, "idle", titleList, urls.length); }, 4000);
      });
    });

    thumb.appendChild(btn);
  }

  // ── Scan / observe ──────────────────────────────────────────────────
  let rules = [];

  function scanAll() {
    rules.filter(ruleMatches).forEach((rule) => {
      if (!rule.thumbnailSelector) return;
      document.querySelectorAll(rule.thumbnailSelector).forEach((t) => attachButton(t, rule));
    });
  }

  function resetAndRescan() {
    document.querySelectorAll("[data-scenes-attached]").forEach((el) => {
      delete el.dataset.scenesAttached;
      delete el.dataset.scenesHost;
      el.querySelectorAll(".scenes-btn").forEach((b) => b.remove());
    });
    scanAll();
  }

  let observerStarted = false;
  function startObserver() {
    if (observerStarted || !document.body) return;
    observerStarted = true;
    const obs = new MutationObserver((muts) => {
      for (const m of muts) if (m.addedNodes.length) { scanAll(); return; }
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }

  // Live-update when rules change on the options page.
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.jd) {
      rules = (changes.jd.newValue && changes.jd.newValue.rules) || [];
      resetAndRescan();
    }
  });

  // ── Init: pull config from background, then scan ────────────────────
  browser.runtime.sendMessage({ type: "get-config" }).then((cfg) => {
    rules = (cfg && cfg.jd && cfg.jd.rules) || [];
    scanAll();
    startObserver();
  }).catch((e) => console.warn("[Scenes] config load failed", e));
})();
