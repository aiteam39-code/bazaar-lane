// account.js - "Your account": the customer's name and email, a link to their orders, their saved products (the
// wishlist kept in the account) and Log out. Not logged in as a customer: a short note with Log in and Create account.

// Shows the account, or the "log in" note when the server says this is not a customer login.
async function showAccount() {
  try {
    const me = await api('GET', '/api/account');
    document.getElementById('account-name').textContent = me.name;
    document.getElementById('account-email').textContent = me.email;
    document.getElementById('orders-link').textContent = me.order_count === 1 ? 'Your orders (1)' : `Your orders (${me.order_count})`;
    document.getElementById('account-details').classList.remove('hidden');
    document.getElementById('saved-section').classList.remove('hidden');
    await showSavedProducts();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      forgetCustomerHint();
      document.getElementById('logged-out').classList.remove('hidden');
    } else {
      showMessage(document.getElementById('message'), error.message, 'error');
    }
  }
}

// The saved products as product cards (heart, Quick add); a sold-out one says so. Merges this browser's saved ones first.
async function showSavedProducts() {
  await api('POST', '/api/account/wishlist/merge', { ids: readWishlist() });
  const answer = await api('GET', '/api/account/wishlist');
  writeWishlist(answer.ids);
  document.getElementById('saved-products').replaceChildren(...answer.products.map(productCard));
  document.getElementById('saved-empty').classList.toggle('hidden', answer.products.length > 0);
}

// Log out also forgets the saved products kept in this browser, so the next person on this device does not see them.
document.querySelectorAll('[data-logout]').forEach((button) => {
  button.addEventListener('click', () => writeWishlist([]));
});

showAccount();
