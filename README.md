# MRStash Sourcerer

A Tampermonkey userscript (`mrstash-sourcerer.user.js`) for finding and collecting scenes while you browse other sites. It has two features:

1. **Search your Stash library from any page.** Select some text, such as a scene title or performer name, and a blue **🔍 Search scenes for "…"** bubble appears next to it. Press it and your Stash search opens (by default `http://terropox:9999/scenes?q={q}`), so you can see whether you already have something before downloading it. The same search is in the Tampermonkey menu as *Search scenes for selection*.
2. **Send-to-JDownloader buttons.** On sites that match one of your rules, the script adds a small round **+** button to each thumbnail or card. Pressing it sends that card's download link(s) to JDownloader's Click'n'Load endpoint (`POST <host>/flash/add`), with a package name built from the card. The button shows its state: green **+** idle, blue spinner sending, teal **✓** sent, red **✗** failed (with an error message in the corner of the page). A ✓ is remembered for the rest of the tab session. Pressing the button never opens the card or link underneath it.

This isn't a Stash plugin: it runs in the browser, not inside Stash. It doesn't belong in MRStashRepository's plugin index.

Until 2026-12-18 this repo held the same features as a Firefox extension ("Scenes Toolkit", with a right-click menu instead of the bubble). That version is in the git history, up to commit `924008e`.

## Install (Firefox + Tampermonkey)

1. Install the Tampermonkey add-on.
2. Tampermonkey icon → **Create a new script…**, delete the template, paste the whole `mrstash-sourcerer.user.js` file, and press **Ctrl+S**. You can also use Dashboard → Utilities → *Import from file*.
3. Reload any page. The first time a JD send goes to a new host, Tampermonkey asks you to allow the cross-origin request. Choose **Always allow** (or *Always allow all domains*).

To update, paste the new version over the old one and bump `@version`.

### In the MRStash headset browser

**Not yet.** The MRStash browser currently runs only `@grant none` scripts. This script needs `GM_xmlhttpRequest` to reach JDownloader, because JD is a plain-`http` LAN address and an `https` page isn't allowed to call it directly (mixed content and CORS). It also uses `GM_getValue` and `GM_setValue` so the rules are shared by every site. MRStash will list it as *skipped: needs GM_xmlhttpRequest…* until its planned GM shim ("Phase 2" in `MRStashDocs/browser-userscripts.md`) is built.

The script already checks which GM functions exist and falls back when they're missing: `localStorage` for settings (per site) and a `no-cors` `fetch` for sends (works only on `http` pages, and the result can't be read). Once MRStash provides those GM functions it should work there unchanged. The headset has no Tampermonkey menu, so open the settings there with **Alt+Shift+O** or rely on the defaults built into the script.

## Settings

Open them from Tampermonkey menu → **Sourcerer settings**, or press **Alt+Shift+O** on any page. The settings panel opens over the page; **Esc** or **Close** dismisses it. Settings are saved with `GM_setValue`, so they apply on every site, and rule changes reach open tabs straight away. Existing buttons are updated in place: focus, hover, a send in progress and ✓ states are kept. Saving only the host or search settings doesn't touch the buttons.

- **Search URL template:** `{q}` is replaced with the URL-encoded selection. Without `{q}`, the selection is added to the end.
- **Bubble label:** `%s` shows the selected text, shortened. You can also turn the bubble off, or choose whether results open in a new tab.
- **Click'n'Load host:** for example `http://192.168.1.123:9666`. *Test connection* checks it.
- **Site rules:** a JSON array. Each rule looks like this:

```json
{
  "name": "Example",
  "enabled": true,
  "match": "^https?://(www\\.)?example\\.com/",
  "thumbnailSelector": ".post_el_small",
  "urlExtractor": {
    "type": "querySelectorAll_attr",
    "selector": "a.extlink",
    "attribute": "href",
    "labelFrom": "parent_text",
    "preferQuality": true
  },
  "packageNameTemplate": "{thumbAttr:a.post_time@title}",
  "position": "tr",
  "hoverOnly": false
}
```

- `match` is a regex tested against the page URL. `thumbnailSelector` is a CSS selector for each card.
- Extractor types:
  - `querySelector_attr`: the first matching element's attribute.
  - `querySelectorAll_attr`: every matching element's attribute, so one card can send several links.
  - `querySelector_text`: an element's text.
  - `self_attr`: an attribute on the card itself.
  - `dataset`: a `data-{key}` value on the card.
  - `regex_replace`: rewrites an attribute with a regex, for example to turn a thumbnail URL into a video URL.
- Relative links are turned into absolute URLs before they're sent.
- With `preferQuality: true`, each card sends only its highest-quality link(s). Quality is read from the link's label (480p/SD … 1080p/FHD … 2160p/4K … 8K). If no quality is detected, every link is sent.
- Template placeholders: `{pageTitle}`, `{host}`, `{pathname}`, `{path[N]}`, `{url}`, `{thumbText:SEL}` and `{thumbAttr:SEL@ATTR}`.
- `position` sets the button corner (`tr`, `tl`, `br` or `bl`). `hoverOnly` shows the button only while the card is hovered.
- If more than one rule matches a card, the first rule in the list that produces URLs owns it.

The full reference is also under *Rule format & extractor reference* in the settings panel. The defaults (including one example rule) are in `DEFAULTS` at the top of the script.

## Tests

```
JSDOM_PATH=~/dev/cloudcli/node_modules/jsdom node tests/userscript_test.js
```

Leave out `JSDOM_PATH` if jsdom is installed where Node can find it. The tests run the script in jsdom with Tampermonkey's `GM_*` functions stubbed. Every line should print `PASS`. They cover:

- buttons kept in place across settings changes (the task #227 behavior);
- the JD request;
- error handling;
- presses on the button not reaching the card or link underneath;
- the selection bubble;
- the settings panel.

## History

- **2026-12-18 (task #290):** the extension was rewritten as this userscript. The right-click menu became the selection bubble plus a Tampermonkey menu entry. The options page became an in-page settings panel. Browser notifications became an in-page message. Clicks on the + button are now stopped before the page's own handlers see them (the lesson from the Civitai quick-collect fix in task #286). Relative links are now sent as absolute URLs.
- **Task #227 (`c83b7b7`, 2026-12-17):** buttons survive settings changes. Rule edits are applied in place instead of removing and re-adding every button, writes that don't change the rules are ignored, and the page watcher ignores the script's own icon changes.
- **`4498e61` (2026-09-07):** initial import of the Firefox extension.
