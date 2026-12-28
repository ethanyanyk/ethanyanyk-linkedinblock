(() => {
  // Until storage answers, assume everything is on. A wrong guess hides the
  // feed for a few ms; the opposite guess would flash it.
  const cfg = { liEnabled: true, liBlockFeed: true, liUnlockUntil: 0 };

  // /feed/ and its tabs, but not a single post at /feed/update/<urn>/.
  const isFeed = () => /^\/feed(\/(?!update\/)[^/]*)?\/?$/.test(location.pathname);
  const isNetwork = () => /^\/mynetwork(\/|$)/.test(location.pathname);

  function applyClasses() {
    const c = document.documentElement.classList;
    c.toggle('li-active', cfg.liEnabled);
    c.toggle('li-feed-blocked', cfg.liEnabled && cfg.liBlockFeed &&
      Date.now() >= cfg.liUnlockUntil && isFeed());
  }

  /* ---------- finding the module around a link ---------- */

  // linkedin.css hides the links themselves. What's left is the card they sat
  // in, which has to go too, without taking a neighbour with it.

  const PAGE_PART = 'body,main,aside,header,nav,ul,[role="list"]';

  // Climb through wrappers that hold nothing but this one element.
  function collapse(el) {
    for (let p = el.parentElement; p && !p.matches(PAGE_PART); p = p.parentElement) {
      if (p.childElementCount !== 1 || p.textContent !== el.textContent) break;
      el = p;
    }
    return el;
  }

  // The smallest ancestor whose text starts with the module's heading.
  function headed(el, heading) {
    for (let p = el.parentElement; p && !p.matches(PAGE_PART); p = p.parentElement) {
      if (heading.test(p.textContent.trimStart())) return p;
    }
    return null;
  }

  const CTA = /\b(try|reactivate|upgrade to|get)\b.{0,20}\bpremium\b/i;
  const NEWS = /^linkedin news/i;
  const GAMES = /^(linkedin )?(puzzle )?games|^today[’']s (puzzle|game)/i;

  // Each rule: which elements anchor a module, and what to hide for one.
  // box() may return null for "not this one". when() limits a rule to a route.
  const RULES = [
    {
      sel: 'a[href*="linkedin.com/premium/"],a[href^="/premium/"]',
      box: collapse,
    },
    {
      sel: 'button,[role="button"]',
      box: el => {
        const t = el.textContent;
        return t.length < 80 && CTA.test(t) ? collapse(el) : null;
      },
    },
    {
      sel: 'a[href*="linkedin.com/games/"],a[href^="/games/"]',
      box: el => collapse(headed(el, GAMES) || el),
    },
    {
      sel: 'aside a[href*="linkedin.com/news/"],aside a[href^="/news/"]',
      box: el => {
        const card = headed(el, NEWS);
        return card && collapse(card);
      },
    },
    {
      // Ad slots. The "Promoted" label is inside the frame, out of reach, so
      // the frame is the anchor. LinkedIn keeps the ad's closed menus next to
      // it as <dialog>s; they go with it.
      sel: 'iframe[title="advertisement"]',
      box: el => {
        const p = el.parentElement;
        return [...p.children].every(k => k === el || k.tagName === 'DIALOG') ? collapse(p) : el;
      },
    },
    {
      // My Network's Promoted section, when it isn't a frame: from its label up to the smallest
      // ancestor that also holds a link or an ad frame.
      when: isNetwork,
      sel: 'h2,h3,p,span,div',
      box: el => {
        if (el.childElementCount || el.textContent.trim() !== 'Promoted') return null;
        for (let p = el.parentElement; p && !p.matches(PAGE_PART); p = p.parentElement) {
          if (p.querySelector('a[href],iframe')) return collapse(p);
        }
        return null;
      },
    },
  ];

  const anchors = new Map(); // anchor element -> its rule
  let boxes = new Set();     // elements currently marked data-li-box

  // Cost is proportional to `root`, which is a freshly inserted subtree.
  function scan(root) {
    for (const rule of RULES) {
      if (rule.when && !rule.when()) continue;
      if (root.matches(rule.sel)) check(root, rule);
      root.querySelectorAll(rule.sel).forEach(el => check(el, rule));
    }
  }

  function check(el, rule) {
    const box = rule.box(el);
    if (!box) return;
    anchors.set(el, rule);
    boxes.add(box);
    box.setAttribute('data-li-box', '');
  }

  // React reuses nodes and fills wrappers in later, so a box that was right
  // when it was marked can come to hold something else. Work the boxes out
  // again from the known anchors and drop the marks that no longer hold.
  function revalidate() {
    const next = new Set();
    for (const [el, rule] of anchors) {
      const box = el.isConnected && (!rule.when || rule.when()) &&
        el.matches(rule.sel) && rule.box(el);
      if (box) next.add(box);
      else anchors.delete(el);
    }
    for (const b of boxes) if (!next.has(b)) b.removeAttribute('data-li-box');
    for (const b of next) b.setAttribute('data-li-box', '');
    boxes = next;
  }

  /* ---------- wiring ---------- */

  const SWEEP_MS = 300;
  let sweepTimer = 0;
  function scheduleSweep() {
    if (!sweepTimer) sweepTimer = setTimeout(() => { sweepTimer = 0; revalidate(); }, SWEEP_MS);
  }

  // LinkedIn navigates without reloading. The observer calls this first, so
  // the page classes are right before a new page's content paints; the
  // interval catches a URL change that brings no mutations.
  let lastPath = location.pathname;
  function checkNav() {
    if (location.pathname === lastPath) return;
    lastPath = location.pathname;
    applyClasses();
    // The Promoted rule depends on the route, and content can arrive before
    // the URL changes.
    rescan();
  }

  function rescan() {
    if (!cfg.liEnabled) return;
    if (document.body) scan(document.body);
    scheduleSweep();
  }

  function onMutations(mutations) {
    checkNav();
    if (!cfg.liEnabled) return;
    // Synchronous: this is a microtask before paint, so a module is hidden in
    // the frame it was inserted.
    for (const m of mutations) {
      for (const node of m.addedNodes) if (node.nodeType === 1) scan(node);
    }
    if (anchors.size) scheduleSweep();
  }

  function load(stored) {
    const wasOn = cfg.liEnabled;
    Object.assign(cfg, stored);
    applyClasses();
    // Nothing is scanned while the extension is off, so catch up.
    if (!wasOn) rescan();
  }

  // Everything starts at document_start; none of it waits for the DOM.
  applyClasses();
  new MutationObserver(onMutations)
    .observe(document.documentElement, { childList: true, subtree: true });
  setInterval(checkNav, 400);

  chrome.storage.local.get({ liEnabled: true, liBlockFeed: false, liUnlockUntil: 0 }, load);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const next = {};
    for (const key of Object.keys(cfg)) if (changes[key]) next[key] = changes[key].newValue;
    load(next);
  });
})();
