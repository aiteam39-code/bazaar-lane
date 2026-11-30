// account.js - "Your account": the orders placed while signed in (each with its status and tracking link), the
// wishlist saved to the account (Move to bag, Remove), the customer's name and phone, the saved delivery address
// and Log out. A visitor is asked to sign in (and sees the wishlist saved in this browser); a seller or the admin is
// told this page is for customers. Everything people typed goes on the page with textContent.

// Loads the account, or shows the right card when nobody (or a seller or the admin) is signed in.
async function loadAccount() {
  let me;
  try {
    // First the question that never fails (so a visitor's browser logs no error), then the details.
    const status = await api('GET', '/api/account/status');
    if (status.staff) return document.getElementById('staff-note').classList.remove('hidden');
    if (!status.signed_in) return showSignedOut();
    me = await api('GET', '/api/account');
  } catch (error) {
    if (error.status === 401) return showSignedOut();
    if (error.status === 403) return document.getElementById('staff-note').classList.remove('hidden');
    return showMessage(document.getElementById('page-message'), error.message, 'error');
  }
  setSignedInHint(true);
  document.getElementById('signed-in').classList.remove('hidden');
  document.getElementById('greeting').textContent = `Signed in as ${me.name || me.email}.`;
  showDetails(me);
  await Promise.all([loadOrders(), loadWishlist()]);
}

// ---------- Not signed in ----------

// "Sign in to see your account", and the wishlist saved in this browser (if any).
async function showSignedOut() {
  setSignedInHint(false);
  document.getElementById('signed-out').classList.remove('hidden');
  const ids = readWishlist();
  if (ids.length === 0) return;
  try {
    const answer = await api('POST', '/api/wishlist/products', { product_ids: ids });
    if (answer.products.length === 0) return;
    document.getElementById('guest-wishlist-list').replaceChildren(...answer.products.map(wishlistCard));
    document.getElementById('guest-wishlist').classList.remove('hidden');
  } catch (error) {
    // the sign-in card is enough
  }
}

// ---------- Orders ----------

// Lists the account's orders, newest first, then asks the server for each order's state in words.
async function loadOrders() {
  const { orders } = await api('GET', '/api/account/orders');
  const cards = orders.map(accountOrderCard);
  document.getElementById('order-list').replaceChildren(...cards);
  document.getElementById('no-orders').classList.toggle('hidden', orders.length > 0);
  for (let start = 0; start < orders.length; start += 20) { // the server answers 20 at a time
    const batch = orders.slice(start, start + 20);
    try {
      const answer = await api('POST', '/api/orders/status', { tokens: batch.map((order) => order.token) });
      answer.orders.forEach((state, place) => showOrderWords(cards[start + place], state));
    } catch (error) {
      batch.forEach((order, place) => showOrderWords(cards[start + place], null));
    }
  }
}

// One order: code and state, when it was placed, the total, each shop's part (status in words and its items) and
// "Track this order".
function accountOrderCard(order) {
  const card = make('article', 'card my-order');
  const top = make('div', 'card-top');
  const title = make('h3', '', `Order ${order.code}`);
  title.append(' ', make('span', 'badge my-order-badge', 'Checking...'));
  top.append(title, make('strong', 'price', formatMoney(order.grand_total)));
  card.append(top);
  const how = order.payment_method === 'cod' ? 'Cash on delivery' : 'Online payment';
  card.append(make('p', 'muted small', `Placed ${formatDateTime(order.created_at)} · ${how}`));
  const parts = make('ul', 'account-parts');
  for (const part of order.parts) {
    const item = make('li');
    const line = make('p', 'account-part-shop');
    line.append(make('strong', '', part.shop_name), ' ', orderStatusBadge(part.status));
    item.append(line, make('p', 'small muted', part.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')));
    parts.append(item);
  }
  card.append(parts);
  const link = make('a', 'button secondary', 'Track this order');
  link.href = order.tracking_url;
  link.setAttribute('aria-label', `Track order ${order.code}`);
  card.append(link);
  return card;
}

// Puts the order's state in words on its badge (always a word, never colour alone).
function showOrderWords(card, state) {
  const badge = card.querySelector('.my-order-badge');
  badge.textContent = state ? state.words : 'Status not available';
  badge.className = 'badge my-order-badge order-state-' + (state ? state.state : 'unknown');
}

// ---------- Wishlist ----------

// The account's wishlist, as cards with Move to bag and Remove. This browser's copy is brought up to date too.
async function loadWishlist() {
  const answer = await api('GET', '/api/account/wishlist');
  writeWishlist(answer.product_ids);
  drawWishlist(answer.products);
}

// Draws the cards (or "Nothing saved yet").
function drawWishlist(products) {
  document.getElementById('wishlist-list').replaceChildren(...products.map(wishlistCard));
  document.getElementById('no-wishlist').classList.toggle('hidden', products.length > 0);
}

// One saved product: photo, name (a link), "Shop · City", size, price, stock in words, Move to bag and Remove.
function wishlistCard(product) {
  const card = make('article', 'card wishlist-item');
  const picture = make('img', 'wishlist-photo');
  picture.src = product.photo_url || placeholderArt(product.id);
  picture.alt = product.name;
  picture.width = 80;
  picture.height = 100;
  picture.loading = 'lazy';
  const text = make('div', 'wishlist-text');
  const name = make('a', 'wishlist-name', product.name);
  name.href = product.url;
  text.append(name, make('p', 'small muted', vendorLine(product)));
  if (product.size_label) text.append(make('p', 'small muted', product.size_label));
  const stock = product.sold_out ? 'Sold out' : product.few_left ? `Only ${product.few_left} left` : 'In stock';
  text.append(make('p', 'small', `${formatMoney(product.price)} · ${stock}`));
  const buttons = make('div', 'wishlist-buttons');
  const move = make('button', '', product.sold_out ? 'Sold out' : 'Move to bag');
  move.type = 'button';
  move.disabled = product.sold_out;
  move.setAttribute('aria-label', `Move ${product.name} to bag`);
  move.addEventListener('click', () => moveToBag(product, card));
  const remove = make('button', 'secondary', 'Remove');
  remove.type = 'button';
  remove.setAttribute('aria-label', `Remove ${product.name} from wishlist`);
  remove.addEventListener('click', () => removeFromWishlist(product, card));
  buttons.append(move, remove);
  card.append(picture, text, buttons);
  return card;
}

// Puts one in the bag (the "Added to bag" toast), then takes it off the wishlist. If the bag is full, it stays saved.
async function moveToBag(product, card) {
  try {
    await addToBag(product);
  } catch (error) {
    return; // the toast already said why
  }
  removeFromWishlist(product, card);
}

// Takes a product off the wishlist (the account's and this browser's copy).
function removeFromWishlist(product, card) {
  setWishlisted(product.id, false);
  const list = card.parentElement;
  card.remove();
  if (list && list.id === 'wishlist-list') {
    document.getElementById('no-wishlist').classList.toggle('hidden', list.children.length > 0);
  }
}

// ---------- Details and address ----------

// Fills the details form and the saved address.
function showDetails(me) {
  document.getElementById('account-email').textContent = me.email;
  document.getElementById('name').value = me.name;
  document.getElementById('phone').value = me.phone;
  showSavedAddress(me.address);
}

// The saved address in two lines, or a note that one is saved at the next order.
function showSavedAddress(address) {
  const box = document.getElementById('saved-address');
  const remove = document.getElementById('remove-address');
  if (!address) {
    box.textContent = 'No address saved. The address of your next order is saved here, to fill in checkout for you.';
    remove.classList.add('hidden');
    return;
  }
  box.textContent = `${address.house}, ${address.street}\n${address.city}, ${address.state} ${address.pin}`;
  remove.classList.remove('hidden');
}

// Saves the name and phone.
document.getElementById('details-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const message = document.getElementById('details-message');
  clearMessage(message);
  for (const id of ['name', 'phone']) {
    document.getElementById(id + '-error').textContent = '';
    document.getElementById(id).removeAttribute('aria-invalid');
  }
  const body = { name: document.getElementById('name').value, phone: document.getElementById('phone').value };
  const response = await fetch('/api/account', {
    method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).catch(() => null);
  const data = response ? await response.json().catch(() => ({})) : {};
  if (response && response.ok) return showMessage(message, data.message, 'ok');
  showMessage(message, data.error || 'Something went wrong. Please try again.', 'error');
  for (const [id, text] of Object.entries(data.fields || {})) {
    document.getElementById(id + '-error').textContent = text;
    document.getElementById(id).setAttribute('aria-invalid', 'true');
  }
});

// Removes the saved address.
document.getElementById('remove-address').addEventListener('click', async () => {
  const message = document.getElementById('address-message');
  try {
    const answer = await api('DELETE', '/api/account/address');
    showSavedAddress(null);
    showMessage(message, answer.message, 'ok');
  } catch (error) {
    showMessage(message, error.message, 'error');
  }
});

// Logs out: the session ends and this browser forgets the account's wishlist.
document.getElementById('log-out').addEventListener('click', async () => {
  try {
    await api('POST', '/api/logout');
  } catch (error) {
    // the cookie is gone or the server is away: forget the account here anyway
  }
  forgetAccountOnThisBrowser();
  location.href = '/';
});

loadAccount();
