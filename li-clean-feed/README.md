# LinkedIn Clean Feed

A Chrome extension (MV3, unpacked) that hides LinkedIn's notifications icon,
puzzle games, News, Premium upsells and My Network's Promoted section, and can
block the main feed behind an authenticator code. Built on the patterns of
`ig-clean-feed`.

**Status: draft. Nothing has been verified on live LinkedIn.** The feed
selectors were read off a signed-in feed page saved on 28 Dec 2026. The other
pages were not available.

## Install

`chrome://extensions` → Developer mode → Load unpacked → select this folder.
Then open the popup → Set up authenticator, and scan the QR code.

## Selectors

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
| My Network Promoted | text "Promoted" on `/mynetwork`, up to the nearest ancestor with a link or iframe | Guess | No |
| Main feed list | `[data-testid="mainFeed"]` | Saved page | No |
| Main feed, other tab | `[data-sdui-screen*=".flagshipnav.feed."] [data-component-type="LazyColumn"]` | "For you" tab only. "Network" tab: guess | No |
| Composer to keep | `[aria-label="Start a post"]` | Saved page | No |

Text matches are English only. If "Start a post" changes, a blocked feed hides
the composer too.

## Not verified: check these in Chrome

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

## How it works

- **State** lives in `chrome.storage.local` (`liEnabled`, `liBlockFeed`,
  `liUnlockUntil`, `liTotpSecret`). Only `background.js` writes it, through
  messages. Turning things on is free; every way off needs a code. A 10-minute
  unlock is ended by a `chrome.alarms` alarm, which clears `liUnlockUntil`;
  open tabs see that change and re-lock.
- **Secret.** The first one is saved only after a code from it checks out.
  Replacing it needs a code from the current one. Before any authenticator is
  set up, the extension can be switched off freely and the feed can't be blocked.
- **Hiding.** `hide.css` hides links and known modules with no help from JS.
  `content.js` then marks the card around them (`data-li-box`), climbing only
  through wrappers that hold nothing else, so no empty box is left and no
  neighbour goes. The observer scans only inserted nodes. A sweep at most every
  300ms re-checks existing marks, since React reuses nodes.
- **Feed block.** Hides every item in the list except the composer, including
  the lazy-load placeholders and the bottom sentinel. `/feed/update/…` (a
  single post) is not blocked.

This is friction, not security: removing the extension, or editing its storage
from DevTools, always works.

## Tests

`node tests/background.test.mjs` (Node 22+) covers the code checks, unlock and
re-lock, and replacing the secret.
