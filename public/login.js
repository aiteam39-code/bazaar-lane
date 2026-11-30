// login.js - sends the email and password, then opens the right home page (admin, seller or customer account).

const loginForm = document.getElementById('login-form');
const loginMessage = document.getElementById('message');

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearMessage(loginMessage);
  const button = loginForm.querySelector('button[type=submit]');
  button.disabled = true;
  try {
    const result = await api('POST', '/api/login', {
      email: document.getElementById('email').value,
      password: document.getElementById('password').value,
    });
    try { sessionStorage.removeItem('bazaarWishlistSynced'); } catch (e) { /* ignored */ } // merge this browser's saved products next
    location.href = pageAfterLogin(result.redirect);
  } catch (error) {
    showMessage(loginMessage, error.message, 'error');
    document.getElementById('password').value = '';
    button.disabled = false;
  }
});

// Goes back to the page the person wanted (?next=...): for staff only inside their own area; for a customer any
// customer page of this site (never a staff page, never another website).
function pageAfterLogin(homePage) {
  const next = new URLSearchParams(location.search).get('next');
  if (!next) return homePage;
  if (homePage === '/account') {
    const ownSitePage = /^\/(?!\/)/.test(next) && !/^\/(admin|seller)(\/|$)/i.test(next) && !next.includes('\\');
    return ownSitePage ? next : homePage;
  }
  return next.startsWith(homePage) ? next : homePage;
}
