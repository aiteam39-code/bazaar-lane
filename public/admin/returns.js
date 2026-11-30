// admin/returns.js - "Returns and complaints": return requests, help requests and reported listings in one list, each
// with its status in words. A cash-on-delivery return the shop received gets "Mark refund paid" (with how it was paid);
// an online return whose refund failed gets "Try the refund again".
// Refreshes every 5 seconds, but never while someone is typing.

const complaintsMessage = document.getElementById('message');
const KINDS = { all: 'All', returns: 'Returns', help: 'Help requests', reports: 'Reported listings' };
let kind = 'all';
let show = 'open';

// Loads the list for the chosen kind and open/finished, and draws the tabs.
async function loadComplaints() {
  try {
    const data = await api('GET', `/api/admin/complaints?kind=${kind}&show=${show}`);
    clearLoadProblem(complaintsMessage);
    if (!dataChanged('complaints', data)) return;
    const c = data.counts;
    document.getElementById('counts').textContent = `Open: ${c.returns} returns (${c.refunds_to_pay} cash refunds to pay), ${c.help} help requests, ${c.reports} reports.`;
    document.getElementById('kinds').replaceChildren(...Object.keys(KINDS).map((key) => tabButton(KINDS[key], key === kind, () => { kind = key; })));
    document.getElementById('shows').replaceChildren(
      tabButton('Open', show === 'open', () => { show = 'open'; }),
      tabButton('Finished', show === 'done', () => { show = 'done'; }));
    document.getElementById('item-list').replaceChildren(...data.items.map(itemCard));
    document.getElementById('no-items').classList.toggle('hidden', data.items.length > 0);
  } catch (error) {
    if (!goToLoginIfNeeded(error)) showLoadProblem(complaintsMessage, error);
  }
}

// One tab button; pressing it changes the choice and loads again.
function tabButton(text, active, choose) {
  const element = make('button', active ? 'tab active' : 'tab', text);
  element.type = 'button';
  if (active) element.setAttribute('aria-current', 'page');
  element.addEventListener('click', () => { choose(); forgetDrawnData('complaints'); loadComplaints(); });
  return element;
}

// One item of the list, by its kind.
function itemCard(item) {
  if (item.kind === 'return') return returnCard(item);
  const card = make('article', 'card');
  const top = make('div', 'card-top');
  if (item.kind === 'help') {
    top.append(make('h2', '', `Help request · ${item.code} · ${item.shop_name}`), make('span', 'badge', item.words));
    card.append(top, make('p', 'small muted', `${item.customer_name} · ${formatDateTime(item.created_at)}`), make('p', 'description', item.message));
    if (item.seller_reply) card.append(make('p', 'small', 'Shop replied: ' + item.seller_reply));
    if (item.resolution) card.append(make('p', 'reason', 'Outcome: ' + item.resolution));
  } else {
    top.append(make('h2', '', `Reported listing · ${item.product_name} · ${item.shop_name}`), make('span', 'badge', item.words));
    card.append(top, make('p', 'small muted', formatDateTime(item.created_at)), make('p', 'description', item.reason));
  }
  const link = make('a', '', item.kind === 'help' ? 'Answer on Help requests' : 'Decide on Reports');
  link.href = item.link;
  card.append(link);
  return card;
}

// One return: order, shop, customer, state, items, reason, refund, and the admin's buttons when needed.
function returnCard(request) {
  const card = make('article', 'card');
  const top = make('div', 'card-top');
  top.append(make('h2', '', `Return · ${request.code} · ${request.shop_name}`), make('span', 'badge', request.words));
  card.append(top);
  card.append(make('p', 'small muted', `${request.customer_name} · ${request.phone} · ${request.email} · asked ${formatDateTime(request.created_at)} · ${request.refund_method === 'cod' ? 'cash on delivery' : 'paid online'}`));
  const items = make('ul', 'plain-list');
  for (const item of request.items) items.append(make('li', '', `${item.quantity} × ${item.name} = ${formatMoney(item.amount)}`));
  card.append(items, make('p', 'description', 'Reason: ' + request.reason));
  card.append(make('p', 'small', `Refund ${formatMoney(request.refund_amount)} = the shop gives back ${formatMoney(request.shop_gives_back)} + the platform gives back its commission ${formatMoney(request.commission_reversed)}.`));
  if (request.decline_reason) card.append(make('p', 'reason', 'The shop declined: ' + request.decline_reason));
  if (request.refund && request.refund.status === 'paid') {
    card.append(make('p', 'small', `Refunded ${formatDateTime(request.refund.paid_at)}${request.refund.paid_note ? ' · ' + request.refund.paid_note : ''}.`));
  }
  const note = make('div', 'message');
  if (request.cash_refund_due) card.append(markPaidForm(request, note));
  if (request.refund_failed) {
    const retry = make('button', 'secondary', 'Try the refund again');
    retry.type = 'button';
    retry.addEventListener('click', () => send(`/api/admin/returns/${request.id}/refund`, {}, note));
    card.append(make('p', 'reason', 'The online refund did not go through.'), retry);
  }
  card.append(note);
  return card;
}

// Cash on delivery: the admin pays the customer outside the app, then records how (like a UPI reference).
function markPaidForm(request, note) {
  const form = make('form', 'inline-form');
  const label = make('label', '', `How did you pay ${formatMoney(request.refund_amount)} back? (like a UPI reference)`);
  const input = make('input');
  input.id = 'paid-note-' + request.id;
  input.maxLength = 100;
  label.htmlFor = input.id;
  const button = make('button', 'secondary', 'Mark refund paid');
  button.type = 'submit';
  form.append(label, input, button);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    send(`/api/admin/returns/${request.id}/mark-paid`, { note: input.value }, note);
  });
  return form;
}

// Sends one admin action, then shows the answer and loads again.
async function send(address, body, note) {
  try {
    const answer = await api('POST', address, body);
    showMessage(complaintsMessage, answer.message, 'ok');
    forgetDrawnData('complaints');
    loadComplaints();
  } catch (error) {
    showMessage(note, error.message, 'error');
  }
}

refreshEvery5Seconds(loadComplaints);
