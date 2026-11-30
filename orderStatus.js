// orderStatus.js - the ONE place where the status of a seller order (one shop's part of an order) changes.
// Every route that changes a status calls changeStatus(). It checks the move is allowed and who may make it,
// refuses anything else with a clear message, and writes the new status, who made it and the time into status_log.
const { db, nowIso } = require('./db');
const { HttpError } = require('./auth');

// Every allowed move, as in CLAUDE.md, plus out_for_delivery (2026-11-30): shipped -> out_for_delivery (the shop),
// and delivered from shipped or out_for_delivery. A status only moves forward along this table: it never skips a step
// and never goes back. "who" can be:
//   system   - the server itself (payments, sector 4)
//   customer - the person with the tracking link of that order
//   seller   - ONLY the shop that owns that order
//   admin    - the admin
// "needs" lists what must be given with the move.
const MOVES = [
  { from: 'pending_payment', to: 'placed',    who: ['system'] },
  { from: 'pending_payment', to: 'cancelled', who: ['system'] },
  { from: 'placed',          to: 'accepted',  who: ['seller'] },
  { from: 'placed',          to: 'rejected',  who: ['seller'], needs: ['reason'] },
  { from: 'placed',          to: 'cancelled', who: ['customer', 'admin'] },
  { from: 'accepted',        to: 'packed',    who: ['seller'] },
  { from: 'accepted',        to: 'cancelled', who: ['admin'], needs: ['reason'] },
  { from: 'packed',          to: 'shipped',   who: ['seller'], needs: ['courier', 'tracking_number'] },
  { from: 'packed',          to: 'cancelled', who: ['admin'], needs: ['reason'] },
  { from: 'shipped',         to: 'out_for_delivery', who: ['seller'] },
  { from: 'shipped',         to: 'delivered', who: ['seller', 'admin'] },
  { from: 'out_for_delivery', to: 'delivered', who: ['seller', 'admin'] },
];

// The statuses, in plain words for messages.
const STATUS_WORDS = {
  pending_payment: 'waiting for payment',
  placed: 'placed',
  accepted: 'accepted',
  packed: 'packed',
  shipped: 'shipped',
  out_for_delivery: 'out for delivery',
  delivered: 'delivered',
  rejected: 'rejected',
  cancelled: 'cancelled',
};

const WHO_WORDS = { system: 'the system', customer: 'the customer', seller: 'the shop', admin: 'the admin' };

const ACTION_WORDS = {
  placed: 'place it',
  accepted: 'accept it',
  rejected: 'reject it',
  packed: 'mark it packed',
  shipped: 'mark it shipped',
  out_for_delivery: 'mark it out for delivery',
  delivered: 'mark it delivered',
  cancelled: 'cancel it',
};

// ---------- What the customer sees ----------

// The customer's words for each status (tracking page, emails, the account page). Staff pages keep the exact statuses.
const CUSTOMER_WORDS = {
  pending_payment: 'Waiting for payment',
  placed: 'Order confirmed',
  accepted: 'Processing',
  packed: 'Processing',
  shipped: 'Dispatched',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  rejected: 'Rejected by the shop',
  cancelled: 'Cancelled',
};

// The customer's tracker has 5 steps. Each status belongs to one of them (accepted and packed are both "Processing").
const CUSTOMER_STEPS = [
  { label: 'Order confirmed', statuses: ['placed'] },
  { label: 'Processing', statuses: ['accepted', 'packed'] },
  { label: 'Dispatched', statuses: ['shipped'] },
  { label: 'Out for delivery', statuses: ['out_for_delivery'] },
  { label: 'Delivered', statuses: ['delivered'] },
];

// The customer's words for one status.
function customerWords(status) {
  return CUSTOMER_WORDS[status] || status;
}

// The customer's tracker for one part: the 5 steps, each with the time it was first reached (or null), and which
// step the part is at now (-1 while waiting for payment, or for a rejected or cancelled part).
// history: the part's status_log lines, oldest first ({ status, at }).
function customerTracker(status, history) {
  const steps = CUSTOMER_STEPS.map((step) => {
    const first = history.find((line) => step.statuses.includes(line.status));
    return { label: step.label, at: first ? first.at : null };
  });
  const current = CUSTOMER_STEPS.findIndex((step) => step.statuses.includes(status));
  return { steps, current };
}

// ---------- A new order ----------

// The first status of a new seller order: Cash on delivery is placed straight away; online payment waits (sector 4).
function firstStatusFor(paymentMethod) {
  return paymentMethod === 'cod' ? 'placed' : 'pending_payment';
}

// Writes the first status of a brand-new seller order into status_log. Only checkout calls this, inside its transaction.
// The customer made it, by placing the order.
async function logFirstStatus(sellerOrderId, status) {
  if (status !== 'placed' && status !== 'pending_payment') throw new Error(`A new order cannot start as ${status}.`);
  await db.run('INSERT INTO status_log (seller_order_id, status, by_role, at) VALUES (?, ?, ?, ?)',
    sellerOrderId, status, 'customer', nowIso());
}

// ---------- Changing a status ----------

// Moves one seller order to newStatus.
//   who:     { role: 'system' | 'customer' | 'seller' | 'admin', sellerId (for a seller), customerOrderId (for a customer) }
//   details: { reason, courier, tracking_number } when the move needs them
// Returns the seller order as it is now. Throws an HttpError with a plain message when the move is not allowed.
// Everything happens in one transaction: the status, the status_log line and (for rejected or cancelled)
// putting the stock back all happen together, or not at all.
async function changeStatus(sellerOrderId, newStatus, who, details = {}) {
  return db.tx(() => changeStatusInOneGo(sellerOrderId, newStatus, who, details || {}));
}

// The work of changeStatus, inside its transaction.
async function changeStatusInOneGo(sellerOrderId, newStatus, who, details) {
  checkWho(who);
  if (!Object.hasOwn(STATUS_WORDS, String(newStatus))) throw new HttpError(400, 'That is not a status an order can have.');
  // One change at a time for this seller order (as SQLite's immediate transaction did): a second one waits, then reads
  // the new status and gets the clear message.
  const lockId = Number(sellerOrderId);
  if (Number.isSafeInteger(lockId) && lockId > 0 && lockId <= 2147483647) await db.lock('seller_order_status', lockId);
  const order = await findOrderFor(sellerOrderId, who);
  const move = findMove(order.status, newStatus);
  checkWhoMayMakeIt(move, who);
  const given = readWhatTheMoveNeeds(move, details, who);

  const now = nowIso();
  const result = await db.run(`
    UPDATE seller_orders
    SET status = ?, reason = COALESCE(?::text, reason), courier = COALESCE(?::text, courier),
        tracking_number = COALESCE(?::text, tracking_number), updated_at = ?
    WHERE id = ? AND status = ?`,
    newStatus, given.reason, given.courier, given.tracking_number, now, order.id, order.status);
  if (result.changes !== 1) throw new HttpError(409, 'This order just changed. Please look again.');
  await db.run('INSERT INTO status_log (seller_order_id, status, by_role, at) VALUES (?, ?, ?, ?)',
    order.id, newStatus, who.role, now);

  // A rejected or cancelled part gives its items back to the shop's stock. These statuses are final,
  // so this can only ever happen once for a seller order.
  if (newStatus === 'rejected' || newStatus === 'cancelled') await putStockBack(order.id, newStatus, who.role);
  return db.get('SELECT * FROM seller_orders WHERE id = ?', order.id);
}

// A mistake in the code (not in what a person did): stop loudly.
function checkWho(who) {
  if (!who || !Object.hasOwn(WHO_WORDS, who.role)) throw new Error('changeStatus needs who.role: system, customer, seller or admin.');
}

// Finds the seller order. A customer may only touch a part of their own order (else "does not exist"),
// and a seller only their own shop's part (else 403).
async function findOrderFor(sellerOrderId, who) {
  const id = Number(sellerOrderId);
  // ids beyond Postgres's INTEGER range cannot exist (and would be an error there), so they are simply "not found".
  const order = Number.isSafeInteger(id) && id > 0 && id <= 2147483647
    ? await db.get('SELECT * FROM seller_orders WHERE id = ?', id) : null;
  if (who.role === 'customer' && (!order || order.customer_order_id !== who.customerOrderId)) {
    throw new HttpError(404, 'That part of the order does not exist.');
  }
  if (!order) throw new HttpError(404, 'That order does not exist.');
  if (who.role === 'seller' && order.seller_id !== who.sellerId) throw new HttpError(403, 'This order belongs to another shop.');
  return order;
}

// The move from the current status to the new one, or a clear message saying why it is not allowed.
function findMove(current, next) {
  const move = MOVES.find((m) => m.from === current && m.to === next);
  if (move) return move;
  if (current === next) throw new HttpError(400, `This part of the order is already ${STATUS_WORDS[current]}.`);
  const nextSteps = MOVES.filter((m) => m.from === current).map((m) => STATUS_WORDS[m.to]);
  const hint = nextSteps.length > 0
    ? ` Next it can only become ${joinWithOr(nextSteps)}.`
    : ' It is finished, so it cannot change any more.';
  throw new HttpError(400, `This part of the order is ${STATUS_WORDS[current]}, so it cannot become ${STATUS_WORDS[next]}.${hint}`);
}

// 403 when this person may not make this move.
function checkWhoMayMakeIt(move, who) {
  if (move.who.includes(who.role)) return;
  const allowed = joinWithOr(move.who.map((role) => WHO_WORDS[role]));
  throw new HttpError(403, `Only ${allowed} can ${ACTION_WORDS[move.to]} now.`);
}

// The reason, courier or tracking number the move needs (trimmed, at most 200 / 60 / 60 characters).
// Anything a move does not need is ignored.
function readWhatTheMoveNeeds(move, details, who) {
  const needs = move.needs || [];
  const given = { reason: null, courier: null, tracking_number: null };
  if (needs.includes('reason')) {
    given.reason = cleanDetail(details.reason, 200, 'Please give a reason (at most 200 characters).');
  }
  if (needs.includes('courier')) {
    given.courier = cleanDetail(details.courier, 60, 'Please give the courier name (at most 60 characters).');
  }
  if (needs.includes('tracking_number')) {
    given.tracking_number = cleanDetail(details.tracking_number, 60, 'Please give the tracking number (at most 60 characters).');
  }
  // A cancel that needs no reason still records one: the person's own words if they gave some, else who cancelled.
  if (move.to === 'cancelled' && !given.reason) given.reason = defaultCancelReason(move, details, who);
  return given;
}

// Trimmed text of 1 to maxLength characters, or a 400 with the message.
function cleanDetail(value, maxLength, message) {
  const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!text || text.length > maxLength) throw new HttpError(400, message);
  return text;
}

// The reason saved for a cancel that needs no reason: the person's own words if they gave some, else who cancelled.
function defaultCancelReason(move, details, who) {
  const text = typeof details.reason === 'string' ? details.reason.trim().replace(/\s+/g, ' ').slice(0, 200) : '';
  if (text) return text;
  if (move.from === 'pending_payment') return 'The payment was not completed.';
  return who.role === 'customer' ? 'Cancelled by the customer.' : 'Cancelled by the admin.';
}

// Puts the items of a rejected or cancelled seller order back into the shop's stock (in product id order, like checkout,
// so two transactions never wait for each other's products in a circle).
async function putStockBack(sellerOrderId, newStatus, byRole) {
  const items = await db.all('SELECT product_id, quantity FROM order_items WHERE seller_order_id = ? ORDER BY product_id, id', sellerOrderId);
  for (const item of items) {
    await db.run('UPDATE products SET stock = stock + ? WHERE id = ?', item.quantity, item.product_id);
    // The stock history (stockLog.js, vendor team): order_rejected or order_cancelled, in the same transaction.
    await require('./stockLog').recordStockChange(item.product_id, item.quantity, 'order_' + newStatus, { sellerOrderId, byRole });
  }
}

// "a", "a or b", "a, b or c"
function joinWithOr(words) {
  if (words.length <= 1) return words.join('');
  return words.slice(0, -1).join(', ') + ' or ' + words[words.length - 1];
}

module.exports = { MOVES, STATUS_WORDS, CUSTOMER_WORDS, CUSTOMER_STEPS, customerWords, customerTracker, firstStatusFor, logFirstStatus, changeStatus };
