// login.js - sends the email and password, then opens the right home page: the admin's, the seller's, or (for a
// customer) the account page or the page they came from. A customer's guest wishlist joins their account first.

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
    if (result.role === 'customer') {
      await mergeWishlistIntoAccount().catch(() => {}); // the account still opens if this fails
    } else {
      setSignedInHint(false); // a seller or the admin is not a customer on this browser
    }
    location.href = pageAfterLogin(result.role, result.redirect);
  } catch (error) {
    showMessage(loginMessage, error.message, 'error');
    document.getElementById('password').value = '';
    button.disabled = false;
  }
});

// Goes back to the page the person wanted (?next=...), but only if it is one they may open: staff stay inside their
// own area; a customer may go back to any shop page on this site, never to a seller or admin page.
function pageAfterLogin(role, homePage) {
  const next = new URLSearchParams(location.search).get('next');
  if (!next) return homePage;
  if (role === 'customer') return isShopPage(next) ? next : homePage;
  return next.startsWith(homePage) ? next : homePage;
}

// True for an address on this site (starts with one "/") outside the seller and admin areas.
function isShopPage(address) {
  if (!/^\/(?![/\\])/.test(address)) return false;
  return !/^\/(admin|seller)(\/|$)/i.test(address);
}
