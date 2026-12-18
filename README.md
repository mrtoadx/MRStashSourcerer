# MRStashSourcerer — Scenes Toolkit (Firefox extension)

MRStashSourcerer holds **Scenes Toolkit**, a Firefox WebExtension (Manifest V3) for finding and collecting scenes while you browse other sites. It has two features:

1. **Library search (right-click).** Highlight text on any page, right-click, and choose *Search scenes for "…"*. A search opens in your self-hosted library (by default `http://terropox:9999/scenes?q={q}`), so you can see whether you already have something before downloading it.
2. **Send-to-JDownloader buttons.** On sites that match one of your rules, the extension adds a small round **+** button to each thumbnail or card. Clicking it sends that card's download link(s) to JDownloader through its Click'n'Load endpoint (`POST <host>/flash/add`), with a package name built from the card. The button shows its state: green **+** idle, blue spinner sending, teal **✓** sent, red **✗** failed. A ✓ is remembered for the rest of the tab session.

It is **not a Stash plugin**. It runs in the browser, not inside Stash, so it isn't listed in [MRStashRepository](https://github.com/mrtoadx/MRStashRepository)'s plugin index (see [Relationship to MRStashRepository](#relationship-to-mrstashrepository)).

## Files

| File | Purpose |
|---|---|
| `manifest.json` | Extension manifest. Add-on id `scenes-toolkit@local`, Firefox 115+. |
| `background.js` | Background script. Owns the right-click menu and does all network I/O to JDownloader (so page CORS doesn't block it). Answers `get-config`, `jd-send`, `jd-test` and `notify` messages. |
| `content.js` | Runs on every page. Matches rules against the URL, finds thumbnails, extracts URLs, and adds and updates the buttons. A `MutationObserver` picks up cards added later (infinite scroll). |
| `options.js` | Settings page logic: search URL, menu label, JD host with a *Test connection* button, and a JSON editor for site rules. |
| `policies.json` | Firefox enterprise policy that force-installs the extension from `file:///opt/scenes/scenes-toolkit.xpi` and turns off app updates. |
| `scenes-toolkit.xpi` | The packaged extension: the zip you actually install. |
| `tests/content_refresh_test.js` | jsdom regression test for how buttons behave when settings change (task #227). |

**Only in the `.xpi`:** `defaults.js` (shared defaults and `loadConfig()`), `content.css` (button styles), `options.html`, `options.css` and `icons/` exist only inside `scenes-toolkit.xpi`, not as loose files in the repo. To edit them, extract them first: `unzip scenes-toolkit.xpi defaults.js content.css options.html options.css 'icons/*'`.

## Install

The extension isn't signed by Mozilla, so use Firefox ESR, Developer Edition or Nightly with `xpinstall.signatures.required` set to `false`. Then choose one of these:

- **Temporary (for testing):** open `about:debugging` → *This Firefox* → *Load Temporary Add-on…* and pick `scenes-toolkit.xpi`. It is removed when Firefox restarts.
- **Permanent, by policy:** copy `scenes-toolkit.xpi` to `/opt/scenes/` and copy `policies.json` to Firefox's policies location (for example `/etc/firefox/policies/policies.json`, or `distribution/policies.json` in the Firefox install directory). Restart Firefox.

To open the settings, go to `about:addons` → Scenes Toolkit → *Preferences*. The settings page opens in a tab.

## Configuration

Settings are stored in `browser.storage.local` under two keys, `search` and `jd`. The defaults are in `defaults.js`, and `options.js` has its own copy.

- **Search URL template:** `{q}` is replaced with the URL-encoded selection. If there's no `{q}`, the selection is added to the end.
- **Menu label:** `%s` shows the selected text.
- **Click'n'Load host:** for example `http://192.168.1.123:9666` (the default port for JDownloader's Click'n'Load). Use *Test connection* to check it.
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
- With `preferQuality: true`, each card sends only its highest-quality link(s). Quality is read from the link's label (480p/SD … 1080p/FHD … 2160p/4K … 8K). If no quality is detected, every link is sent.
- Template placeholders: `{pageTitle}`, `{host}`, `{pathname}`, `{path[N]}`, `{url}`, `{thumbText:SEL}` and `{thumbAttr:SEL@ATTR}`.
- `position` sets the button corner (`tr`, `tl`, `br` or `bl`). `hoverOnly` shows the button only while the card is hovered.
- If more than one rule matches a card, the first rule in the list that produces URLs owns it.

The full reference is also under *Rule format & extractor reference* on the settings page.

Rule edits apply live to open tabs. Existing buttons are updated in place: focus, hover, a send in progress and ✓ states are kept. Saving only the host, or using *Test connection*, doesn't touch the buttons.

## Development

- **Test:** `node tests/content_refresh_test.js`. It needs `jsdom`. If jsdom isn't installed globally, point `JSDOM_PATH` at a copy, for example `JSDOM_PATH=~/dev/cloudcli/node_modules/jsdom node tests/content_refresh_test.js`. Every line should print `PASS`.
- **Rebuild the xpi** after editing a loose file: `zip scenes-toolkit.xpi content.js` (list whichever files changed). This updates those entries in the existing archive and leaves the xpi-only files alone. Commit the source file and the xpi together.
- Bump `version` in `manifest.json` (and update it in the xpi) when you ship a change that Firefox should treat as an update.

## Recent changes

- **Task #227 (`c83b7b7`, 2026-12-17): buttons survive settings changes.** Before, any write to the `jd` setting removed every button on every open tab and added them back. That happened on rule edits, and also on *Test connection* and on saves that changed only the host. Focus, hover and a send in progress were lost, and a button could flash back to **+** mid-send. Now:
  - Writes that don't change the rules are ignored.
  - Rule edits are applied in place. A button keeps its DOM node and only its position, URLs or tooltip are updated. Only cards that no rule covers any more lose their button.
  - The page watcher ignores the extension's own icon changes, so they don't trigger rescans.
  - A jsdom regression test was added, and `content.js` inside the xpi was updated.
- **`4498e61` (2026-09-07): initial import** of the extension and the built xpi.

Task #286 (Civitai quick-collect) was first expected to be in this repo, but that userscript lives in `MRStashDocs/userscripts/civitai-quick-collect/`. Nothing here was changed for it.

## Relationship to MRStashRepository

MRStashRepository publishes **Stash plugins**. `build_site.sh` builds the index from each plugin's `.yml` manifest, and Stash installs those plugins on the server. Scenes Toolkit is a Firefox add-on with no `.yml`, so syncing it there wouldn't make it installable from Stash. It would only ship an extra zip that Stash can't use. It is therefore deliberately left out of `plugins.txt` and the `repoupdate` alias. If you want an install link, attach `scenes-toolkit.xpi` to a GitHub release of this repo instead.

## Known issues / to check

- `background.js` starts with `importScripts("defaults.js")`, and the manifest loads only `background.js` as a background script. Firefox MV3 background scripts run as an event page, not a worker, so `importScripts` may not exist there. If so, the right-click menu, settings loading and JD sends would all fail. If the extension seems dead, check the background console (`about:debugging` → *Inspect*). The likely fix is `"scripts": ["defaults.js", "background.js"]` in the manifest, with the `importScripts` line removed. This hasn't been tested in a real browser.
- Real hosts are hard-coded as defaults (`terropox:9999`, `192.168.1.123:9666`). Change them on the settings page for other setups.
