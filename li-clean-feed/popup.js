const enabledEl = document.getElementById('enabled');
const blockEl = document.getElementById('blockFeed');
const blockSub = document.getElementById('blockFeedSub');
const noteEl = document.getElementById('note');
const linkEl = document.getElementById('link');

let status = null;

// Always settles: a delivery error or a missing reply becomes an { ok:false }
// result with a reason, instead of a promise that never resolves.
function send(payload) {
  return new Promise(resolve => {
    const timer = setTimeout(() =>
      resolve({ ok: false, error: 'No response from the extension. Try again.' }), 8000);
    chrome.runtime.sendMessage(payload, res => {
      clearTimeout(timer);
      const err = chrome.runtime.lastError;
      resolve(err ? { ok: false, error: err.message }
        : res || { ok: false, error: 'Empty response from the extension.' });
    });
  });
}

function setLink(text, onClick) {
  linkEl.textContent = text;
  linkEl.onclick = e => { e.preventDefault(); onClick(); };
}

function openSetup() {
  chrome.tabs.create({ url: chrome.runtime.getURL('setup.html') });
  window.close();
}

async function render(message) {
  const s = await send({ type: 'liStatus' });
  if (!s.ok) {
    noteEl.textContent = s.error;
    return;
  }
  status = s;
  enabledEl.checked = s.enabled;
  blockEl.checked = s.blockFeed;
  blockEl.disabled = !s.hasSecret;

  if (!s.hasSecret) {
    blockSub.textContent = 'Needs an authenticator first';
    noteEl.textContent = '';
    setLink('Set up authenticator →', openSetup);
  } else if (s.unlocked) {
    const min = Math.ceil((s.unlockUntil - Date.now()) / 60000);
    blockSub.textContent = 'Temporarily open';
    noteEl.textContent = `Open for ${min} more min, then it re-locks.`;
    setLink('Lock now', async () => { await send({ type: 'liBlock' }); render(); });
  } else {
    blockSub.textContent = s.blockFeed ? 'Blocked' : 'The feed shows normally';
    noteEl.textContent = 'Turning things on is instant. Turning them off needs a code.';
    setLink('Replace authenticator', openSetup);
  }
  if (message) noteEl.textContent = message;
}

// The inline code prompt under a switch. The popup never decides anything:
// it sends the code and shows what the background answered.
function setupPrompt(name) {
  const root = document.getElementById(name + 'Prompt');
  const input = root.querySelector('input');
  const msg = root.querySelector('.off-msg');
  const cancel = root.querySelector('[data-cancel]');
  const submits = [...root.querySelectorAll('[data-type]')];

  const reset = () => { input.value = ''; msg.textContent = ''; };
  const hide = () => { root.hidden = true; reset(); };

  input.addEventListener('input', () => {
    input.value = input.value.replace(/\D/g, '');
    msg.textContent = '';
  });
  // Enter takes the first choice: for the feed, the 10-minute one.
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
      submits.forEach(b => { b.disabled = true; });
      const res = await send({ type: btn.dataset.type, enabled: false, code: input.value });
      submits.forEach(b => { b.disabled = false; });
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

  return { hide, show() { root.hidden = false; reset(); input.focus(); } };
}

const enabledPrompt = setupPrompt('enabled');
const blockPrompt = setupPrompt('blockFeed');

enabledEl.addEventListener('change', async () => {
  if (!enabledEl.checked && status && status.hasSecret) {
    enabledEl.checked = true; // holds on until a code clears it
    blockPrompt.hide();
    enabledPrompt.show();
    return;
  }
  enabledPrompt.hide();
  const enabled = enabledEl.checked;
  const res = await send({ type: 'liSetEnabled', enabled });
  render(!res.ok ? res.error
    : enabled ? '' : 'Turned off. Set up an authenticator to require a code for this.');
});

blockEl.addEventListener('change', async () => {
  if (!blockEl.checked) {
    blockEl.checked = true;
    enabledPrompt.hide();
    blockPrompt.show();
    return;
  }
  const res = await send({ type: 'liBlock' });
  render(res.ok ? '' : res.error);
});

render();
