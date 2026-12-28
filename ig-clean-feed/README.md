# Clean Feed — Instagram & LinkedIn

A Chrome extension (MV3, unpacked) for two sites, with one popup and one
authenticator.

| | Instagram | LinkedIn |
|---|---|---|
| Page script and CSS | `content.js`, `hide.css` | `linkedin.js`, `linkedin.css` |
| Class / attribute prefix | `cf-` | `li-` |
| Storage keys | `enabled`, `blockEnabled`, `unlockUntil`, `grayscale` (sync) | `liEnabled`, `liBlockFeed`, `liUnlockUntil` |

Shared: `totp.js`, `background.js`, the popup, the setup page and the
`totpSecret` key. The Instagram keys have no prefix because they predate
LinkedIn; renaming them would lose an existing install's secret and settings.

**Updating:** Chrome ties the saved secret to this folder's path, so replace
files in place, then press reload on the extension's card. Until that reload
Chrome keeps running the old background script.

**Instagram behavior:**

- The home feed ends where Instagram puts its "You're all caught up" divider.
  The divider, the "Suggested Posts" heading and everything below are hidden,
  and no further pages are fetched. Above it, only ads are hidden:
  suggested posts that Instagram puts there are shown.
- When Instagram sends no divider, the feed doesn't end.
- Reels is removed from the nav. Search stays. The explore landing page
  (`/explore/`) shows only the search bar, with no recommendation grid.
  Search results keep photos and carousels but have reels removed tile by tile.
- `/reels/` (browse feed) redirects home. `/reels/<id>/` (a reel someone sent
  you) plays, locked to that one reel.
- The "More posts from <user>" carousel on post permalinks is hidden.
- Notification badges and story rings are desaturated.
- Stories and Messages are untouched by design.

Toggles for enable and grayscale live in the popup. Both apply to open tabs
immediately. Once an authenticator is set up, switching the filter **off**
needs a code (see "The Enabled switch" below); switching it on, and grayscale,
are free.

**Hard block (optional, off by default).** When on, every navigation to
instagram.com is redirected to a block page before the page is requested.
Getting back in needs a code from an authenticator app: either a 10-minute
window or turning the block off entirely. Turning the block *on* needs no
code — the friction belongs on the way out.

---

## Instagram: load-bearing selectors

Selectors 1–5 were read off the live DOM in August 2026, 6–7 in December
2026, with the December additions marked. These are the things that will break when Instagram changes, listed with why they were
chosen — the *why* matters more than the selector, because it tells you what
to look for when hunting a replacement.

### 1. Ads → a leaf `<span>` reading exactly `Ad`

"Sponsored" was the label before late 2026 and still counts. Whole-span
matches only, so a caption that mentions either word is not an ad.

**Breakage symptom:** ads show above the divider.

**Why nothing else above the divider is hidden:** posts from accounts you
don't follow used to be hidden too (by their Follow button), with every post
hidden until classified. Hiding most of a virtualized feed was visible while
scrolling and made scrolling back up stick, so it was dropped.

### 2. "You're all caught up" divider → end of followed content

```js
const CAUGHT_UP = /^you[\u2019']?re all caught up/i;
const SUGGESTED_HEADING = /^suggested posts?$/i;
```

Instagram computes this boundary itself. Everything above it is from your
graph; everything below is explicitly labelled Suggested Posts. The cut climbs
from the marker to whichever node is a direct child of the feed container, then
hides that node and every sibling after it.

**Why not a threshold:** the first version ended the feed after N consecutive
hidden posts. Measurement killed it — a live feed served **35 unfollowed posts
in a row** between two followed ones. Any counter either ends the feed early
(silently swallowing posts you wanted) or is set so high it never fires.

Both apostrophe forms are matched because Instagram chooses the character. The
"Suggested Posts" heading is an independent fallback for the same boundary.

**Breakage symptom:** feed scrolls forever with a loading spinner and no
content.

**Observed December 2026: the divider is not always sent.** On those loads
there is no cut and the feed keeps loading suggested posts. This is
Instagram's choice per load, not a selector break.

### 3. Feed container's bottom padding → the fetch trigger

```css
html.cf-ended [data-cf-feedbox] { padding-bottom: 0 !important; }
```

The feed container carries an inline `padding-bottom` (800px at first; it
was observed growing to 180800px as Instagram's virtualizer accounts for
off-screen posts). It is both the
blank space at the bottom *and* the sentinel Instagram uses to trigger the next
page fetch. Zeroing it stops the fetching — which is what removes the loading
spinner. No fetch means no new posts, means nothing to flash.

Discovered while diagnosing "hidden reels leave a long blank scrollable page":
hiding the articles left this padding behind.

Instagram rewrites that inline style on its own renders. Writing it back
from JS (first once, then from a MutationObserver) was a fight, which
showed as the footer bouncing. Now the feed is only marked
(`data-cf-feedbox`) and a stylesheet `!important` rule zeroes the
padding. That beats any inline value Instagram writes, since those are
never `!important`, so there is nothing to re-apply.

**Breakage symptom:** blank scrollable space after the last post, or the feed
keeps loading past the divider.

### 4. Loading spinner (`svg[aria-label="Loading..."]`)

Lives **outside** the feed container — chain is `svg > divs > MAIN > SECTION`.
Hiding siblings after the divider never reached it, which is why it survived
the first cut implementation.

React re-creates the node, so setting `display:none` on it from JS gets
orphaned on the next render. It must be a standing CSS rule. The `:has()`
rule hides the wrapper too, or its empty box leaves ~88px of dead space.

**Breakage symptom:** perpetual spinner at the bottom of the feed.

### 5. Related-posts carousel on permalinks

```js
const GRID_LINK = /^\/[^/]+\/(p|reel|reels)\//;
```

Tiles link to `/<username>/p/<id>/`, **not** the bare `/p/<id>/` used
elsewhere. Matching `a[href^="/p/"]` finds zero links — this was a real bug.

Matched by heading text, then the smallest element containing both the heading
and ≥2 tiles. Two things to know:

- The section **lazy-loads only when you reach the bottom of the post.** Early
  scans return nothing and look like "Instagram doesn't render this" — it does.
  This cost real debugging time.
- The heading contains the username as a child link, so a
  `children.length === 0` check will never match it.

**Breakage symptom:** carousel reappears at the bottom of post pages.

### 6. Explore: the landing grid, and reel tiles in search results

**Landing page.** On `/explore/` exactly, `cf-explore-home` is set and a CSS
rule hides every `main div:has(a[href*="/p/"], a[href*="/reel/"])` that does
not also contain the search `<input>`. The search bar lives in the same
`<main>` as the grid, which is why the rule excludes the block holding the
input instead of hiding `main`. The rule is pure CSS, so nothing paints
before it applies, and it measured about 1ms of style recalc. If a future
layout puts the search input inside the grid's container, the grid will
show again.

**Search results** (`/explore/search/...`) keep posts but drop reels:

```js
anchor.querySelector('svg[aria-label="Reel"]')   // glyph overlay
anchor.querySelector('video')                    // fallback
```

On the signed-in explore grid, reel tiles link to `/p/<id>/` exactly like
photos, so **the href says nothing**. The real signal is the glyph overlay:
`svg[aria-label="Reel"]` (carousels carry `aria-label="Carousel"`, single
photos none). Every reel tile also holds a `<video>`. Href (`/reel/`,
`/reels/`) and `<video>` are kept as fallbacks. The matching cell is marked
`data-cf-reel-tile` and hidden by CSS.

**Grid flattening.** Each grid *row* is its own 3-column CSS grid, so hiding a
cell left a hole in its row. `flattenGrid()` reads columns, gap and tile
aspect ratio off the live row, then makes the rows' parent the grid
(`data-cf-grid`) and the rows `display: contents` (`data-cf-row`), so
remaining tiles reflow with no gaps. New rows inserted by infinite scroll
are marked by the observer.

Hashtag URLs (`/explore/tags/<tag>/`) currently redirect to
`/explore/search/keyword/?q=%23tag`, which is covered by the same code.

**Breakage symptom:** reels reappear in explore/search, or the grid shows
holes / tiles at the wrong size.

### 7. Single-reel lock

`/reel/<id>/` and `/reels/<id>/` both get the lock. The scroll container is
found by climbing from the `<video>` to the outermost scroll-snap `DIV`
(`findReelBox()`), then scrolling is pinned to the first reel and arrow keys
are swallowed. Instagram still rewrites the URL to other reel IDs as it
preloads them; that is cosmetic — the reel shown is the one opened.

---

## Hard block internals

**Turning the block off requires a code, and always has.** `background.js`
refuses to clear `blockEnabled` without `verifyCode` passing — audited against
wrong codes, malformed codes, unknown message types, a swapped secret, a
stale code and an open unlock window; none of them clear it. The popup never
had the power to disable directly.

What changed earlier is where it asks. The toggle used to snap back and open
`blocked.html` in a **new tab** to collect the code, which read as the toggle
having silently done nothing. The prompt is inline in the popup now: the
switch holds in the on position, a six-digit field appears beneath it, and
only a valid code clears the block. "Keep blocked" cancels. Same enforcement,
visible at the moment it applies.

**Why declarativeNetRequest, not the content script.** The content script runs
after the document begins loading, so it can hide the feed but cannot stop the
request. A DNR rule redirects the navigation before Instagram is contacted at
all. Rule ID 1, replaced idempotently.

**Why `chrome.alarms` and not `setTimeout`.** The MV3 service worker is torn
down when idle, which would kill a timer and leave the block permanently open
after a temporary unlock. Alarms survive worker teardown and browser restart.

**`reconcile()` is the only thing that touches rules.** Every entry point goes
through it rather than toggling rules directly, so the live DNR rule can never
drift out of sync with stored state.

**Turning the block on also evicts open tabs.** Otherwise the bypass is to
simply not navigate again.

**TOTP: the two bugs from the previous build are fixed at the source.**
- Base32 packs 5 bits per character, so a secret only decodes cleanly at a
  length that is a multiple of 8. The old 20-character secret was 100 bits —
  not a whole number of bytes. `base32Decode` now rejects it outright rather
  than mis-handling it silently. Secrets are 32 characters (160 bits).
- The counter is written as two 32-bit halves via `DataView`. A JS bitwise op
  truncates to 32 bits and breaks past 2^31; the RFC vector at
  `t=20000000000` catches exactly this.
- `totp.js` is an ES module imported by the service worker (`"type":
  "module"`) and by extension pages (`<script type="module">`). It does not
  need a `content_scripts` entry — which is what broke verification last time.

Verified against all six RFC 6238 test vectors. The message handler is
covered by `tests/background.test.mjs` (42 checks: migration, wrong /
malformed / stale / foreign codes, unknown message types, secret swap, the
error path, and the block regression). Run with Node 22+:
`node tests/background.test.mjs`. LinkedIn's messages and the shared secret:
`node tests/linkedin.test.mjs`.

## The Enabled switch

`enabled` lives in `chrome.storage.local` and only `background.js` writes
it, through the `setEnabled` message. The popup asks; content.js reads it
and listens for changes.

- **On** is always free. **Off** needs a code from `verifyCode` once an
  authenticator exists. The popup reuses the block's inline prompt ("Keep
  enabled" cancels).
- **No authenticator set up:** off is allowed, with a note in the popup. A
  secret is only stored after a code from it has been verified, so the
  requirement applies only to someone who has proved they hold the
  authenticator. This cannot lock anyone out of a fresh install.
- **Migration:** older installs kept `enabled` in `storage.sync`. The first
  read copies that value to local (default on) and deletes the sync key.
  Read it by key name: `get({ enabled: undefined })` serializes to `{}` in
  Chrome and returns nothing, which once made every status call re-migrate
  and flip the switch back on.
- **Secret swap:** replacing an existing secret needs a code from the
  *current* one, plus a code proving the new one. Otherwise the bypass was:
  swap in a secret you hold, then use it to turn things off.

**The ceiling, honestly:** this is friction, not security. Removing or
disabling the extension at chrome://extensions, or editing its storage from
DevTools on the service worker, always works. Nothing an extension can do
prevents that.

## Performance

The observer classifies synchronously, before paint, so its cost has to be
proportional to what was inserted, never to page size: cached `feed` /
`cutBlock` (re-checked with `isConnected`), subtree-only divider search,
substring pre-checks, a 300ms throttled sweep in `requestIdleCallback`,
grayscale re-checks only when a badge region changed (`getComputedStyle`
forces a full style recalc), and a 2s rate limit on the document-wide divider
search. Posts are checked when inserted or changed, never re-swept.

Measured on a live feed, scrolling (Dec 2026, before the feed rule was
simplified; not re-measured since):

| | before | after |
|---|---|---|
| ~13k nodes: long tasks per scroll run | 6–12, 408–730ms total, max 80ms | remaining long tasks are Instagram's own |
| extension time per observer call | sweep passes of 20–25ms (grayscale) + 18–24ms (reel search) | observer max 0.3–0.4ms |
| extension time per sweep | up to ~45ms | max 16.7–18.4ms |
| extension time inside a long task | — | 0.1–0.4ms |

To measure: set `localStorage['cf-debug'] = '1'` on instagram.com and
reload. The observer and the sweep then show up as `cf:observer` /
`cf:sweep` `performance.measure` entries. This is needed because Chrome's
long-animation-frame data attributes the observer's microtasks to
Instagram's scripts. Remove the key when done; with it unset the hook costs
nothing.

## Verified vs. unverified

Verified against the live DOM, signed in (December 2026 unless noted):

- Ads ("Ad" label) — matched both ads on a live feed and nothing else
  (also the one ad of 4 posts on a signed-in page saved 28 Dec 2026, which had
  no divider)
- Cut at divider and spinner hiding — on loads where Instagram sent the
  divider
- Explore landing page: 0 of 18 tiles visible, search bar visible, nothing
  further loads; 0 frames with a visible tile on a fresh load and on in-app
  navigation. Search results: posts visible, reels hidden (e.g. 7 shown,
  14 hidden for "hiking"), no holes in the grid
- Single-reel lock on `/reel/<id>/`, including a reel opened from a DM thread
- Related carousel hidden on a photo post, a carousel post, a video post and
  an unfollowed account's post (7 of 7 tiles each)
- Grayscale — badges and rings (Aug 2026)
- Enabled switch in the real popup — a valid code turns the filter off and
  it stays off; a wrong code is refused with the switch held on; "Keep
  enabled" cancels; the Instagram tab updates without a reload
- Hard block on + eviction — an open Instagram tab is redirected to the block
  page, without the `tabs` permission

Verified in Node only (`tests/background.test.mjs`, 42 checks):

- Enabled switch and block: wrong, malformed, stale and foreign codes;
  non-boolean values; unknown message types; secret swap; migration

**Not verified — assume these are wrong until checked:**

- The simplified feed rule (selectors 1 and 2 together) on live Instagram,
  including whether scrolling back up is now smooth. Tested on invented
  markup only
- The footer bounce fix (selector 3) at a divider cut
- The 10-minute unlock and the alarm re-lock after it (the test was
  skipped: the block turned out to be off when it was meant to run)

**Startup timing matters.** Instagram streams its HTML, and
`DOMContentLoaded` was measured as late as 9.5s, while content renders at
~3s. content.js therefore starts at `document_start` and must not wait for
DOMContentLoaded: until it sets the `cf-*` classes, none of the hiding rules
apply.

---

## What Claude Code still needs to do

**1. Decide on non-English strings.**
`Ad`, `Sponsored`, `You're all caught up`, `Suggested Posts` are all English-only. If the account language ever changes,
filtering degrades silently. Either add locale variants or detect and warn.

**2. Watch for a divider load.**
Confirm the cut, the footer, and that ads above the divider are hidden.

**3. Add 16px and 48px icons.**
The manifest only declares 128. Chrome downsamples, which looks poor in the
toolbar. Cosmetic.

---

## LinkedIn selectors

**None verified on live LinkedIn.** Read off a signed-in feed page saved on
28 Dec 2026; the other pages were not available.

"Saved page": matched the real markup in the saved feed page, with the
extension running on it in Chromium. "Guess": never seen in LinkedIn's markup.

| What | Selector | Checked on | Live? |
|---|---|---|---|
| Notifications + badge | `nav li:has(> a[href*="/notifications/"])` | Saved page | No |
| Games, feed sidebar | `#feedRightNavGamesComponentRef` | Saved page | No |
| Games, elsewhere | links to `/games/`, up to a "Games" / "Puzzle games" / "Today's puzzle" heading | Links: saved page. Headings: guess | No |
| LinkedIn News | `aside` links to `/news/`, up to the "LinkedIn News" heading | Saved page | No |
| Premium links | `a[href*="linkedin.com/premium/"]` | Saved page | No |
| Premium button in the nav | `header [role="button"]:has(svg[id^="premium-chip"])` | Saved page | No |
| Premium buttons elsewhere | `button` / `[role="button"]` under 80 characters reading "Try/Get/Reactivate/Upgrade to … Premium" | Guess | No |
| Ad slots, including the feed sidebar's | `iframe[title="advertisement"]` | Saved page (feed). My Network: guess | No |
| My Network Promoted, if not a frame | text "Promoted" on `/mynetwork`, up to the nearest ancestor with a link or iframe | Guess | No |
| Main feed list | `[data-testid="mainFeed"]` | Saved page | No |
| Main feed, other tab | `[data-sdui-screen*=".flagshipnav.feed."] [data-component-type="LazyColumn"]` | "For you" tab only. "Network" tab: guess | No |
| Composer to keep | `[aria-label="Start a post"]` | Saved page | No |

Text matches are English only. If "Start a post" changes, a blocked feed hides
the composer too.

### LinkedIn: not verified: check these in Chrome

- My Network, a profile, search and messaging: no saved pages to test on.
- The blocked feed making no more requests while you scroll. Tested only on an
  invented page whose loader works the way LinkedIn's appears to.
- Premium cards with no `/premium/` link: only the button goes, so the card's
  text can stay behind.
- Content inside `#interop-outlet` (a shadow root) or the
  `interop-iframe`. Neither the CSS nor the observer reaches into them. Both
  were empty in the saved page; if LinkedIn renders a module there, it will
  show.
- No flash on LinkedIn's streamed HTML. Checked only with the page served whole.

### LinkedIn: how it works

`linkedin.css` hides links and known modules with no help from JS.
`linkedin.js` marks the card around them (`data-li-box`), climbing only
through wrappers that hold nothing else, so no empty box is left and no
neighbour goes. A sweep at most every 300ms re-checks existing marks. The feed
block hides every list item except the composer, including the lazy-load
placeholders and the bottom sentinel. `/feed/update/…` is not blocked. It
has no network rule: re-locking works by the alarm clearing `liUnlockUntil`,
which open tabs see.

---

## Install

`chrome://extensions` → Developer mode → Load unpacked → select this folder.
Keep the folder somewhere permanent; Chrome reads from it on every load.
