// orders.js - "My orders": the orders placed in this browser (remembered after checkout) and, for a logged-in
// customer, the orders kept in their account, newest first,
// each with a link to its private tracking page and a badge that says where it stands (Paid, Waiting for payment,
// Payment failed, Cancelled, Delivered, In progress). The badge is always a word; a cancelled or failed order is greyed.

// Shows one card per order, or "No orders yet", then asks the server for each order's state (20 at a time).
async function showMyOrders() {
  const orders = await ordersToShow();
  const cards = orders.map(myOrderCard);
  document.getElementById('order-list').replaceChildren(...cards);
  document.getElementById('no-orders').classList.toggle('hidden', orders.length > 0);
  for (let start = 0; start < orders.length; start += 20) {
    const part = orders.slice(start, start + 20);
    try {
      const answer = await api('POST', '/api/orders/status', { tokens: part.map((order) => order.token) });
      answer.orders.forEach((state, place) => showOrderState(cards[start + place], state));
    } catch (error) {
      cards.slice(start, start + 20).forEach((card) => showOrderState(card, null));
    }
  }
}

// The orders placed in this browser and, for a logged-in customer, the ones kept in their account (this browser's
// orders are kept in the account too), each once, newest first.
async function ordersToShow() {
  const remembered = rememberedOrders();
  if (!customerLoggedIn()) return remembered;
  try {
    if (remembered.length > 0) await api('POST', '/api/account/orders/keep', { tokens: remembered.map((order) => order.token) });
    const account = (await api('GET', '/api/account/orders')).orders;
    document.getElementById('orders-intro').textContent = 'The orders in your account and the ones placed in this browser. Each one opens its private tracking page.';
    const byToken = new Map([...remembered, ...account].map((order) => [order.token, order]));
    return [...byToken.values()].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  } catch (error) {
    if (error.status === 401 || error.status === 403) forgetCustomerHint();
    return remembered;
  }
}

// One order: its code, its status badge (filled in once the server answers), when it was placed, its total,
// and "Track this order".
function myOrderCard(order) {
  const card = make('article', 'card my-order');
  const top = make('div', 'card-top');
  const title = make('h2', '', `Order ${order.code}`);
  const badge = make('span', 'badge my-order-badge', 'Checking...');
  title.append(' ', badge);
  top.append(title);
  if (Number.isSafeInteger(order.total)) top.append(make('strong', 'price', formatMoney(order.total)));
  card.append(top);
  if (order.at) card.append(make('p', 'muted', 'Placed ' + formatDateTime(order.at)));
  const link = make('a', 'button', 'Track this order');
  link.href = '/track/' + order.token;
  link.setAttribute('aria-label', `Track order ${order.code}`);
  card.append(link);
  return card;
}

// Puts the server's word on the badge (or "Status not available"), and greys a cancelled or failed order.
function showOrderState(card, state) {
  const badge = card.querySelector('.my-order-badge');
  badge.textContent = state ? state.words : 'Status not available';
  badge.className = 'badge my-order-badge order-state-' + (state ? state.state : 'unknown');
  card.classList.toggle('is-stopped', Boolean(state) && (state.state === 'cancelled' || state.state === 'failed'));
}

showMyOrders();
