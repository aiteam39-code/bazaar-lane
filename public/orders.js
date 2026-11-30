// orders.js - "My orders": the orders placed in this browser (remembered after checkout), newest first,
// each with a link to its private tracking page and a badge that says where it stands (Paid, Waiting for payment,
// Payment failed, Cancelled, Delivered, In progress). The badge is always a word; a cancelled or failed order is greyed.

// Shows one card per remembered order, or "No orders on this device yet", then asks the server for each order's state.
async function showMyOrders() {
  const orders = rememberedOrders();
  const cards = orders.map(myOrderCard);
  document.getElementById('order-list').replaceChildren(...cards);
  document.getElementById('no-orders').classList.toggle('hidden', orders.length > 0);
  if (orders.length === 0) return;
  try {
    const answer = await api('POST', '/api/orders/status', { tokens: orders.map((order) => order.token) });
    answer.orders.forEach((state, place) => showOrderState(cards[place], state));
  } catch (error) {
    cards.forEach((card) => showOrderState(card, null));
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
