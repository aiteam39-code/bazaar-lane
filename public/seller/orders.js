// seller/orders.js - the seller's own orders, in tabs: New (Accept or Reject with a reason), To pack (Packed, then
// Shipped with the courier and tracking number), Shipped (Out for delivery, then Delivered), Done, and Returns
// (Accept or Decline with a reason, then Items received, which makes the refund). Each order has a Money breakdown. Cash on delivery orders also get
// Mark cash collected. Each order shows the customer's name, phone and address, the products, the totals, the "Ship by" date
// (in red with the word LATE when it has passed) and any help request, with one reply.
// The server checks every move again (only this shop's orders, only allowed steps).
// Refreshes every 5 seconds, but never while someone is typing; a new order shows a toast.

const TAB_WORDS = { new: 'New', to_pack: 'To pack', shipped: 'Shipped', done: 'Done', returns: 'Returns' };
const ordersMessage = document.getElementById('message');
let currentTab = new URLSearchParams(location.search).get('tab') || 'new';
let newCountSeen = null;
let returnsShow = 'open'; // the Returns tab shows returns in progress, or finished ones

async function loadOrders() {
  if (currentTab === 'returns') return loadReturns();
  try {
    const data = await api('GET', '/api/seller/orders?tab=' + encodeURIComponent(currentTab));
    clearLoadProblem(ordersMessage);
    announceNewOrders(data.counts.new);
    if (!dataChanged('seller-orders', data)) return;
    currentTab = data.tab;
    showTabs(data.counts);
    document.getElementById('order-list').replaceChildren(...data.orders.map(orderCard));
    document.getElementById('no-orders').classList.toggle('hidden', data.orders.length > 0);
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    if (error.status === 403 && /waiting for approval/i.test(error.message)) return showWaitingState();
    showLoadProblem(ordersMessage, error);
  }
}

// A pending shop has no orders yet: a friendly empty state with what to do meanwhile (not an error).
function showWaitingState() {
  clearLoadProblem(ordersMessage);
  document.getElementById('tabs').replaceChildren();
  document.getElementById('order-list').replaceChildren();
  document.getElementById('no-orders').classList.add('hidden');
  document.getElementById('waiting-state').classList.remove('hidden');
}

// A toast when more new orders arrived since the last look, and the badge on the Orders link.
function announceNewOrders(count) {
  setNavBadge('/seller/orders.html', count, 'new orders');
  if (newCountSeen !== null && count > newCountSeen) {
    showToast({ title: 'New order', body: `You have ${count} new order${count === 1 ? '' : 's'} to accept.`, tone: 'success',
      action: { label: 'View', onClick: () => switchTab('new') } });
  }
  newCountSeen = count;
}

function showTabs(counts) {
  document.getElementById('tabs').replaceChildren(...Object.keys(TAB_WORDS).map((tab) => {
    const button = make('button', tab === currentTab ? 'tab active' : 'tab', TAB_WORDS[tab]);
    button.type = 'button';
    if (tab === currentTab) button.setAttribute('aria-current', 'page');
    if (counts[tab] && tab !== 'done') button.append(make('span', 'count', String(counts[tab])));
    button.addEventListener('click', () => switchTab(tab));
    return button;
  }));
}

function switchTab(tab) {
  currentTab = tab;
  history.replaceState(null, '', '?tab=' + tab);
  forgetDrawnData('seller-orders');
  loadOrders();
}

// One order: code, status, Ship by (LATE), payment, customer, products, totals, history, help, and its buttons.
function orderCard(order) {
  const card = make('article', 'card order-card');
  const top = make('div', 'card-top');
  top.append(make('h2', '', order.code), orderStatusBadge(order.status));
  card.append(top);
  if (['placed', 'accepted', 'packed'].includes(order.status)) {
    const shipBy = make('p', order.late ? 'late-line' : 'small', `${order.late ? 'LATE · ' : ''}Ship by ${formatDateTime(order.ship_by)}`);
    card.append(shipBy);
  }
  card.append(make('p', 'small', paymentLine(order)));
  card.append(make('p', '', `${order.customer_name} · ${order.phone}`), make('p', 'small description', order.address));
  const items = make('ul', 'plain-list');
  for (const item of order.items) items.append(make('li', '', `${item.quantity} × ${item.name} (${formatMoney(item.unit_price)} each) = ${formatMoney(item.line_total)}`));
  card.append(items);
  if (order.gift_wrap || order.gift_message) {
    const gift = make('div', 'gift-note');
    gift.append(make('strong', '', order.gift_wrap ? `Gift wrap: yes (${formatMoney(order.gift_wrap)})` : 'Gift wrap: no'));
    if (order.gift_message) gift.append(make('p', 'gift-message', `Gift message to print: "${order.gift_message}"`));
    card.append(gift);
  }
  const wrapText = order.gift_wrap ? ` + gift wrap ${formatMoney(order.gift_wrap)}` : '';
  card.append(make('p', 'small', `Items ${formatMoney(order.items_total)} + shipping ${formatMoney(order.shipping)}${wrapText} = ${formatMoney(order.total)} · commission ${order.commission_bps / 100}% = ${formatMoney(order.commission)}`));
  if (order.reason) card.append(make('p', 'reason', 'Reason: ' + order.reason));
  if (order.courier) card.append(make('p', 'small', `Sent with ${order.courier}, tracking number ${order.tracking_number}`));
  if (order.help) card.append(helpBox(order));
  if (!['rejected', 'cancelled'].includes(order.status)) card.append(breakdownBox(`/api/seller/orders/${order.id}/breakdown`));
  card.append(cardMessage(order.id));
  card.append(actionRow(order, card));
  return card;
}

function paymentLine(order) {
  if (order.payment_method === 'cod') return order.payment_status === 'paid' ? 'Cash on delivery · cash collected' : 'Cash on delivery · collect the cash on delivery';
  return order.payment_status === 'refunded' ? 'Paid online · refunded' : 'Paid online';
}

// The buttons for the order's status.
function actionRow(order, card) {
  const row = make('div', 'actions');
  if (order.status === 'placed') {
    row.append(button('Accept', '', () => move(order, 'accept')));
    row.append(button('Reject', 'secondary', () => askReason(order, card)));
  }
  if (order.status === 'accepted') row.append(button('Mark packed', '', () => move(order, 'pack')));
  if (order.status === 'packed') row.append(button('Mark shipped', '', () => askShipping(order, card)));
  if (order.status === 'shipped') {
    row.append(button('Out for delivery', '', () => move(order, 'out-for-delivery')));
    row.append(button('Mark delivered', 'secondary', () => move(order, 'deliver')));
  }
  if (order.status === 'out_for_delivery') row.append(button('Mark delivered', '', () => move(order, 'deliver')));
  if (order.payment_method === 'cod' && order.payment_status === 'unpaid' && ['shipped', 'out_for_delivery', 'delivered'].includes(order.status)) {
    row.append(button('Mark cash collected', 'secondary', () => move(order, 'cash-collected')));
  }
  return row;
}

// Reject: a reason box, then the kit's ConfirmButton ("Reject order?").
function askReason(order, card) {
  const form = make('div', 'inline-form');
  form.dataset.busy = 'yes'; // the 5-second refresh waits
  const label = make('label', '', 'Why are you rejecting it? The customer sees this.');
  const box = make('textarea');
  box.id = 'reason-' + order.id;
  label.htmlFor = box.id;
  box.maxLength = 200;
  box.rows = 2;
  const confirm = make('span');
  mountKit(confirm, IK.ConfirmButton, {
    label: 'Reject', confirmLabel: 'Reject order?', hint: 'Press again to reject this order',
    onConfirm: () => move(order, 'reject', { reason: box.value }),
  });
  const keep = button('Keep it', 'link-button', () => { forgetDrawnData('seller-orders'); loadOrders(); });
  form.append(label, box, confirm, keep);
  card.append(form);
  box.focus();
}

// Shipped: the courier name and tracking number are both needed.
function askShipping(order, card) {
  const form = make('form', 'inline-form');
  form.dataset.busy = 'yes';
  const courier = field('Courier name', 'courier-' + order.id);
  const tracking = field('Tracking number', 'tracking-' + order.id);
  const send = make('button', '', 'Mark shipped');
  send.type = 'submit';
  form.append(courier.wrap, tracking.wrap, send);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    move(order, 'ship', { courier: courier.input.value, tracking_number: tracking.input.value });
  });
  card.append(form);
  courier.input.focus();
}

// The help request on this order: the customer's message, the reply (one) and the admin's outcome.
function helpBox(order) {
  const box = make('div', 'reason');
  box.append(make('strong', '', order.help.status === 'open' ? 'Help request (open)' : 'Help request (resolved)'));
  box.append(make('p', 'description', order.help.message));
  if (order.help.seller_reply) box.append(make('p', '', 'Your reply: ' + order.help.seller_reply));
  if (order.help.resolution) box.append(make('p', '', 'Outcome: ' + order.help.resolution));
  if (order.help.status === 'open' && !order.help.seller_reply) {
    const reply = make('textarea');
    reply.maxLength = 2000;
    reply.rows = 2;
    reply.id = 'reply-' + order.id;
    const label = make('label', '', 'Your reply (one reply; the customer and the admin see it)');
    label.htmlFor = reply.id;
    box.append(label, reply, button('Send reply', 'secondary', () => move(order, 'help-reply', { reply: reply.value })));
  }
  return box;
}

// Sends one button press to the server, then shows the answer in the card and draws the list again.
async function move(order, action, details = {}) {
  try {
    const answer = await api('POST', `/api/seller/orders/${order.id}/${action}`, details);
    showMessage(ordersMessage, answer.message, 'ok');
    forgetDrawnData('seller-orders');
    await loadOrders();
  } catch (error) {
    const box = document.querySelector(`[data-card-message="${order.id}"]`);
    showMessage(box || ordersMessage, error.message, 'error');
  }
}

function button(text, style, onClick) {
  const element = make('button', style, text);
  element.type = 'button';
  element.addEventListener('click', onClick);
  return element;
}

function field(labelText, id) {
  const wrap = make('div', 'field');
  const label = make('label', '', labelText);
  const input = make('input');
  input.id = id;
  input.maxLength = 60;
  label.htmlFor = id;
  wrap.append(label, input);
  return { wrap, input };
}

function cardMessage(id) {
  const box = make('div', 'message');
  box.dataset.cardMessage = String(id);
  return box;
}

// ---------- Returns ----------

// The Returns tab: this shop's returns (in progress, or finished), each with its buttons. The other tabs keep their counts.
async function loadReturns() {
  try {
    const [data, orders] = await Promise.all([
      api('GET', '/api/seller/returns?tab=' + returnsShow),
      api('GET', '/api/seller/orders?tab=new'),
    ]);
    clearLoadProblem(ordersMessage);
    announceNewOrders(orders.counts.new);
    if (!dataChanged('seller-orders', { data, counts: orders.counts })) return;
    showTabs({ ...orders.counts, returns: data.counts.open });
    const toggle = button(returnsShow === 'open' ? `Show finished returns (${data.counts.done})` : 'Show returns in progress', 'link-button', () => {
      returnsShow = returnsShow === 'open' ? 'done' : 'open';
      forgetDrawnData('seller-orders');
      loadReturns();
    });
    document.getElementById('order-list').replaceChildren(toggle, ...data.returns.map(returnCard));
    document.getElementById('no-orders').classList.toggle('hidden', data.returns.length > 0);
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    showLoadProblem(ordersMessage, error);
  }
}

// One return: order, customer, its state in words, the items, the reason, the refund and what it means for the
// shop's balance, and the buttons for its step.
function returnCard(request) {
  const card = make('article', 'card order-card');
  const top = make('div', 'card-top');
  top.append(make('h2', '', `Return for ${request.code}`), make('span', 'badge status-return-' + request.status, request.words));
  card.append(top);
  card.append(make('p', 'small', `${request.customer_name} · asked ${formatDateTime(request.created_at)} · ${request.refund_method === 'cod' ? 'cash on delivery order' : 'paid online'}`));
  const items = make('ul', 'plain-list');
  for (const item of request.items) items.append(make('li', '', `${item.quantity} × ${item.name} = ${formatMoney(item.amount)}`));
  card.append(items);
  card.append(make('p', 'description', 'Reason: ' + request.reason));
  card.append(make('p', 'small', `Refund to the customer: ${formatMoney(request.refund_amount)}. From your balance: ${formatMoney(request.shop_gives_back)} `
    + `(the items ${formatMoney(request.refund_amount)} less the commission ${formatMoney(request.commission_reversed)}, which we give back).`));
  if (request.decline_reason) card.append(make('p', 'reason', 'You declined: ' + request.decline_reason));
  if (request.cash_refund_due) card.append(make('p', 'small', 'Waiting for the admin to pay the customer back.'));
  if (request.refund_failed) card.append(make('p', 'reason', 'The refund did not go through yet. The admin will try again.'));
  if (request.restocked) card.append(make('p', 'small', 'The items went back in stock.'));
  card.append(cardMessage('return-' + request.id));
  const row = make('div', 'actions');
  if (request.status === 'requested') {
    row.append(button('Accept return', '', () => returnAction(request, 'accept')));
    row.append(button('Decline', 'secondary', () => askDeclineReason(request, card)));
  }
  if (request.status === 'accepted') {
    const restockLabel = make('label', 'choice');
    const restock = make('input');
    restock.type = 'checkbox';
    restock.checked = true;
    restockLabel.append(restock, document.createTextNode(' Put the items back in stock'));
    row.append(restockLabel, button('Items received', '', () => returnAction(request, 'received', { restock: restock.checked })));
  }
  card.append(row);
  return card;
}

// Decline: a reason box, then the kit's ConfirmButton.
function askDeclineReason(request, card) {
  const form = make('div', 'inline-form');
  form.dataset.busy = 'yes';
  const label = make('label', '', 'Why are you declining it? The customer sees this.');
  const box = make('textarea');
  box.id = 'decline-' + request.id;
  label.htmlFor = box.id;
  box.maxLength = 200;
  box.rows = 2;
  const confirm = make('span');
  mountKit(confirm, IK.ConfirmButton, {
    label: 'Decline', confirmLabel: 'Decline return?', hint: 'Press again to decline this return',
    onConfirm: () => returnAction(request, 'decline', { reason: box.value }),
  });
  const keep = button('Keep it open', 'link-button', () => { forgetDrawnData('seller-orders'); loadOrders(); });
  form.append(label, box, confirm, keep);
  card.append(form);
  box.focus();
}

// Sends one return button press to the server, then shows the answer and draws the list again.
async function returnAction(request, action, details = {}) {
  try {
    const answer = await api('POST', `/api/seller/returns/${request.id}/${action}`, details);
    showMessage(ordersMessage, answer.message, 'ok');
    forgetDrawnData('seller-orders');
    await loadOrders();
  } catch (error) {
    const box = document.querySelector(`[data-card-message="return-${request.id}"]`);
    showMessage(box || ordersMessage, error.message, 'error');
  }
}

// ---------- Money breakdown ----------

// "Money breakdown": opens to show the order's money step by step (asked from the server when opened).
function breakdownBox(address) {
  const details = make('details', 'breakdown-box');
  details.append(make('summary', '', 'Money breakdown'));
  const body = make('div', 'breakdown-body');
  details.append(body);
  details.addEventListener('toggle', async () => {
    if (!details.open) return delete details.dataset.busy;
    details.dataset.busy = 'yes'; // the 5-second refresh waits while it is open
    try {
      showBreakdown(body, await api('GET', address));
    } catch (error) {
      body.replaceChildren(make('p', 'message error', error.message));
    }
  });
  return details;
}

// Draws one breakdown: items, shipping, gift wrap, total, commission and how it was worked out, the shop's share,
// returns and the result.
function showBreakdown(body, b) {
  const line = (label, value) => {
    const row = make('div', 'total-row');
    row.append(make('span', '', label), make('span', '', value));
    return row;
  };
  const rows = [line('Items', formatMoney(b.items_total)), line('Shipping', formatMoney(b.shipping))];
  if (b.gift_wrap) rows.push(line('Gift wrap', formatMoney(b.gift_wrap)));
  rows.push(line('Order total', formatMoney(b.part_total)));
  rows.push(line(`Commission (${b.commission_bps / 100}%, copied when the order was placed)`, '-' + formatMoney(b.commission)));
  rows.push(make('p', 'small muted', b.commission_formula));
  rows.push(line('Your share', formatMoney(b.shop_share)));
  for (const r of b.returns) {
    if (r.status === 'refunded') rows.push(line(`Return ${r.id}: items ${formatMoney(r.refund_amount)} less commission given back ${formatMoney(r.commission_reversed)}`, '-' + formatMoney(r.shop_gives_back)));
  }
  rows.push(line('You get from this order', formatMoney(b.result.shop_net)));
  rows.push(make('p', 'small muted', b.words));
  body.replaceChildren(...rows);
}

refreshEvery5Seconds(loadOrders);
