// routes/returns.js - returns after delivery, and the admin's "Returns and complaints" page.
//
// The steps of a return (return_requests.status):
//   requested  the customer asked (from the tracking link, or their account page through requestReturn below): some
//              items of ONE delivered shop's part, with how many of each and a reason, inside the shop's return window
//              (delivered time + the shop's return days; a shop with "no returns" takes none)
//   accepted   the shop said yes: the customer sends the items back          | declined: the shop said no, with a reason
//   received   the shop has the items (and may put them back in stock). The refund happens now:
//                paid online      -> refunded through the payment provider (payments.refundReturn), then "refunded"
//                cash on delivery -> recorded as due; the admin pays the customer and presses Mark paid -> "refunded"
//   refunded   the money went back. The ledger books the return reversal once (routes/commissions.js explains it).
// The refund is the returned items at the prices copied into the order. Shipping and gift wrap are not refunded.
// Never more than what was paid: a part's returns together are at most its items total, and a payment's refunds
// together at most the payment. Never twice: return_refunds.return_request_id is UNIQUE.
const express = require('express');
const { db, nowIso } = require('../db');
const { formatMoney, commissionFor } = require('../money');
const auth = require('../auth');
const mail = require('../mail');
const payments = require('../payments');
const { bookReturnReversal } = require('./commissions');
const { notifySeller } = require('../notifications');

const router = express.Router();
const { HttpError } = auth;
const DAY = 86400000;
const OPEN_STATUSES = ['requested', 'accepted', 'received'];
const RETURN_WORDS = {
  requested: 'Waiting for the shop',
  accepted: 'Accepted: send the items back',
  declined: 'Declined by the shop',
  received: 'Items received, refund on its way',
  refunded: 'Refunded',
};

// ---------- The customer ----------

// Customer (with the tracking link): ask to return items of one delivered part.
// Body: { items: [{ order_item_id, quantity }], reason }.
router.post('/api/track/:token/parts/:partId/returns', async (req, res) => {
  const token = req.params.token;
  const order = typeof token === 'string' && /^[a-f0-9]{64}$/.test(token)
    ? await db.get('SELECT id FROM customer_orders WHERE tracking_token = ?', token) : null;
  if (!order) throw new HttpError(404, 'Order not found. Open the link from your order email again.');
  const result = await requestReturn(order.id, req.params.partId, req.body || {});
  res.status(201).json(result);
});

// Makes a return request for one part of one customer order. The caller has already proved the customer owns
// customerOrderId (the tracking token, or a signed-in customer's own order: the accounts team calls this too).
// Returns { ok, id, refund_amount, message }, or throws a plain message.
async function requestReturn(customerOrderId, partIdText, body) {
  const partId = readRowId(String(partIdText));
  const part = partId ? await db.get(`
    SELECT seller_orders.*, sellers.return_days, customer_orders.payment_method FROM seller_orders
    JOIN sellers ON sellers.id = seller_orders.seller_id JOIN customer_orders ON customer_orders.id = seller_orders.customer_order_id
    WHERE seller_orders.id = ? AND seller_orders.customer_order_id = ?`, partId, customerOrderId) : null;
  if (!part) throw new HttpError(404, 'That part of the order does not exist. Reload this page and try again.');
  const windowNow = await returnWindow(part);
  if (!windowNow.open) throw new HttpError(400, windowNow.why);
  const reason = auth.cleanText(body.reason).replace(/\s+/g, ' ');
  if (!reason || reason.length > 500) throw new HttpError(400, 'Please say why you are returning it (at most 500 characters).');
  const wanted = readWantedItems(body.items);

  const id = await db.tx(async () => {
    await db.lock('return_part', part.id); // one return of this part at a time, so the counts below stay true
    const returnable = await returnableItems(part.id);
    let amount = 0;
    const lines = [];
    for (const [orderItemId, quantity] of wanted) {
      const item = returnable.find((i) => i.id === orderItemId);
      if (!item) throw new HttpError(400, 'One of those items is not in this part of the order.');
      if (quantity > item.can_return) {
        throw new HttpError(400, item.can_return === 0
          ? `${item.name} was already returned.`
          : `You can return at most ${item.can_return} of ${item.name}.`);
      }
      lines.push({ orderItemId, quantity, amount: item.unit_price * quantity });
      amount += item.unit_price * quantity;
    }
    const commissionLeft = part.commission - (await db.get(`SELECT COALESCE(SUM(commission_reversed), 0) AS n FROM return_requests
      WHERE seller_order_id = ? AND status <> 'declined'`, part.id)).n;
    const commissionBack = Math.min(commissionFor(amount, part.commission_bps), Math.max(commissionLeft, 0));
    let requestId;
    try {
      requestId = Number((await db.run(`
        INSERT INTO return_requests (seller_order_id, seller_id, status, reason, refund_amount, commission_reversed, refund_method, created_at)
        VALUES (?, ?, 'requested', ?, ?, ?, ?, ?)`, part.id, part.seller_id, reason, amount, commissionBack, part.payment_method, nowIso())).lastInsertRowid);
    } catch (err) {
      if (err.code === 'UNIQUE_VIOLATION') throw new HttpError(409, 'There is already a return in progress for this part. Wait for it to finish.');
      throw err;
    }
    for (const line of lines) {
      await db.run('INSERT INTO return_items (return_request_id, order_item_id, quantity, amount) VALUES (?, ?, ?, ?)',
        requestId, line.orderItemId, line.quantity, line.amount);
    }
    return requestId;
  });
  await mail.sendReturnRequested(id);
  const request = await db.get('SELECT refund_amount FROM return_requests WHERE id = ?', id);
  return {
    ok: true, id, refund_amount: request.refund_amount,
    message: `Your return request was sent to the shop. If they accept it and get the items back, you get ${formatMoney(request.refund_amount)} back.`,
  };
}

// The items the customer wants to return: a list of { order_item_id, quantity } (quantity 1 to 20, at least one item,
// each item once). Returns [[orderItemId, quantity], ...].
function readWantedItems(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) throw new HttpError(400, 'Please choose at least one item to return.');
  const wanted = new Map();
  for (const item of items) {
    const orderItemId = readRowId(String((item || {}).order_item_id ?? ''));
    const quantity = Number((item || {}).quantity);
    if (!orderItemId) throw new HttpError(400, 'One of those items is not in this part of the order.');
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) throw new HttpError(400, 'Each quantity must be a whole number from 1 to 20.');
    if (wanted.has(orderItemId)) throw new HttpError(400, 'Please list each item once.');
    wanted.set(orderItemId, quantity);
  }
  return wanted;
}

// Whether this part can still be returned: { open, why, until }. It must be delivered, the shop must take returns, and
// today must be inside the shop's return window (counted from the time it was delivered).
async function returnWindow(part) {
  if (part.status !== 'delivered') return { open: false, why: 'Items can be returned once this part is delivered.', until: null };
  if (!part.return_days) return { open: false, why: 'This shop does not take returns.', until: null };
  const delivered = await db.get("SELECT MIN(at) AS at FROM status_log WHERE seller_order_id = ? AND status = 'delivered'", part.id);
  const until = new Date(Date.parse(delivered.at) + part.return_days * DAY).toISOString();
  if (Date.parse(until) < Date.now()) return { open: false, why: `The ${part.return_days}-day return window for this part has closed.`, until };
  return { open: true, why: '', until };
}

// The items of one part, each with how many can still be returned (ordered - in returns that were not declined).
async function returnableItems(sellerOrderId) {
  const items = await db.all(`
    SELECT order_items.id, order_items.name, order_items.unit_price, order_items.quantity,
      COALESCE((SELECT SUM(return_items.quantity) FROM return_items JOIN return_requests ON return_requests.id = return_items.return_request_id
        WHERE return_items.order_item_id = order_items.id AND return_requests.status <> 'declined'), 0) AS returned
    FROM order_items WHERE order_items.seller_order_id = ? ORDER BY order_items.id`, sellerOrderId);
  return items.map((item) => ({ ...item, can_return: Math.max(item.quantity - item.returned, 0) }));
}

// What the tracking page (and the account page) shows about returns for one part:
// { can_return, why_not, until, items: [{ order_item_id, name, can_return }], requests: [...] }.
async function returnsForCustomer(part) {
  const row = await db.get(`SELECT seller_orders.id, seller_orders.status, sellers.return_days FROM seller_orders
    JOIN sellers ON sellers.id = seller_orders.seller_id WHERE seller_orders.id = ?`, part.id);
  const windowNow = await returnWindow(row);
  const items = (await returnableItems(row.id)).map((item) => ({ order_item_id: item.id, name: item.name, unit_price: item.unit_price, can_return: item.can_return }));
  const requests = [];
  for (const request of await db.all('SELECT * FROM return_requests WHERE seller_order_id = ? ORDER BY id', row.id)) {
    requests.push({
      id: request.id, status: request.status, words: RETURN_WORDS[request.status], reason: request.reason,
      decline_reason: request.decline_reason, refund_amount: request.refund_amount, refund_method: request.refund_method,
      created_at: request.created_at, refunded_at: request.refunded_at, items: await returnItemsOf(request.id),
    });
  }
  const busy = requests.some((r) => OPEN_STATUSES.includes(r.status));
  const anyLeft = items.some((item) => item.can_return > 0);
  return {
    can_return: windowNow.open && !busy && anyLeft,
    why_not: !windowNow.open ? windowNow.why : busy ? 'A return for this part is in progress.' : anyLeft ? '' : 'Every item of this part was returned.',
    until: windowNow.until,
    return_days: row.return_days,
    items,
    requests,
  };
}

// ---------- The seller ----------

// Seller: their OWN shop's returns. tab: open (requested, accepted, received) or done (declined, refunded).
router.get('/api/seller/returns', auth.requireSeller('active', 'suspended', 'pending', 'rejected'), async (req, res) => {
  const tab = req.query.tab === 'done' ? 'done' : 'open';
  const statuses = tab === 'open' ? OPEN_STATUSES : ['declined', 'refunded'];
  const rows = await db.all(`
    SELECT return_requests.*, customer_orders.code, customer_orders.customer_name FROM return_requests
    JOIN seller_orders ON seller_orders.id = return_requests.seller_order_id
    JOIN customer_orders ON customer_orders.id = seller_orders.customer_order_id
    WHERE return_requests.seller_id = ? AND return_requests.status IN (${statuses.map(() => '?').join(', ')})
    ORDER BY return_requests.id ${tab === 'open' ? 'ASC' : 'DESC'} LIMIT 200`, req.shop.id, ...statuses);
  const returns = [];
  for (const row of rows) returns.push(await returnView(row));
  const counts = { open: 0, done: 0 };
  for (const row of await db.all('SELECT status, COUNT(*) AS n FROM return_requests WHERE seller_id = ? GROUP BY status', req.shop.id)) {
    counts[OPEN_STATUSES.includes(row.status) ? 'open' : 'done'] += row.n;
  }
  res.json({ tab, counts, returns });
});

// Seller: accept, decline (reason) or mark received ({ restock: true } puts the items back in stock) one of their OWN
// shop's returns. Received makes the refund (online) or records it for the admin to pay (cash on delivery).
router.post('/api/seller/returns/:id/:action', auth.requireSeller('active', 'suspended'), async (req, res) => {
  const request = await findReturn(req.params.id);
  if (request.seller_id !== req.shop.id) throw new HttpError(403, 'This return belongs to another shop.');
  const body = req.body || {};
  if (req.params.action === 'accept') return res.json(await decide(request, 'accepted', null));
  if (req.params.action === 'decline') {
    const reason = auth.cleanText(body.reason).replace(/\s+/g, ' ');
    if (!reason || reason.length > 200) throw new HttpError(400, 'Please give a reason to decline (at most 200 characters). The customer sees it.');
    return res.json(await decide(request, 'declined', reason));
  }
  if (req.params.action === 'received') return res.json(await markReceived(request, body.restock === true));
  throw new HttpError(404, 'That action does not exist.');
});

// Accept or decline a requested return (only while it is still requested).
async function decide(request, status, declineReason) {
  if (request.status !== 'requested') throw new HttpError(400, `This return is already ${request.status}.`);
  const done = await db.run('UPDATE return_requests SET status = ?, decline_reason = ?, decided_at = ? WHERE id = ? AND status = ?',
    status, declineReason, nowIso(), request.id, 'requested');
  if (done.changes !== 1) throw new HttpError(409, 'This return just changed. Please look again.');
  await mail.sendReturnDecision(request.id);
  return { ok: true, message: status === 'accepted'
    ? 'Return accepted. Press "Items received" once they are back with you.'
    : 'Return declined. The customer sees your reason.' };
}

// The shop has the items back: received (and, when asked, the items go back in stock), then the refund.
async function markReceived(request, restock) {
  if (request.status !== 'accepted') {
    throw new HttpError(400, request.status === 'requested' ? 'Accept the return first.' : `This return is already ${request.status}.`);
  }
  await db.tx(async () => {
    const done = await db.run("UPDATE return_requests SET status = 'received', received_at = ?, restocked = ? WHERE id = ? AND status = 'accepted'",
      nowIso(), restock ? 1 : 0, request.id);
    if (done.changes !== 1) throw new HttpError(409, 'This return just changed. Please look again.');
    if (restock) await putReturnBackInStock(request);
  });
  const fresh = await findReturn(String(request.id));
  const outcome = await makeRefund(fresh);
  return { ok: true, message: `Marked received${restock ? ' and put back in stock' : ''}. ${outcome}` };
}

// Puts the returned items back in the shop's stock (in product id order, like checkout), with a stock history line.
async function putReturnBackInStock(request) {
  const items = await db.all(`SELECT order_items.product_id, return_items.quantity FROM return_items
    JOIN order_items ON order_items.id = return_items.order_item_id WHERE return_items.return_request_id = ? ORDER BY order_items.product_id`, request.id);
  for (const item of items) {
    await db.run('UPDATE products SET stock = stock + ? WHERE id = ?', item.quantity, item.product_id);
    await require('../stockLog').recordStockChange(item.product_id, item.quantity, 'return_restocked',
      { sellerOrderId: request.seller_order_id, byRole: 'seller' });
  }
}

// The refund of a received return. Online: through the provider now (a failure is shown to the admin, who can try
// again). Cash on delivery: recorded as due for the admin to pay. Returns words for the answer.
async function makeRefund(request) {
  if (request.refund_method === 'online') {
    try {
      await payments.refundReturn(request.id);
    } catch (err) {
      return `The refund did not go through (${err.message}) The admin can try again on Returns and complaints.`;
    }
    await finishRefund(request.id, true);
    return `${formatMoney(request.refund_amount)} was refunded to the customer.`;
  }
  await recordCashRefund(request);
  await mail.sendReturnRefund(request.id, false);
  return `The platform pays the customer ${formatMoney(request.refund_amount)} back and takes it from your balance (less the commission on it).`;
}

// Cash on delivery: the refund is recorded as due (once; never more than the part's items total in all).
async function recordCashRefund(request) {
  try {
    await db.tx(async () => {
      await db.lock('return_part', request.seller_order_id);
      const part = await db.get('SELECT items_total FROM seller_orders WHERE id = ?', request.seller_order_id);
      const before = (await db.get('SELECT COALESCE(SUM(amount), 0) AS n FROM return_refunds WHERE seller_order_id = ?', request.seller_order_id)).n;
      if (request.refund_amount > part.items_total - before) throw new HttpError(400, 'The refund would be bigger than what was paid for these items.');
      await db.run(`INSERT INTO return_refunds (return_request_id, seller_order_id, payment_id, method, amount, status, created_at)
        VALUES (?, ?, NULL, 'cod', ?, 'due', ?)`, request.id, request.seller_order_id, request.refund_amount, nowIso());
    });
  } catch (err) {
    if (err.code === 'UNIQUE_VIOLATION') return; // already recorded
    throw err;
  }
}

// The money went back: the return is refunded, the ledger books the reversal (once), the customer is emailed.
async function finishRefund(returnId, emailNow) {
  const done = await db.run("UPDATE return_requests SET status = 'refunded', refunded_at = ? WHERE id = ? AND status = 'received'", nowIso(), returnId);
  if (done.changes !== 1) return;
  await bookReturnReversal(returnId);
  if (emailNow) await mail.sendReturnRefund(returnId, true);
}

// ---------- The admin ----------

// Admin: try an online return refund again (after the provider failed).
router.post('/api/admin/returns/:id/refund', auth.requireRole('admin'), async (req, res) => {
  const request = await findReturn(req.params.id);
  await payments.refundReturn(request.id);
  await finishRefund(request.id, true);
  await require('../audit').logAudit(req, 'return.refund', `return ${request.id}, part ${request.seller_order_id}`, { amount: request.refund_amount });
  res.json({ ok: true, message: `${formatMoney(request.refund_amount)} was refunded to the customer.` });
});

// Admin: a cash-on-delivery return was paid back to the customer outside the app (a note says how, like a UPI reference).
router.post('/api/admin/returns/:id/mark-paid', auth.requireRole('admin'), async (req, res) => {
  const request = await findReturn(req.params.id);
  if (request.refund_method !== 'cod') throw new HttpError(400, 'This return was paid online: its refund goes through the payment provider.');
  if (request.status === 'refunded') throw new HttpError(400, 'This return was already refunded.');
  if (request.status !== 'received') throw new HttpError(400, 'The shop has not received the items yet.');
  const note = auth.cleanText((req.body || {}).note).replace(/\s+/g, ' ');
  if (!note || note.length > 100) throw new HttpError(400, 'Please say how it was paid, like a UPI reference (at most 100 characters).');
  const paid = await db.run("UPDATE return_refunds SET status = 'paid', paid_note = ?, paid_at = ? WHERE return_request_id = ? AND status = 'due'",
    note, nowIso(), request.id);
  if (paid.changes !== 1) throw new HttpError(409, 'This refund just changed. Please look again.');
  await finishRefund(request.id, true);
  await require('../audit').logAudit(req, 'return.cash_paid', `return ${request.id}, part ${request.seller_order_id}`, { amount: request.refund_amount, note });
  res.json({ ok: true, message: `Marked paid: ${formatMoney(request.refund_amount)} to the customer.` });
});

// Admin: "Returns and complaints" in one list: return requests, help requests and reported listings, each with its
// status in words. show: open (the default) or done. kind: all (the default), returns, help or reports.
router.get('/api/admin/complaints', auth.requireRole('admin'), async (req, res) => {
  const show = req.query.show === 'done' ? 'done' : 'open';
  const kind = ['returns', 'help', 'reports'].includes(req.query.kind) ? req.query.kind : 'all';
  const items = [];
  if (kind === 'all' || kind === 'returns') items.push(...await adminReturns(show));
  if (kind === 'all' || kind === 'help') items.push(...await adminHelp(show));
  if (kind === 'all' || kind === 'reports') items.push(...await adminReports(show));
  items.sort((a, b) => (show === 'open' ? a.created_at.localeCompare(b.created_at) : b.created_at.localeCompare(a.created_at)));
  res.json({ show, kind, counts: await complaintCounts(), items: items.slice(0, 300) });
});

// Return requests for the admin, each with its order, shop, items and refund.
async function adminReturns(show) {
  const statuses = show === 'open' ? OPEN_STATUSES : ['declined', 'refunded'];
  const rows = await db.all(`
    SELECT return_requests.*, customer_orders.code, customer_orders.customer_name, customer_orders.email, customer_orders.phone, sellers.shop_name
    FROM return_requests JOIN seller_orders ON seller_orders.id = return_requests.seller_order_id
    JOIN customer_orders ON customer_orders.id = seller_orders.customer_order_id JOIN sellers ON sellers.id = return_requests.seller_id
    WHERE return_requests.status IN (${statuses.map(() => '?').join(', ')}) ORDER BY return_requests.id DESC LIMIT 200`, ...statuses);
  const list = [];
  for (const row of rows) list.push({ kind: 'return', ...(await returnView(row)), shop_name: row.shop_name, email: row.email, phone: row.phone });
  return list;
}

// Help requests for the admin (they are answered on the Help requests page).
async function adminHelp(show) {
  const rows = await db.all(`
    SELECT help_requests.id, help_requests.message, help_requests.seller_reply, help_requests.status, help_requests.resolution,
           help_requests.created_at, customer_orders.code, customer_orders.customer_name, sellers.shop_name
    FROM help_requests JOIN seller_orders ON seller_orders.id = help_requests.seller_order_id
    JOIN customer_orders ON customer_orders.id = seller_orders.customer_order_id JOIN sellers ON sellers.id = seller_orders.seller_id
    WHERE help_requests.status = ? ORDER BY help_requests.id DESC LIMIT 200`, show === 'open' ? 'open' : 'resolved');
  return rows.map((row) => ({ kind: 'help', ...row, words: row.status === 'open' ? 'Open' : 'Resolved', link: '/admin/help.html' }));
}

// Reported listings for the admin (decided on the Reports page).
async function adminReports(show) {
  const rows = await db.all(`
    SELECT reports.id, reports.reason, reports.status, reports.created_at, products.name AS product_name, sellers.shop_name
    FROM reports JOIN products ON products.id = reports.product_id JOIN sellers ON sellers.id = products.seller_id
    WHERE ${show === 'open' ? "reports.status = 'open'" : "reports.status <> 'open'"} ORDER BY reports.id DESC LIMIT 200`);
  const words = { open: 'Open', hidden: 'Product hidden', dismissed: 'Dismissed' };
  return rows.map((row) => ({ kind: 'report', ...row, words: words[row.status], link: '/admin/reports.html' }));
}

// How many of each are open (the page's tabs and the dashboard).
async function complaintCounts() {
  const one = async (sql) => (await db.get(sql)).n;
  return {
    returns: await one(`SELECT COUNT(*) AS n FROM return_requests WHERE status IN ('requested', 'accepted', 'received')`),
    refunds_to_pay: await one("SELECT COUNT(*) AS n FROM return_refunds WHERE status = 'due' AND method = 'cod'"),
    help: await one("SELECT COUNT(*) AS n FROM help_requests WHERE status = 'open'"),
    reports: await one("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'"),
  };
}

// ---------- Helpers ----------

// One return for the seller or the admin: the order, the customer's name, items, reason, refund and its state.
async function returnView(row) {
  const refund = await db.get('SELECT method, amount, status, paid_note, paid_at FROM return_refunds WHERE return_request_id = ?', row.id);
  return {
    id: row.id, seller_order_id: row.seller_order_id, code: row.code, customer_name: row.customer_name,
    status: row.status, words: RETURN_WORDS[row.status], reason: row.reason, decline_reason: row.decline_reason,
    refund_amount: row.refund_amount, commission_reversed: row.commission_reversed,
    shop_gives_back: row.refund_amount - row.commission_reversed, refund_method: row.refund_method,
    restocked: row.restocked, created_at: row.created_at, decided_at: row.decided_at, received_at: row.received_at,
    refunded_at: row.refunded_at, items: await returnItemsOf(row.id), refund: refund || null,
    refund_failed: row.status === 'received' && row.refund_method === 'online' && !refund,
    cash_refund_due: Boolean(refund && refund.method === 'cod' && refund.status === 'due'),
  };
}

// The items of one return: name, how many, amount.
async function returnItemsOf(returnId) {
  return db.all(`SELECT order_items.name, return_items.order_item_id, return_items.quantity, return_items.amount FROM return_items
    JOIN order_items ON order_items.id = return_items.order_item_id WHERE return_items.return_request_id = ? ORDER BY return_items.id`, returnId);
}

// A return by its id, or 404.
async function findReturn(idText) {
  const id = readRowId(String(idText));
  const request = id ? await db.get('SELECT * FROM return_requests WHERE id = ?', id) : null;
  if (!request) throw new HttpError(404, 'That return does not exist.');
  return request;
}

// An id that can be a row (1 up to Postgres's INTEGER limit), or null.
function readRowId(text) {
  const id = auth.readId(text);
  return id && id <= 2147483647 ? id : null;
}

module.exports = router;
module.exports.requestReturn = requestReturn;
module.exports.returnsForCustomer = returnsForCustomer;
module.exports.RETURN_WORDS = RETURN_WORDS;
