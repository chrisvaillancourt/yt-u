import { bookmarklet } from './bookmarklet.js';

const code = document.querySelector('#code');
const copy = document.querySelector('#copy');
const status = document.querySelector('#copy-status');

code.value = bookmarklet(new URL('yt-u.js', location.href).href);
copy.disabled = false;

copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(code.value);
    status.textContent = 'Copied. Now do step 2.';
  } catch {
    code.focus();
    code.select();
    status.textContent = 'Couldn’t copy automatically. The code is selected: tap Copy.';
  }
});
