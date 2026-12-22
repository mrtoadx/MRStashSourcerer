# Opening the creator and tags in new tabs

[← README](../README.md)

Under each scene in the Civitai Info preview:

- **By *username*: their scenes** opens the studio named after the Civitai user (`/studios/<id>/scenes`), or the performer when creators are recorded as performers, so you see everything of theirs you already have. **videos on Civitai** opens `civitai.com/user/<name>/videos`. A creator with no studio or performer in Stash yet says *not in Stash yet*: apply, then preview again.
- **Open tag:** each of the sidecar's tags (post tags first) opens that tag's scene list (`/tags/<id>/scenes`), where Stash's own filter bar narrows it further. A tag Stash doesn't have yet is shown greyed, without a link.

They are ordinary links, so middle-click, Ctrl/Cmd-click, long-press and *Open in new tab* all work, and each tab is a normal Stash page whose filters live in its own address. Why links and not tabs inside the modal: Stash already has these list pages with paging, sorting and filters in the URL, and browser tabs come with back/forward, bookmarks and side-by-side windows; tabs inside a modal would have none of that and would have to fetch and draw scene lists themselves.

Performance, and the limits chosen:

- **Nothing loads until you open it.** The links are worked out during Preview from what it mostly loads anyway: Stash's tag list (once per preview), the studio/performer looked up once per creator name (cached for the run, shared with the lookups the preview already makes). Opening a link costs one normal Stash page load; nothing asks Civitai.
- **One tab per creator, tag and scene.** A plain click opens a tab named after it (`mrstash-tag-21`, `mrstash-studio-5`, `mrstash-scene-7`), so clicking the same tag again, from any row, goes back to the tab already showing it instead of opening another. The browser reloads that tab at the link's address, so filters you added there are reset. Middle-click and Ctrl-click always open a fresh tab (that's the browser's call). Civitai links open in a plain new tab with `noreferrer`, so civitai.com can't reach back into Stash; they aren't de-duplicated.
- **Caps.** The report keeps at most 40 tags per scene (`LINK_TAGS` in `MRStashSourcerer.py`), and a row shows 12 before **+N more**. Rows are still drawn 200 at a time. The links are only worked out for Preview, not by the scan hook or Apply.
- **No polling in background tabs.** The opened tabs don't run Sourcerer's modal, so they don't poll at all. And when the tab with the modal is in the background, its status poll and the Collections tab's refresh pause (they skip while `document.hidden`) and catch up when you come back.

## Tag filters on those pages: green, red and "(any of)"

The pages these links open use Stash's own filter sidebar. How it combines tags (checked in Stash v0.32, task #597):

- **Green tags must all be on a scene** ("includes all", AND). Adding another green tag never shows more scenes.
- **A red tag isn't switched off. It excludes**: it hides every scene that has it. To drop a tag from the filter, click it again; it disappears from the list.
- **(any of)** (offered at the top of the tag list once a tag is green) switches the green tags to OR. Then each extra tag *does* show more scenes.

So "A green, B red" means *A and not B*. If every one of a creator's A videos also has B, that shows nothing, while "A and B both green" shows them. It looks as if a narrower filter found more, but it's a different filter. To make this visible, Sourcerer's stylesheet (loaded on every Stash page) puts a red **not** before each red item and *Hides anything with:* above the red list, in the sidebar and in Edit Filter. How the filter works is unchanged: red items still let you try combinations.

![A green, B red: "not B", 0 scenes](screenshots/filter-excluded-not.png)

On a tag's own page (`/tags/<id>/scenes`, what **Open tag** opens), Stash quietly adds that page's tag as a green one that the sidebar doesn't show, and switches a picked *(any of)* back to *includes all*.
