// register.js - "Create an account": sends the name, email, password and optional phone. The server checks
// everything and answers with every problem at once (shown under each box). Then the guest wishlist joins the new
// account and the account page (or the page the customer came from) opens.

const registerForm = document.getElementById('register-form');
const registerMessage = document.getElementById('message');
const REGISTER_FIELDS = ['name', 'email', 'password', 'phone']; // the server's names are the boxes' ids

registerForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearMessage(registerMessage);
  showFieldProblems({});
  const button = registerForm.querySelector('button[type=submit]');
  button.disabled = true;
  const body = {};
  for (const name of REGISTER_FIELDS) body[name] = document.getElementById(name).value;
  try {
    const response = await fetch('/api/account/register', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      showMessage(registerMessage, data.error || 'Something went wrong. Please try again.', 'error');
      showFieldProblems(data.fields || {});
      button.disabled = false;
      return;
    }
    await mergeWishlistIntoAccount().catch(() => {});
    const next = new URLSearchParams(location.search).get('next');
    location.href = next && /^\/(?![/\\])/.test(next) && !/^\/(admin|seller)(\/|$)/i.test(next) ? next : data.redirect;
  } catch (error) {
    showMessage(registerMessage, `Cannot reach ${siteName()} right now. Check your connection and try again.`, 'error');
    button.disabled = false;
  }
});

// Shows each problem under its own box (and marks the box), and moves the focus to the first wrong box.
function showFieldProblems(problems) {
  let first = null;
  for (const name of REGISTER_FIELDS) {
    const box = document.getElementById(name);
    const text = problems[name] || '';
    document.getElementById(name + '-error').textContent = text;
    if (text) {
      box.setAttribute('aria-invalid', 'true');
      if (!first) first = box;
    } else {
      box.removeAttribute('aria-invalid');
    }
  }
  if (first) first.focus();
}
