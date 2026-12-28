const $ = id => document.getElementById(id);

// Always settles: a delivery error or a missing reply becomes an { ok:false }
// result with a reason, instead of a promise that never resolves (which left
// the buttons disabled with nothing on screen).
function send(payload) {
  return new Promise(resolve => {
    const timer = setTimeout(() =>
      resolve({ ok: false, error: 'No response from the extension. Try again.' }), 8000);
    chrome.runtime.sendMessage(payload, res => {
      clearTimeout(timer);
      const err = chrome.runtime.lastError;
      if (err) resolve({ ok: false, error: err.message });
      else resolve(res || { ok: false, error: 'Empty response from the extension.' });
    });
  });
}

function openPage(page) {
  chrome.tabs.create({ url: chrome.runtime.getURL(page) });
  window.close();
}

// The line under a switch, with an optional link at the end.
function setNote(id, text = '', link) {
  const note = $(id + 'Note');
  note.textContent = text;
  note.hidden = !text;
  note.classList.remove('locked');
  if (!link) return;
  const a = document.createElement('a');
  a.href = '#';
  a.textContent = link.text;
  a.addEventListener('click', e => { e.preventDefault(); link.onClick(); });
  note.append(' ', a);
}

/* ---------- the inline code prompt under a switch ---------- */

// The popup never decides anything: it sends the code and shows what the
// background answered. The switch stays on until a code is accepted.
const prompts = [];
function setupPrompt(id) {
  const root = $(id + 'Prompt');
  const input = root.querySelector('input');
  const msg = root.querySelector('.off-msg');
  const cancel = root.querySelector('[data-cancel]');
  const submits = [...root.querySelectorAll('[data-type]')];

  const reset = () => { input.value = ''; msg.textContent = ''; };
  const hide = () => { root.hidden = true; reset(); };
  const setBusy = busy => [cancel, ...submits].forEach(b => { b.disabled = busy; });

  input.addEventListener('input', () => {
    input.value = input.value.replace(/\D/g, '');
    msg.textContent = '';
  });
  // Enter takes the first choice: for LinkedIn's feed, the 10-minute one.
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') submits[0].click();
    if (e.key === 'Escape') { e.preventDefault(); hide(); }
  });
  cancel.addEventListener('click', hide);

  for (const btn of submits) {
    btn.addEventListener('click', async () => {
      if (input.value.length !== 6) {
        msg.textContent = 'Enter all six digits.';
        input.focus();
        return;
      }
      setBusy(true);
      const res = await send({ type: btn.dataset.type, enabled: false, code: input.value });
      setBusy(false);
      if (res.ok) {
        hide();
        render();
        return;
      }
      reset();
      msg.textContent = res.error;
      input.focus();
    });
  }

  const prompt = {
    hide,
    show() {
      prompts.forEach(p => p.hide()); // one code box at a time
      root.hidden = false;
      input.focus();
    },
  };
  prompts.push(prompt);
  return prompt;
}

/* ---------- switches ---------- */

let hasSecret = false;

function setupEnabledSwitch(id, type) {
  const el = $(id);
  const prompt = setupPrompt(id);
  el.addEventListener('change', async () => {
    setNote(id);
    const enabled = el.checked;
    if (!enabled && hasSecret) {
      el.checked = true;
      prompt.show();
      return;
    }
    prompt.hide();
    const res = await send({ type, enabled });
    await render();
    // With no authenticator it just turns off. Say why, so it doesn't look
    // like the code requirement is broken.
    if (!res.ok) setNote(id, res.error);
    else if (!enabled) setNote(id, 'Turned off. Set up an authenticator to require a code for this.');
  });
}

function setupBlockSwitch(id, type) {
  const el = $(id);
  const prompt = setupPrompt(id);
  el.addEventListener('change', async () => {
    if (!el.checked) {
      el.checked = true;
      prompt.show();
      return;
    }
    prompt.hide();
    const res = await send({ type });
    await render();
    if (!res.ok) setNote(id, res.error);
  });
}

setupEnabledSwitch('enabled', 'setEnabled');
setupBlockSwitch('blockEnabled', 'enable');
setupEnabledSwitch('liEnabled', 'liSetEnabled');
setupBlockSwitch('liBlockFeed', 'liBlock');

// Grayscale is cosmetic and stays a free, direct write.
chrome.storage.sync.get({ grayscale: true }, cfg => {
  $('grayscale').checked = cfg.grayscale;
});
$('grayscale').addEventListener('change', () =>
  chrome.storage.sync.set({ grayscale: $('grayscale').checked }));

$('setupLink').addEventListener('click', e => {
  e.preventDefault();
  openPage('setup.html');
});

/* ---------- showing the state ---------- */

function renderBlock(id, s, { on, openText, link }) {
  $(id).checked = on;
  $(id).disabled = !s.hasSecret;
  const sub = $(id + 'Sub');
  if (!s.hasSecret) {
    sub.textContent = 'Needs an authenticator first';
    setNote(id);
  } else if (!on) {
    sub.textContent = openText;
    setNote(id);
  } else if (s.unlocked) {
    const min = Math.max(0, Math.ceil((s.unlockUntil - Date.now()) / 60000));
    sub.textContent = 'Temporarily open';
    setNote(id, `Open for ${min} more min, then it re-locks.`, link.unlocked);
    $(id + 'Note').classList.add('locked');
  } else {
    sub.textContent = 'Blocked';
    setNote(id, link.locked ? 'A code is needed to get back in.' : '', link.locked);
  }
}

async function render() {
  const [ig, li] = await Promise.all([send({ type: 'status' }), send({ type: 'liStatus' })]);

  if (ig.ok) {
    hasSecret = ig.hasSecret;
    $('setupLink').textContent = hasSecret ? 'Replace authenticator' : 'Set up authenticator →';
    $('enabled').checked = ig.enabled;
    renderBlock('blockEnabled', ig, {
      on: ig.blockEnabled,
      openText: 'Instagram opens normally',
      link: { locked: { text: 'Enter code →', onClick: () => openPage('blocked.html') } },
    });
  } else $('blockEnabledSub').textContent = 'Unavailable';

  if (li.ok) {
    $('liEnabled').checked = li.enabled;
    renderBlock('liBlockFeed', li, {
      on: li.blockFeed,
      openText: 'The feed shows normally',
      link: { unlocked: { text: 'Lock now', onClick: async () => { await send({ type: 'liBlock' }); render(); } } },
    });
  } else $('liBlockFeedSub').textContent = 'Unavailable';
}

render();
