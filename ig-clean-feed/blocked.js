const codeEl = document.getElementById('code');
const unlockEl = document.getElementById('unlock');
const offEl = document.getElementById('off');
const msgEl = document.getElementById('msg');

function send(payload) {
  return new Promise(resolve => chrome.runtime.sendMessage(payload, resolve));
}

function say(text, isError) {
  msgEl.textContent = text;
  msgEl.classList.toggle('error', !!isError);
}

function setBusy(busy) {
  unlockEl.disabled = busy;
  offEl.disabled = busy;
}

async function submit(type) {
  const code = codeEl.value.replace(/\D/g, '');
  if (code.length !== 6) {
    say('Enter all six digits.', true);
    codeEl.focus();
    return;
  }

  setBusy(true);
  say('Checking…');
  const res = await send({ type, code });
  setBusy(false);

  if (!res || !res.ok) {
    say((res && res.error) || 'Something went wrong.', true);
    codeEl.value = '';
    codeEl.focus();
    return;
  }

  say(type === 'disable' ? 'Block turned off.' : 'Opening…');
  // Go to Instagram rather than history.back(): the blocked page replaced the
  // navigation, so back would return to whatever came before it.
  setTimeout(() => { window.location.href = 'https://www.instagram.com/'; }, 350);
}

unlockEl.addEventListener('click', () => submit('unlock'));
offEl.addEventListener('click', () => submit('disable'));

codeEl.addEventListener('input', () => {
  codeEl.value = codeEl.value.replace(/\D/g, '').slice(0, 6);
  if (msgEl.classList.contains('error')) say('');
});

codeEl.addEventListener('keydown', e => {
  if (e.key === 'Enter') submit('unlock');
});

// If there is no secret yet, a block page with no way through would be a trap.
(async () => {
  const status = await send({ type: 'status' });
  if (status && status.ok && !status.hasSecret) {
    say('No authenticator is set up. Open the extension popup to finish setup.', true);
    unlockEl.disabled = true;
    offEl.disabled = true;
  }
})();
