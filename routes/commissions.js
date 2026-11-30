// routes/commissions.js - commissions, the early-bird offer, the ledger and payouts (sector 7).
// Rates are typed in percent on screen and saved as basis points (10% = 1000). The rate is copied into each order when
// it is placed, so changing a rate later never changes old orders.
// The ledger: when a seller order is delivered it is booked exactly once (a unique index stops a second booking):
//   online -> earning = items + shipping - commission (+, the platform owes the seller)
//   cash on delivery -> commission owed = -commission (the seller already holds the cash)
// Rejected and cancelled orders book nothing. A payout is - (the seller was paid). Balance = the sum of the ledger.
// A return (routes/returns.js), once its money went back to the customer, books a return reversal, once per return:
//   R = the returned items at the prices copied into the order (shipping and gift wrap are not returned)
//   C = the commission on R at the part's copied rate (half up), never more than the part's commission not yet reversed
//   return_reversal = -(R - C): the seller gives back their share of those items, and the platform gives back its
//   commission C on them. Together that is exactly R, the customer's refund. The same for online and cash on delivery:
//   online, the platform refunded R and had owed the seller R - C for those items; cash, the seller kept the cash, the
//   platform pays the customer R, so the seller owes R - C.
const express = require('express');
const { db, nowIso } = require('../db');
const { formatMoney, formatRate } = require('../money');
const auth = require('../auth');
const mail = require('../mail');
const { commissionRateWithReason } = require('./checkout');
const sellers = require('./sellers');

const router = express.Router();
const { HttpError } = auth;
const MOST_PAYOUT = 100000000 * 100; // ₹10 crore: a typo guard

// ---------- The ledger ----------

// Books one delivered seller order, once. Called by the delivered step (routes/fulfilment.js).
async function bookDelivery(sellerOrderId) {
  const part = await db.get(`
    SELECT seller_orders.*, customer_orders.payment_method, customer_orders.code
    FROM seller_orders JOIN customer_orders ON customer_orders.id = seller_orders.customer_order_id
    WHERE seller_orders.id = ?`, sellerOrderId);
  if (!part || part.status !== 'delivered') return;
  const online = part.payment_method === 'online';
  const type = online ? 'earning' : 'commission_owed';
  const amount = online ? part.items_total + part.shipping + part.gift_wrap - part.commission : -part.commission;
  const note = online
    ? `${part.code}: items ${part.items_total} + shipping ${part.shipping}${part.gift_wrap ? ' + gift wrap ' + part.gift_wrap : ''} - commission ${part.commission} (paise)`
    : `${part.code}: cash on delivery, commission ${part.commission} paise owed`;
  // INSERT OR IGNORE + the unique index (seller_order_id, type): a second booking of the same order does nothing.
  // It holds the shop's payout lock, so a payout being checked against the balance at that moment waits for it.
  await db.tx(async () => {
    await db.lock('payout', part.seller_id);
    await db.run('INSERT OR IGNORE INTO ledger (seller_id, seller_order_id, type, amount, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      part.seller_id, part.id, type, amount, note, nowIso());
  });
}

// Books the reversal of one refunded return, once (the unique index on ledger.return_request_id stops a second one).
async function bookReturnReversal(returnId) {
  const request = await db.get(`
    SELECT return_requests.*, customer_orders.code FROM return_requests
    JOIN seller_orders ON seller_orders.id = return_requests.seller_order_id
    JOIN customer_orders ON customer_orders.id = seller_orders.customer_order_id
    WHERE return_requests.id = ?`, returnId);
  if (!request || request.status !== 'refunded') return;
  const amount = -(request.refund_amount - request.commission_reversed);
  const note = `${request.code}: return ${request.id}, items ${request.refund_amount} - commission given back ${request.commission_reversed} (paise)`;
  await db.tx(async () => {
    await db.lock('payout', request.seller_id);
    await db.run(`INSERT OR IGNORE INTO ledger (seller_id, seller_order_id, type, amount, note, created_at, return_request_id)
      VALUES (?, ?, 'return_reversal', ?, ?, ?, ?)`, request.seller_id, request.seller_order_id, amount, note, nowIso(), request.id);
  });
}

// A shop's balance in paise: earnings - commission owed - payouts (the sum of its ledger).
async function balanceOf(sellerId) {
  return (await db.get('SELECT COALESCE(SUM(amount), 0) AS n FROM ledger WHERE seller_id = ?', sellerId)).n;
}

// ---------- Seller: Earnings ----------

// Seller: each delivered order (items, shipping, rate, commission, what they earn or owe), their payouts and balance,
// when payouts happen and a worked example with their rate today. A pending shop sees ₹0 and the same explanation.
router.get('/api/seller/earnings', auth.requireSeller('active', 'suspended', 'pending'), async (req, res) => {
  const bookings = await db.all(`
    SELECT ledger.id, ledger.type, ledger.amount, ledger.note, ledger.created_at, seller_orders.items_total, seller_orders.shipping,
           seller_orders.commission_bps, seller_orders.commission, customer_orders.code, customer_orders.payment_method
    FROM ledger
    LEFT JOIN seller_orders ON seller_orders.id = ledger.seller_order_id
    LEFT JOIN customer_orders ON customer_orders.id = seller_orders.customer_order_id
    WHERE ledger.seller_id = ? ORDER BY ledger.id DESC LIMIT 500`, req.shop.id);
  const rate = await commissionRateWithReason(req.shop.id);
  res.json({
    shop_status: req.shop.status,
    payout_schedule: sellers.PAYOUT_SCHEDULE,
    example: sellers.payoutExample(rate.bps),
    balance: await balanceOf(req.shop.id),
    orders: bookings.filter((b) => b.type !== 'payout'),
    payouts: bookings.filter((b) => b.type === 'payout').map(({ id, amount, note, created_at }) => ({ id, amount: -amount, note, created_at })),
    rate,
  });
});

// ---------- Admin: Commissions ----------

// Admin: the default rate, each category's rate, each shop's own rate and the rate it actually gets today (and why),
// and the early-bird offer.
router.get('/api/admin/commissions', auth.requireRole('admin'), async (req, res) => {
  const setting = async (key) => Number((await db.get('SELECT value FROM settings WHERE key = ?', key)).value);
  const shops = [];
  for (const shop of await db.all("SELECT id, shop_name, status, commission_bps, early_bird, approved_at FROM sellers WHERE status <> 'rejected' ORDER BY shop_name COLLATE NOCASE")) {
    shops.push({ ...shop, today: await commissionRateWithReason(shop.id) });
  }
  res.json({
    default_bps: await setting('default_commission_bps'),
    categories: await db.all('SELECT id, name, commission_bps FROM categories WHERE merged_into IS NULL ORDER BY name COLLATE NOCASE'),
    shops,
    early_bird: {
      slots: await setting('early_bird_slots'), bps: await setting('early_bird_bps'), days: await setting('early_bird_days'),
      taken: (await db.get('SELECT COUNT(*) AS n FROM sellers WHERE early_bird = 1')).n,
    },
  });
});

// Admin: the default rate (percent).
router.put('/api/admin/commissions/default', auth.requireRole('admin'), async (req, res) => {
  const bps = readPercent((req.body || {}).percent, false);
  await db.run("UPDATE settings SET value = ? WHERE key = 'default_commission_bps'", String(bps));
  await require('../audit').logAudit(req, 'commission.default', 'default rate', { bps });
  res.json({ ok: true, message: `The default rate is now ${bps / 100}%. Old orders keep their rate.` });
});

// Admin: one category's rate (percent; empty = use the default).
router.put('/api/admin/commissions/category/:id', auth.requireRole('admin'), async (req, res) => {
  const bps = readPercent((req.body || {}).percent, true);
  const done = await db.run('UPDATE categories SET commission_bps = ? WHERE id = ?', bps, auth.readId(req.params.id));
  if (done.changes !== 1) throw new HttpError(404, 'That category does not exist.');
  await require('../audit').logAudit(req, 'commission.category', 'category ' + req.params.id, { bps });
  res.json({ ok: true, message: bps === null ? 'This category now uses the default rate.' : `This category's rate is now ${bps / 100}%.` });
});

// Admin: add a category (a name of 2 to 40 characters, new; a rate in percent or empty).
router.post('/api/admin/categories', auth.requireRole('admin'), async (req, res) => {
  const body = req.body || {};
  const name = auth.cleanText(body.name).replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 40) throw new HttpError(400, 'A category name must be 2 to 40 characters.');
  const bps = readPercent(body.percent, true);
  try {
    await db.run('INSERT INTO categories (name, commission_bps) VALUES (?, ?)', name, bps);
  } catch (err) {
    if (err.code === 'UNIQUE_VIOLATION') throw new HttpError(409, 'There is already a category with this name.');
    throw err;
  }
  await require('../audit').logAudit(req, 'category.add', name, { bps });
  res.status(201).json({ ok: true, message: `${name} was added.` });
});

// Admin: one shop's own rate (percent; empty = no own rate).
router.put('/api/admin/commissions/shop/:id', auth.requireRole('admin'), async (req, res) => {
  const bps = readPercent((req.body || {}).percent, true);
  const done = await db.run('UPDATE sellers SET commission_bps = ? WHERE id = ?', bps, auth.readId(req.params.id));
  if (done.changes !== 1) throw new HttpError(404, 'That shop does not exist.');
  await require('../audit').logAudit(req, 'commission.shop', 'shop ' + req.params.id, { bps });
  res.json({ ok: true, message: bps === null ? 'This shop has no own rate now.' : `This shop's own rate is now ${bps / 100}%.` });
});

// Admin: the early-bird offer: how many shops (0 = no offer), the rate, and how many days after approval.
router.put('/api/admin/commissions/early-bird', auth.requireRole('admin'), async (req, res) => {
  const body = req.body || {};
  const slots = auth.readWholeNumber(body.slots, 'Early-bird places', 0, 1000);
  const bps = readPercent(body.percent, false);
  const days = auth.readWholeNumber(body.days, 'Early-bird days', 1, 3650);
  const save = (value, key) => db.run('UPDATE settings SET value = ? WHERE key = ?', value, key);
  await db.tx(async () => {
    await save(String(slots), 'early_bird_slots');
    await save(String(bps), 'early_bird_bps');
    await save(String(days), 'early_bird_days');
  });
  await require('../audit').logAudit(req, 'commission.early_bird', 'early-bird offer', { slots, bps, days });
  res.json({ ok: true, message: slots === 0 ? 'The early-bird offer is off.' : `Early bird: the first ${slots} shops approved pay ${bps / 100}% for ${days} days.` });
});

// ---------- Admin: Payouts ----------

// Admin: every shop's balance (positive = the platform owes the shop; negative = the shop owes commission), with
// where its payouts go (the bank account number masked to its last 4 digits).
router.get('/api/admin/payouts', auth.requireRole('admin'), async (req, res) => {
  const shops = [];
  const rows = await db.all(`SELECT id, shop_name, status, ${sellers.PAYOUT_COLUMNS} FROM sellers WHERE status <> 'pending' ORDER BY shop_name COLLATE NOCASE`);
  for (const shop of rows.map(sellers.withMaskedPayoutDetails)) {
    shops.push({ ...shop, balance: await balanceOf(shop.id) });
  }
  const payouts = await db.all(`
    SELECT ledger.id, -ledger.amount AS amount, ledger.note, ledger.created_at, sellers.shop_name
    FROM ledger JOIN sellers ON sellers.id = ledger.seller_id WHERE ledger.type = 'payout' ORDER BY ledger.id DESC LIMIT 100`);
  const due = shops.reduce((sum, shop) => sum + Math.max(shop.balance, 0), 0);
  res.json({ shops, payouts, due });
});

// Admin: record a payout (amount in rupees, a reference note). It only RECORDS money paid outside the app; it is never
// bigger than the balance. The seller gets a "payout recorded" email.
router.post('/api/admin/payouts', auth.requireRole('admin'), async (req, res) => {
  const body = req.body || {};
  const sellerId = auth.readId(String(body.seller_id ?? ''));
  const shop = sellerId ? await db.get('SELECT id, shop_name FROM sellers WHERE id = ?', sellerId) : null;
  if (!shop) throw new HttpError(404, 'That shop does not exist.');
  const { paiseFromRupeesText } = require('../money');
  const amount = paiseFromRupeesText(String(body.amount ?? ''));
  if (amount === null || amount < 1 || amount > MOST_PAYOUT) throw new HttpError(400, 'The payout must be in rupees, like 500 or 500.50.');
  const note = auth.cleanText(body.note);
  if (!note || note.length > 100) throw new HttpError(400, 'Please give a reference, like a bank transfer number (at most 100 characters).');
  // One transaction with a lock on this shop's payouts, so two payouts at the same moment cannot both pass the check.
  await db.tx(async () => {
    await db.lock('payout', shop.id);
    const balance = await balanceOf(shop.id);
    if (amount > balance) throw new HttpError(400, `The payout is bigger than ${shop.shop_name}'s balance.`);
    await db.run("INSERT INTO ledger (seller_id, seller_order_id, type, amount, note, created_at) VALUES (?, NULL, 'payout', ?, ?, ?)",
      shop.id, -amount, note, nowIso());
  });
  await require('../audit').logAudit(req, 'payout.record', `shop ${shop.id} (${shop.shop_name})`, { amount, note });
  await mail.sendPayoutRecorded(shop.id, amount, note);
  res.status(201).json({ ok: true, balance: await balanceOf(shop.id), message: `Payout recorded for ${shop.shop_name}.` });
});

// A rate typed in percent, like "8" or "8.5" (at most 2 decimals, 0 to 100), as basis points. Empty is null when allowed.
function readPercent(value, emptyAllowed) {
  const text = String(value ?? '').trim();
  if (text === '' && emptyAllowed) return null;
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text);
  const bps = match ? Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0')) : NaN;
  if (!Number.isInteger(bps) || bps > 10000) throw new HttpError(400, 'A rate must be a percent from 0 to 100, like 8 or 8.5.');
  return bps;
}

// ---------- One order's money, step by step (seller and admin) ----------

// Seller: the money breakdown of one of their OWN shop's parts (another shop's gets 403).
router.get('/api/seller/orders/:id/breakdown', auth.requireSeller('active', 'suspended'), async (req, res) => {
  const part = await findPartRow(req.params.id);
  if (part.seller_id !== req.shop.id) throw new HttpError(403, 'This order belongs to another shop.');
  res.json(await orderBreakdown(part.id));
});

// Admin: the money breakdown of one shop's part.
router.get('/api/admin/parts/:id/breakdown', auth.requireRole('admin'), async (req, res) => {
  res.json(await orderBreakdown((await findPartRow(req.params.id)).id));
});

// Admin: the money breakdown of a whole customer order (by its id): every part and the platform's totals.
router.get('/api/admin/orders/:id/breakdown', auth.requireRole('admin'), async (req, res) => {
  const id = auth.readId(req.params.id);
  const order = id && id <= 2147483647 ? await db.get('SELECT * FROM customer_orders WHERE id = ?', id) : null;
  if (!order) throw new HttpError(404, 'That order does not exist.');
  const parts = [];
  for (const row of await db.all('SELECT id FROM seller_orders WHERE customer_order_id = ? ORDER BY id', order.id)) {
    parts.push(await orderBreakdown(row.id));
  }
  const sum = (key) => parts.reduce((total, part) => total + part.result[key], 0);
  res.json({
    code: order.code, payment_method: order.payment_method, grand_total: order.grand_total, parts,
    totals: { platform_revenue: sum('platform_revenue'), shops_net: sum('shop_net'), refunded_to_customer: sum('refunded_to_customer') },
  });
});

// One part's seller_orders row, or 404.
async function findPartRow(idText) {
  const id = auth.readId(idText);
  const part = id && id <= 2147483647 ? await db.get('SELECT id, seller_id FROM seller_orders WHERE id = ?', id) : null;
  if (!part) throw new HttpError(404, 'That order does not exist.');
  return part;
}

// Everything about one part's money, from the values copied into the order when it was placed:
//   items, shipping, gift wrap, the part's total; the rate and the commission (items x rate / 10000, half up);
//   what the shop gets (total - commission); refunds (a cancelled or rejected part's refund, and each return's refund
//   with the commission given back); the ledger lines; and the result:
//     platform_revenue = commission - commission given back on refunded returns (0 for a cancelled or rejected part)
//     shop_net = part total - commission - (R - C) of each refunded return (0 for a cancelled or rejected part)
//     refunded_to_customer = the cancel refund + every paid return refund
// Used by the seller's Orders and Earnings pages and the admin's order pages.
async function orderBreakdown(sellerOrderId) {
  const part = await db.get(`
    SELECT seller_orders.*, sellers.shop_name, customer_orders.code, customer_orders.payment_method
    FROM seller_orders JOIN sellers ON sellers.id = seller_orders.seller_id
    JOIN customer_orders ON customer_orders.id = seller_orders.customer_order_id WHERE seller_orders.id = ?`, sellerOrderId);
  const items = await db.all('SELECT name, unit_price, quantity, line_total FROM order_items WHERE seller_order_id = ? ORDER BY id', part.id);
  const partTotal = part.items_total + part.shipping + part.gift_wrap;
  const cancelRefund = await db.get('SELECT amount, created_at FROM refunds WHERE seller_order_id = ?', part.id);
  const returns = (await db.all(`
    SELECT return_requests.id, return_requests.status, return_requests.refund_amount, return_requests.commission_reversed,
           return_requests.refund_method, return_refunds.status AS refund_status
    FROM return_requests LEFT JOIN return_refunds ON return_refunds.return_request_id = return_requests.id
    WHERE return_requests.seller_order_id = ? ORDER BY return_requests.id`, part.id))
    .map((r) => ({ ...r, shop_gives_back: r.refund_amount - r.commission_reversed }));
  const refunded = returns.filter((r) => r.status === 'refunded');
  const ledger = await db.all('SELECT type, amount, note, created_at FROM ledger WHERE seller_order_id = ? ORDER BY id', part.id);
  const stopped = part.status === 'rejected' || part.status === 'cancelled';
  const commissionBack = refunded.reduce((sum, r) => sum + r.commission_reversed, 0);
  const shopGivesBack = refunded.reduce((sum, r) => sum + r.shop_gives_back, 0);
  return {
    part_id: part.id, code: part.code, shop_name: part.shop_name, status: part.status, payment_method: part.payment_method,
    payment_status: part.payment_status,
    items, items_total: part.items_total, shipping: part.shipping, gift_wrap: part.gift_wrap, part_total: partTotal,
    commission_bps: part.commission_bps, commission: part.commission,
    commission_formula: `${formatMoney(part.items_total)} x ${formatRate(part.commission_bps)} = ${formatMoney(part.commission)} (commission is on the items only, rounded to the nearest paisa)`,
    shop_share: partTotal - part.commission,
    cancel_refund: cancelRefund ? cancelRefund.amount : null,
    returns,
    ledger,
    result: {
      platform_revenue: stopped ? 0 : part.commission - commissionBack,
      shop_net: stopped ? 0 : partTotal - part.commission - shopGivesBack,
      refunded_to_customer: (cancelRefund ? cancelRefund.amount : 0)
        + returns.filter((r) => r.refund_status === 'paid').reduce((sum, r) => sum + r.refund_amount, 0),
    },
    words: part.payment_method === 'cod'
      ? 'Cash on delivery: the shop keeps the cash and owes the commission; the ledger books -commission.'
      : 'Paid online: the platform keeps the commission and owes the shop the rest; the ledger books the shop share.',
  };
}

module.exports = router;
module.exports.bookDelivery = bookDelivery;
module.exports.bookReturnReversal = bookReturnReversal;
module.exports.orderBreakdown = orderBreakdown;
module.exports.balanceOf = balanceOf;
