// admin/orders.js - the admin's Orders page: search orders (code, customer name, email, phone, shop), the platform's
// revenue, and every customer order, newest first, with each shop's part and its commission breakdown
// (status, products, shipping, commission, payment) and who changed what, when. Cancel (with a reason, the kit's
// ConfirmButton; stock back and a refund) for placed, accepted or packed parts, and Mark delivered for shipped ones.
// It refreshes every 5 seconds, and is only drawn again when something changed.

const ordersMessage = document.getElementById('message');

const PAYMENT_WORDS = { cod: 'Cash on delivery', online: 'Online' };
const PAID_WORDS = { unpaid: 'Not paid yet', paid: 'Paid', refunded: 'Refunded' };
const BY_WORDS = { system: 'the system', customer: 'the customer', seller: 'the shop', admin: 'the admin' };

let orderQuery = '';

// The search in the form as address text, like "q=BZ-1001&shop=2".
function readOrderSearch() {
  const params = new URLSearchParams();
  const words = document.getElementById('order-words').value.trim();
  const shopBox = document.getElementById('order-shop');
  const shop = shopBox.value || shopBox.dataset.wanted || '';
  if (words) params.set('q', words);
  if (shop) params.set('shop', shop);
  return params.toString();
}

// Loads the orders for the current search (newest first) with the platform's revenue, and draws them.
async function loadOrders() {
  const asked = orderQuery;
  try {
    const data = await api('GET', '/api/admin/insights/orders?' + asked);
    if (asked !== orderQuery) return; // a newer search started meanwhile
    clearLoadProblem(ordersMessage);
    if (!dataChanged('admin-orders', data)) return;
    fillShopChoices(data.shops);
    showRevenue(data.totals_all, data.totals_found);
    const n = data.found;
    document.getElementById('counts').textContent = `${n} order${n === 1 ? '' : 's'}${asked ? ' found' : ''}`;
    document.getElementById('order-list').replaceChildren(...data.orders.map(orderCard));
    document.getElementById('no-orders').classList.toggle('hidden', data.orders.length > 0);
    document.getElementById('more-orders').classList.toggle('hidden', !data.more);
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    forgetDrawnData('admin-orders');
    showLoadProblem(ordersMessage, error);
  }
}

// The shop choices, keeping the one chosen.
function fillShopChoices(shops) {
  const select = document.getElementById('order-shop');
  const chosen = select.value || select.dataset.wanted || '';
  delete select.dataset.wanted;
  select.replaceChildren(new Option('All shops', ''), ...shops.map((shop) => new Option(shop.shop_name, String(shop.id))));
  select.value = shops.some((shop) => String(shop.id) === chosen) ? chosen : '';
}

// The revenue tiles: for all orders, and (when searching) for the orders found.
function showRevenue(all, found) {
  const tiles = [
    ['Revenue (all orders)', all.platform_revenue],
    ['Commission earned', all.commission_earned],
    ['Given back on returns', all.commission_reversed],
    ['Commission waiting', all.commission_waiting],
    ['Delivered sales', all.delivered_sales],
    ['Refunded to customers', all.refunded],
  ];
  if (found) tiles.unshift(['Revenue (orders found)', found.platform_revenue]);
  document.getElementById('revenue').replaceChildren(...tiles.map(([label, paise]) => {
    const tile = make('div', 'tile');
    tile.append(make('p', 'tile-label', label), make('p', 'tile-value', formatMoney(paise)));
    return tile;
  }));
  document.getElementById('revenue-note').textContent = all.reversals_tracked
    ? `From ${all.delivered_parts} delivered part${all.delivered_parts === 1 ? '' : 's'}.`
    : `From ${all.delivered_parts} delivered part${all.delivered_parts === 1 ? '' : 's'}. No returns are recorded yet, so nothing was given back.`;
}

// One customer order: code, time, payment, total, the customer's details, and one box per shop's part.
function orderCard(order) {
  const card = make('article', 'card');
  const top = make('div', 'card-top');
  top.append(make('h2', '', order.code), make('strong', 'row-price', formatMoney(order.grand_total)));
  card.append(top);
  card.append(make('p', 'muted', `${formatDateTime(order.created_at)} · ${PAYMENT_WORDS[order.payment_method] || order.payment_method}`
    + ` · items ${formatMoney(order.items_total)} + shipping ${formatMoney(order.shipping_total)}`));
  card.append(make('p', '', `${order.customer_name} · ${order.phone} · ${order.email}`));
  card.append(make('p', 'small', `The platform keeps ${formatMoney(order.platform_keeps)} from this order (commission on delivered parts).`));
  card.append(make('p', 'muted description', order.address));
  card.append(...order.parts.map(partBox));
  return card;
}

// One shop's part: shop, status, products, shipping, commission, payment, reason, and what happened when.
function partBox(part) {
  const box = make('section', 'order-part admin-part');
  const top = make('div', 'card-top');
  top.append(make('h3', '', part.shop_name), orderStatusBadge(part.status));
  box.append(top);
  for (const item of part.items) {
    box.append(make('p', 'small', `${item.quantity} × ${item.name} (${formatMoney(item.unit_price)} each) = ${formatMoney(item.line_total)}`));
  }
  box.append(commissionBreakdown(part));
  if (part.reason) box.append(make('p', 'reason', 'Reason: ' + part.reason));
  if (part.courier) box.append(make('p', 'small', `Courier ${part.courier}, tracking number ${part.tracking_number}`));
  const history = make('ol', 'history');
  for (const step of part.history) {
    history.append(make('li', 'small', `${ORDER_STATUS_WORDS[step.status] || step.status} by ${BY_WORDS[step.by_role] || step.by_role} - ${formatDateTime(step.at)}`));
  }
  box.append(history);
  box.append(adminActions(part, box));
  return box;
}

// How this part's money splits: what the customer pays, the commission (rate x items, copied when it was placed),
// what the shop gets, refunds and returns, and what the platform keeps (only once delivered).
function commissionBreakdown(part) {
  const table = make('table', 'split breakdown');
  table.append(make('caption', 'visually-hidden', 'Money for the part from ' + part.shop_name));
  const rows = [
    ['Items', formatMoney(part.items_total)],
    ['Shipping', part.shipping === 0 ? 'Free' : formatMoney(part.shipping)],
  ];
  if (part.gift_wrap) rows.push(['Gift wrap', formatMoney(part.gift_wrap)]);
  rows.push(
    ['Customer pays for this part', formatMoney(part.total)],
    [`Commission: ${part.commission_bps / 100}% of the items`, formatMoney(part.commission)],
    ['The shop gets (total - commission)', ['rejected', 'cancelled'].includes(part.status) ? formatMoney(0) + ' (not sold)' : formatMoney(part.shop_share)],
    ['Payment', PAID_WORDS[part.payment_status] || part.payment_status],
  );
  if (part.refunded) rows.push(['Refunded to the customer', formatMoney(part.refunded)]);
  if (part.commission_reversed) rows.push(['Commission given back on a return', formatMoney(part.commission_reversed)]);
  rows.push(['The platform keeps', part.status === 'delivered' ? formatMoney(part.platform_keeps) : formatMoney(0) + ' (not delivered)']);
  const body = make('tbody');
  for (const [label, value] of rows) {
    const row = make('tr');
    const head = make('th', '', label);
    head.scope = 'row';
    row.append(head, make('td', '', value));
    body.append(row);
  }
  table.append(body);
  const scroll = make('div', 'table-scroll');
  scroll.append(table);
  return scroll;
}

// Cancel (reason first, then "Cancel this part?") and Mark delivered.
function adminActions(part, box) {
  const row = make('div', 'actions');
  const note = make('div', 'message');
  if (['placed', 'accepted', 'packed'].includes(part.status)) {
    const label = make('label', 'visually-hidden', 'Reason for cancelling the part from ' + part.shop_name);
    const reason = make('input');
    reason.id = 'cancel-reason-' + part.id;
    label.htmlFor = reason.id;
    reason.maxLength = 200;
    reason.placeholder = 'Reason to cancel (the customer sees it)';
    reason.addEventListener('input', () => { if (reason.value) reason.dataset.busy = 'yes'; else delete reason.dataset.busy; });
    const confirm = make('span');
    mountKit(confirm, IK.ConfirmButton, {
      label: 'Cancel this part', confirmLabel: 'Cancel this part?', hint: 'Press again to cancel this part and refund it if it was paid',
      onConfirm: () => adminMove(`/api/admin/orders/${part.id}/cancel`, { reason: reason.value }, note),
    });
    row.append(label, reason, confirm);
  }
  if (part.status === 'shipped' || part.status === 'out_for_delivery') {
    const deliver = make('button', 'secondary', 'Mark delivered');
    deliver.type = 'button';
    deliver.addEventListener('click', () => adminMove(`/api/admin/orders/${part.id}/deliver`, {}, note));
    row.append(deliver);
  }
  const wrap = make('div');
  wrap.append(row, note);
  return wrap;
}

// Sends one admin move (cancel or deliver), then shows the answer and draws the list again.
async function adminMove(address, body, note) {
  try {
    const answer = await api('POST', address, body);
    showMessage(ordersMessage, answer.message, 'ok');
    forgetDrawnData('admin-orders');
    await loadOrders();
  } catch (error) {
    showMessage(note, error.message, 'error');
  }
}

// Search: Enter, the Search button, or choosing a shop. The search stays in the address (the Customers page links here).
document.getElementById('order-search').addEventListener('submit', (event) => {
  event.preventDefault();
  useOrderSearch();
});
document.getElementById('order-shop').addEventListener('change', useOrderSearch);
document.getElementById('order-clear').addEventListener('click', () => {
  document.getElementById('order-words').value = '';
  document.getElementById('order-shop').value = '';
  useOrderSearch();
});

// Reads the form, keeps it in the address and loads the orders.
function useOrderSearch() {
  orderQuery = readOrderSearch();
  history.replaceState(null, '', location.pathname + (orderQuery ? '?' + orderQuery : ''));
  forgetDrawnData('admin-orders');
  loadOrders();
}

// The search from the address (when the page opens).
(function readOrderSearchFromAddress() {
  const params = new URLSearchParams(location.search);
  document.getElementById('order-words').value = params.get('q') || '';
  document.getElementById('order-shop').dataset.wanted = params.get('shop') || '';
  orderQuery = readOrderSearch();
}());

refreshEvery5Seconds(loadOrders);
