(() => {
  const DEFAULTS = { enabled: true, grayscale: true };
  let cfg = { ...DEFAULTS };

  // Opt-in timing: with localStorage['cf-debug'] = '1' on instagram.com, the
  // observer callback and the sweep are recorded as performance.measure
  // entries ("cf:observer", "cf:sweep") in the page's own timeline. Chrome
  // folds the observer's microtasks into Instagram's script entries in
  // long-animation-frame data, so this is the only way to attribute time to
  // the extension. Read once at load; costs nothing when off.
  const DEBUG = (() => {
    try { return localStorage.getItem('cf-debug') === '1'; } catch { return false; }
  })();
  const timed = (name, fn) => !DEBUG ? fn : (...args) => {
    const start = performance.now();
    try { return fn(...args); } finally {
      performance.measure('cf:' + name, { start, end: performance.now() });
    }
  };

  // Instagram marks the end of your followed content itself, with a
  // "You're all caught up" divider. Everything past it is hidden; above it,
  // only ads are.

  // The apostrophe here is Instagram's to choose and they may render either a
  // straight or a typographic one, so match both rather than betting on one.
  // "Suggested Posts" is checked independently as a second boundary: if the
  // wording of the divider ever changes, that heading still marks the same
  // line, and either one alone is enough to find the cut.
  const CAUGHT_UP = /^you[’']?re all caught up/i;
  const SUGGESTED_HEADING = /^suggested posts?$/i;

  let ended = false;

  // Cached once found, then only re-validated (isConnected) rather than
  // re-found. Re-finding them meant scanning the whole document on every
  // frame, which is what made scrolling stutter on a long feed.
  let feed = null;      // the feed container: parent of the <article>s
  let cutBlock = null;  // the feed child that holds the "caught up" divider

  const isHome = () => location.pathname === '/';

  // Both spellings throughout: the feed links reels as /reels/<id>/, but
  // tiles in the explore and search grids use the singular /reel/<id>/.
  // Only matching the plural left reels opened from explore unlocked.
  const isReelFeed = () => /^\/reels?\/?$/.test(location.pathname);
  const isSingleReel = () => /^\/reels?\/[^/]+\/?$/.test(location.pathname);
  const isPermalink = () => /^\/(p|reels?)\/[^/]+\/?$/.test(location.pathname);

  // Covers /explore/, /explore/search/..., /explore/tags/... and the search
  // results pages that hang off it.
  const isExplore = () => /^\/explore(\/|$)/.test(location.pathname);
  // The explore landing page itself, as opposed to search results under it.
  // Its whole grid is hidden by CSS (cf-explore-home); only search remains.
  const isExploreHome = () => /^\/explore\/?$/.test(location.pathname);

  /* ---------- feed filtering ---------- */

  // Ads are the only posts hidden above the divider. They are labelled with a
  // bare "Ad" span ("Sponsored" before late 2026). An exact match on a leaf
  // span, so a caption that mentions either word doesn't count.
  function isAd(article) {
    const text = article.textContent;
    if (!text.includes('Ad') && !text.includes('Sponsored')) return false;
    for (const s of article.querySelectorAll('span')) {
      if (s.childElementCount === 0 && /^(Ad|Sponsored)$/.test(s.textContent.trim())) return true;
    }
    return false;
  }

  // Works in both directions: a node that held an ad and is refilled with a
  // post must come back.
  function classify(article) {
    if (isAd(article)) article.setAttribute('data-cf-hidden', 'true');
    else if (article.hasAttribute('data-cf-hidden')) article.removeAttribute('data-cf-hidden');
  }

  // Posts already on the page when the filter starts, is switched on, or home
  // is returned to. Everything later goes through the observer.
  function classifyAll() {
    if (cfg.enabled && isHome()) document.querySelectorAll('article').forEach(classify);
  }

  function getFeed() {
    if (feed && feed.isConnected) return feed;
    feed = document.querySelector('article')?.parentElement || null;
    return feed;
  }

  // Looks for the divider inside `root` only, so the observer can check just
  // the subtree that was inserted. Substring pre-check first: almost every
  // inserted subtree fails it and costs one textContent read.
  function findMarker(root) {
    const lower = (root.textContent || '').toLowerCase();
    if (!lower.includes('caught up') && !lower.includes('suggested post')) return null;

    const els = root.querySelectorAll('span,div');
    const all = root.matches && root.matches('span,div') ? [root, ...els] : els;
    let suggested = null;
    for (const el of all) {
      if (el.children.length) continue;
      const t = (el.textContent || '').trim();
      if (!t) continue;
      if (CAUGHT_UP.test(t)) return el;
      if (!suggested && SUGGESTED_HEADING.test(t)) suggested = el;
    }
    return suggested;
  }

  const cutLive = () =>
    !!(cutBlock && cutBlock.isConnected && feed && cutBlock.parentElement === feed);

  // Everything after the divider is Instagram's suggestion engine. Rather
  // than hide those posts one by one as they stream in, cut the feed at the
  // divider: hide every sibling after it and zero the container's bottom
  // padding, which is the spacer Instagram uses to trigger the next fetch.
  // With nothing left to fetch there is no loading spinner and nothing more
  // to filter.
  function applyCut(marker) {
    const f = getFeed();
    if (!f) return false;

    // Climb from the marker to whichever node is a direct child of the feed.
    let block = marker;
    let depth = 0;
    while (block && block.parentElement !== f && depth < 15) {
      block = block.parentElement;
      depth++;
    }
    if (!block || block.parentElement !== f) return false;

    cutBlock = block;
    tailFromCut();
    zeroPadding(f);
    if (!ended) {
      ended = true;
      applyClasses();
    }
    return true;
  }

  // The divider goes too, and with it the "Suggested Posts" heading in the
  // same block. data-cf-tail, not data-cf-hidden: classify() would strip the
  // latter off any post below the divider.
  function tailFromCut() {
    for (let el = cutBlock; el; el = el.nextElementSibling) {
      if (!el.hasAttribute('data-cf-tail')) el.setAttribute('data-cf-tail', '1');
    }
  }

  // The feed's inline padding-bottom is Instagram's fetch trigger and its
  // virtualization spacer (seen live at 180800px). Instagram rewrites it on
  // its own renders, so writing it from here was a fight: zero it, React
  // puts it back, zero it again — visible as the footer bouncing. Instead
  // the feed is marked once and hide.css zeroes the padding with a
  // stylesheet !important rule, which beats any inline value Instagram
  // writes (those are never !important). Nothing to re-apply, nothing to
  // watch.
  function zeroPadding(f) {
    if (!cfg.enabled || !ended || !isHome() || !f) return;
    if (!f.hasAttribute('data-cf-feedbox')) f.setAttribute('data-cf-feedbox', '1');
  }

  // Periodic upkeep of the cut: re-mark the tail (cheap, one sibling walk)
  // or, if the divider hasn't been found yet or React replaced it, look for
  // it once across the document.
  //
  // The document-wide search is the fallback, not the main path (the
  // observer checks each inserted subtree), so it is rate-limited: reading
  // body.textContent alone measured ~4.5ms on an 18k-node feed.
  const MARKER_SEARCH_MS = 2000;
  let lastMarkerSearch = 0;
  function maintainCut() {
    if (!cfg.enabled || !isHome()) return;
    getFeed();
    if (cutLive()) {
      tailFromCut();
      zeroPadding(feed);
      return;
    }
    cutBlock = null;
    const now = Date.now();
    if (now - lastMarkerSearch < MARKER_SEARCH_MS) return;
    lastMarkerSearch = now;
    if (!document.body) return; // init runs at document_start
    const marker = findMarker(document.body);
    if (marker) applyCut(marker);
  }

  /* ---------- single-reel lock ---------- */

  // A reel opens at /reels/<id>/ in the same viewer Instagram uses for
  // endless browsing: one scroll-snap container holding the current reel
  // plus the next preloaded. Capping it to the first child leaves the reel
  // you opened watchable with nothing queued after it.
  //
  // The container is found by climbing from the <video> elements rather than
  // calling getComputedStyle on every div in the page, and cached once found.
  let reelBox = null;
  function findReelBox() {
    for (const v of document.getElementsByTagName('video')) {
      let outer = null;
      for (let n = v.parentElement; n && n !== document.body; n = n.parentElement) {
        if (n.tagName !== 'DIV') continue;
        const snap = getComputedStyle(n).scrollSnapType;
        if (snap && snap !== 'none') outer = n;
      }
      if (outer) return outer;
    }
    return null;
  }

  function lockReelViewer() {
    if (!cfg.enabled || !isSingleReel()) return;

    if (!reelBox || !reelBox.isConnected) reelBox = findReelBox();
    const container = reelBox;
    if (!container) return;

    container.style.setProperty('overflow-y', 'hidden', 'important');
    container.style.setProperty('scroll-snap-type', 'none', 'important');
    Array.from(container.children).slice(1).forEach(c =>
      c.style.setProperty('display', 'none', 'important'));

    if (!container.dataset.cfLocked) {
      container.dataset.cfLocked = '1';
      container.addEventListener('wheel', e => e.stopPropagation(), { capture: true });
      container.addEventListener('scroll', () => { container.scrollTop = 0; });
    }
  }

  function blockArrowNav(e) {
    if (!cfg.enabled || !isSingleReel()) return;
    if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', ' '].includes(e.key)) {
      const t = e.target;
      if (t && (/INPUT|TEXTAREA/.test(t.tagName) || t.isContentEditable)) return;
      e.stopPropagation();
      e.preventDefault();
    }
  }

  function redirectReelFeed() {
    if (cfg.enabled && isReelFeed()) location.replace('/');
  }

  /* ---------- related-posts grid on permalinks ---------- */

  const RELATED_HEADING =
    /^(more posts from|more from|related posts|suggested posts|you might also like|explore related)/i;

  // Tiles in this carousel link to /<username>/p/<id>/ rather than the bare
  // /p/<id>/ used elsewhere, so they need their own pattern.
  const GRID_LINK = /^\/[^/]+\/(p|reel|reels)\//;

  // The section lazy-loads only once you reach the bottom of the post, so
  // this has to keep running rather than checking once on load. Class names
  // are generated, so it's matched by heading text: find the heading's text
  // node, then climb to the smallest div/section whose text still starts
  // with the heading and that holds at least two tiles — the section itself
  // rather than a page wrapper. (The heading contains the username as a
  // child link, so its first text node is just "More posts from".)
  function hideRelated() {
    if (!cfg.enabled || !isPermalink() || !document.body) return;

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!RELATED_HEADING.test(t.data.trimStart())) continue;
      const start = t.parentElement;
      if (!start || start.closest('[data-cf-hidden]')) continue;

      for (let el = start; el && el !== document.body; el = el.parentElement) {
        if (!RELATED_HEADING.test((el.textContent || '').trim())) break;
        if (el.tagName !== 'DIV' && el.tagName !== 'SECTION') continue;
        let tiles = 0;
        for (const a of el.querySelectorAll('a[href]')) {
          if (GRID_LINK.test(a.getAttribute('href') || '') && ++tiles >= 2) break;
        }
        if (tiles >= 2) {
          el.setAttribute('data-cf-hidden', 'true');
          break;
        }
      }
    }
  }

  /* ---------- reel tiles in the explore / search grid ---------- */

  const REEL_HREF = /(^|\/)reels?\//;

  // Search stays available, so the explore grid has to be filtered in place
  // rather than removed wholesale.
  //
  // On the live signed-in explore grid (Dec 2026) reel tiles link to
  // /p/<id>/, exactly like photos — the href says nothing. What marks them
  // is the glyph overlay, svg[aria-label="Reel"] (carousels carry
  // aria-label="Carousel", single photos none), and every reel tile also
  // holds a <video>. The glyph is the primary signal; the href and <video>
  // checks stay as fallbacks for other surfaces and older markup.
  function isReelTile(anchor) {
    const href = anchor.getAttribute('href') || '';
    if (REEL_HREF.test(href)) return true;

    const glyph = anchor.querySelector('svg[aria-label]');
    if (glyph && /clip|reel/i.test(glyph.getAttribute('aria-label') || '')) return true;

    return !!anchor.querySelector('video');
  }

  // Hiding just the <a> can leave the grid cell behind as an empty box, so
  // climb to the outermost wrapper that still contains nothing but this one
  // tile. Bounded, and it stops the moment a wrapper holds a second tile, so
  // it can never swallow a whole row.
  function tileCell(anchor) {
    let node = anchor;
    for (let i = 0; i < 4; i++) {
      const parent = node.parentElement;
      if (!parent) break;
      if (parent.querySelectorAll('a[href]').length > 1) break;
      node = parent;
    }
    return node;
  }

  function checkTile(a) {
    const href = a.getAttribute('href') || '';
    // Only grid tiles — not the nav, not profile links, not hashtags.
    // The trailing [^/] is load-bearing: without it the bare nav link
    // /reels/ matched as a tile, and tileCell() would then climb out of
    // the anchor and hide part of the sidebar.
    if (!/^\/([^/]+\/)?(p|reels?)\/[^/]/.test(href)) return;
    if (a.closest('[data-cf-reel-tile]')) return;
    if (!isReelTile(a)) return;
    const cell = tileCell(a);
    cell.setAttribute('data-cf-reel-tile', '1');
    flattenGrid(cell);
  }

  // Each row of the explore grid is its own 3-column CSS grid, so hiding a
  // cell always left a hole in its row — no amount of climbing fixes that.
  // Instead the rows are dissolved (display: contents, via data-cf-row) and
  // their common parent becomes the grid (data-cf-grid), so the remaining
  // tiles reflow into one continuous grid. Column count, gap and the tile
  // aspect ratio are read once from a row before it is dissolved; cells
  // lose their fixed row track, so the ratio keeps them the same shape.
  function flattenGrid(cell) {
    const row = cell.parentElement;
    const list = row && row.parentElement;
    if (!list) return;
    if (list.hasAttribute('data-cf-grid')) {
      if (!row.hasAttribute('data-cf-row')) row.setAttribute('data-cf-row', '1');
      return;
    }
    const cs = getComputedStyle(row);
    if (cs.display !== 'grid') return;
    const cols = cs.gridTemplateColumns.split(' ').filter(Boolean);
    const colW = parseFloat(cols[0]);
    const rowH = parseFloat(cs.gridTemplateRows);
    if (!cols.length || !colW || !rowH) return;

    list.style.setProperty('--cf-cols', String(cols.length));
    list.style.setProperty('--cf-gap', cs.columnGap === 'normal' ? '0px' : cs.columnGap);
    list.style.setProperty('--cf-tile-ratio', String(colW / rowH));
    for (const r of list.children) r.setAttribute('data-cf-row', '1');
    list.setAttribute('data-cf-grid', '1');
  }

  function hideExploreReels() {
    if (!cfg.enabled || !isExplore() || isExploreHome()) return;
    document.querySelectorAll('a[href]').forEach(checkTile);
  }

  /* ---------- grayscale ---------- */

  const BADGE_RED = 'rgb(255, 48, 64)';

  // Badges only appear in the navigation: the sidebar, the floating Messages
  // pill, and the <nav> of the narrow layout. None of them has a stable
  // attribute, so the sidebar is found as the smallest element holding both
  // the Messages and Search links. Scanning only these (~150 nodes) instead
  // of every div and span in the document is what keeps this off the
  // scroll path.
  function badgeRoots() {
    const roots = new Set(document.querySelectorAll('nav'));
    const inbox = document.querySelector('a[href^="/direct/"]');
    const search = document.querySelector('a[href="/explore/"]');
    if (inbox) {
      let c = inbox;
      if (search) while (c && !c.contains(search)) c = c.parentElement;
      else for (let i = 0; i < 6 && c.parentElement; i++) c = c.parentElement;
      if (c) roots.add(c);
    }
    document.querySelectorAll('svg[aria-label="Messages"]').forEach(svg => {
      let c = svg.closest('[role="button"]') || svg.parentElement;
      for (let i = 0; i < 2 && c && c.parentElement; i++) c = c.parentElement;
      if (c) roots.add(c);
    });
    return roots;
  }

  // The badge color comes from a generated class, not an inline style, so no
  // CSS selector can reach it. Matched on computed color instead.
  //
  // getComputedStyle forces a style recalc of everything the page has
  // mutated since the last frame, however few elements we then read —
  // measured as the bulk of a 30ms sweep. So this only runs when a mutation
  // actually landed inside one of the nav roots (grayDirty, set by the
  // observer) or the roots themselves were replaced.
  let grayRoots = [];
  let grayDirty = true;
  const inGrayRoots = node => grayRoots.some(r => r.contains(node));
  function grayBadges() {
    if (!cfg.grayscale) return;
    if (!grayDirty && grayRoots.length && grayRoots.every(r => r.isConnected)) return;
    grayDirty = false;
    grayRoots = [...badgeRoots()];
    for (const root of grayRoots) {
      root.querySelectorAll('div,span').forEach(el => {
        if (el.dataset.cfGray) return;
        if (getComputedStyle(el).backgroundColor === BADGE_RED) {
          el.style.setProperty('background-color', '#8e8e8e', 'important');
          el.dataset.cfGray = '1';
        }
      });
    }
  }

  /* ---------- wiring ---------- */

  function applyClasses() {
    const c = document.documentElement.classList;
    c.toggle('cf-active', !!cfg.enabled);
    c.toggle('cf-gray', !!(cfg.enabled && cfg.grayscale));
    // The spinner is only suppressed once the feed has genuinely ended.
    // Hiding it unconditionally removed the only signal that more posts were
    // still loading, which made a slow feed look frozen.
    c.toggle('cf-ended', !!(cfg.enabled && ended));
    c.toggle('cf-explore-home', !!(cfg.enabled && isExploreHome()));
  }

  // The whole-page passes. Never called from the observer directly: they go
  // through scheduleSweep(), at most once per SWEEP_MS and in idle time.
  function run() {
    if (!cfg.enabled) return;
    maintainCut();
    grayBadges();
    lockReelViewer();
    hideRelated();
    hideExploreReels();
  }

  const SWEEP_MS = 300;
  let sweepTimer = 0;
  let lastSweep = 0;
  function scheduleSweep() {
    if (sweepTimer) return;
    const wait = Math.max(0, lastSweep + SWEEP_MS - Date.now());
    sweepTimer = setTimeout(() => {
      const go = () => { sweepTimer = 0; lastSweep = Date.now(); timed('sweep', run)(); };
      if (window.requestIdleCallback) requestIdleCallback(go, { timeout: 200 });
      else go();
    }, wait);
  }

  // The synchronous path. Its cost is proportional to what the mutation
  // records contain, never to the size of the document.
  function onHomeMutations(mutations) {
    const touched = new Set();
    for (const m of mutations) {
      if (m.type === 'childList') {
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.tagName === 'ARTICLE') touched.add(node);
          else for (const a of node.getElementsByTagName('article')) touched.add(a);

          if (cutLive()) {
            // New feed children past the divider: tail them before paint.
            if (m.target === feed &&
                cutBlock.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) {
              node.setAttribute('data-cf-tail', '1');
            }
          } else {
            const marker = findMarker(node);
            if (marker) applyCut(marker);
          }
        }
      }
      // Changes inside an existing post. Instagram recycles <article> nodes
      // for different content as you scroll, so a post can change author
      // without any article being inserted.
      const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      const art = t && t.closest('article');
      if (art) touched.add(art);
    }
    touched.forEach(classify);
  }

  function onExploreMutations(mutations) {
    for (const m of mutations) {
      if (m.type !== 'childList') continue;
      // New rows appended to an already-flattened grid are dissolved into it
      // before paint, or they'd render as one cell spanning a single column.
      const intoGrid = m.target.nodeType === 1 && m.target.hasAttribute('data-cf-grid');
      for (const node of m.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (intoGrid) node.setAttribute('data-cf-row', '1');
        if (node.tagName === 'A') checkTile(node);
        else for (const a of node.getElementsByTagName('a')) checkTile(a);
      }
      // A glyph or <video> arriving inside an existing tile.
      const a = m.target.nodeType === 1 && m.target.closest('a[href]');
      if (a) checkTile(a);
    }
  }

  function onReelMutations(mutations) {
    if (!reelBox || !reelBox.isConnected) return;
    for (const m of mutations) {
      if (m.target === reelBox && m.addedNodes.length) {
        lockReelViewer();
        return;
      }
    }
  }

  function observe() {
    // Scoped to the whole document rather than the feed container: the same
    // observer serves the nav badges, the explore grid and the reel viewer,
    // and the feed container itself is replaced on navigation. What keeps it
    // cheap is the callback, not the scope.
    new MutationObserver(timed('observer', mutations => {
      checkNav();
      if (!cfg.enabled) return;

      // Posts are classified synchronously, inside the observer callback.
      // This runs as a microtask before the browser paints, so an ad is
      // hidden in the same frame it was inserted and never flashes.
      // Deferring this to requestAnimationFrame would show an ad for a
      // frame first.
      if (isHome()) onHomeMutations(mutations);

      // Same reasoning on the explore grid, which lazy-loads tiles as you
      // scroll: deferring would let each new reel paint once before being
      // hidden.
      else if (isExplore() && !isExploreHome()) onExploreMutations(mutations);

      else if (isSingleReel()) onReelMutations(mutations);

      if (!grayDirty && cfg.grayscale) {
        for (const m of mutations) {
          if (inGrayRoots(m.target)) { grayDirty = true; break; }
        }
      }

      // Everything else is whole-page upkeep and is throttled.
      scheduleSweep();
    })).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }

  // Instagram navigates without reloading, so path changes are polled. The
  // observer also calls checkNav() first thing: the new page's content
  // arrives as mutations, so the page classes (cf-explore-home)
  // are in place before that content paints, not up to 400ms later.
  // The query is part of the key: "/" and "/?variant=following" are
  // different feeds on the same path.
  const navKey = () => location.pathname + location.search;
  let lastPath = navKey();
  function checkNav() {
    if (navKey() === lastPath) return;
    lastPath = navKey();
    // Leaving and returning to the feed is a fresh look at it.
    if (isHome()) {
      ended = false; cutBlock = null; lastMarkerSearch = 0;
      classifyAll();
    }
    grayDirty = true;
    applyClasses();
    redirectReelFeed();
    run();
  }
  function watchNav() {
    setInterval(checkNav, 400);
  }

  // `enabled` lives in storage.local, owned by the background (which
  // requires a code to turn it off); grayscale stays in storage.sync. Until
  // the background has migrated an older install, the old sync value is
  // what counts — the same value the migration will copy.
  function loadSettings(cb) {
    chrome.storage.sync.get({ grayscale: DEFAULTS.grayscale, enabled: DEFAULTS.enabled }, sync => {
      // String key on purpose: { enabled: undefined } serializes to {} and
      // reads nothing.
      chrome.storage.local.get('enabled', local => {
        cb({
          grayscale: sync.grayscale,
          enabled: typeof local.enabled === 'boolean' ? local.enabled : sync.enabled !== false,
        });
      });
    });
  }

  // A content script that outlives its extension (the extension was
  // reloaded, updated or disabled while the tab stayed open, or a page began
  // loading mid-reload) has no chrome.storage: reading `.sync` threw
  // "Cannot read properties of undefined". Such a script has nothing to
  // read its settings from, so it stands down; the next page load gets a
  // fresh, connected one.
  const extensionAlive = () => {
    try { return !!(chrome.runtime && chrome.runtime.id && chrome.storage); }
    catch { return false; }
  };

  function init() {
    if (!extensionAlive()) return;
    loadSettings(stored => {
      cfg = { ...DEFAULTS, ...stored };
      applyClasses();
      redirectReelFeed();
      classifyAll();
      run();
      document.addEventListener('keydown', blockArrowNav, true);
      observe();
      watchNav();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.enabled &&
          typeof changes.enabled.newValue === 'boolean') {
        cfg.enabled = changes.enabled.newValue;
      }
      if (area === 'sync' && changes.grayscale) {
        cfg.grayscale = changes.grayscale.newValue !== false;
      }
      grayDirty = true;
      // Ads that loaded while the filter was off haven't been marked.
      if (changes.enabled) classifyAll();
      scheduleSweep();
      applyClasses();
    });
  }

  // Start immediately, at document_start, not on DOMContentLoaded. Instagram
  // streams its HTML and DOMContentLoaded was measured at 9.5s, while the
  // explore grid and feed render well before that. Waiting meant the cf-*
  // classes, and with them every hiding rule, arrived after the content had
  // already painted. The observer watches documentElement, which exists at
  // document_start; code that needs <body> checks for it.
  init();
})();
