// routes/dashboard.js - the dashboards (sector 8) and the email outbox.
// Admin: the whole platform. Seller: their own shop only. Every number is counted straight from the database.
// "Today" starts at midnight on this laptop's clock. Open orders are always counted; delivered, rejected and cancelled
// ones count on the day they finished (their last status_log line).
const express = require('express');
const { db } = require('../db');
const auth = require('../auth');
const { balanceOf } = require('./commissions');

const WAIT_RED_MINUTES = 60; // the oldest placed order turns red when it waited MORE than 60 minutes

const router = express.Router();
const { HttpError } = auth;
const MOST_EMAILS_SHOWN = 200;

// Admin: the outbox, newest first (who it went to, the subject and when; open one to read it).
router.get('/api/admin/emails', auth.requireRole('admin'), async (req, res) => {
  const emails = await db.all('SELECT id, to_address, subject, created_at FROM emails ORDER BY id DESC LIMIT ?', MOST_EMAILS_SHOWN);
  const total = (await db.get('SELECT COUNT(*) AS n FROM emails')).n;
  res.json({ emails, total });
});

// Admin: one email from the outbox, with its body.
router.get('/api/admin/emails/:id', auth.requireRole('admin'), async (req, res) => {
  const id = auth.readId(req.params.id);
  const email = id ? await db.get('SELECT * FROM emails WHERE id = ?', id) : null;
  if (!email) throw new HttpError(404, 'That email does not exist.');
  res.json({ email });
});

// ---------- Times ----------

// Midnight today (this laptop's clock) as the database's ISO text, and the start of the last 7 days.
function startOfToday() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}
function startOfWeek() {
  return new Date(Date.parse(startOfToday()) - 6 * 86400000).toISOString();
}

// When each part reached a status (its first status_log line with that status).
// The boundaries it is compared with (midnight, the start of the week) are worked out in JavaScript and passed as values.
const REACHED = (status) => `(SELECT MIN(at) FROM status_log WHERE status_log.seller_order_id = seller_orders.id AND status_log.status = '${status}')`;

// ---------- Admin ----------

// Admin: the central dashboard.
router.get('/api/admin/dashboard', auth.requireRole('admin'), async (req, res) => {
  const today = startOfToday();
  const week = startOfWeek();
  const one = async (sql, ...values) => (await db.get(sql, ...values)).n;
  const deliveredToday = await db.get(`
    SELECT COALESCE(SUM(items_total + shipping + gift_wrap), 0) AS sales, COALESCE(SUM(commission), 0) AS commission, COUNT(*) AS n
    FROM seller_orders WHERE status = 'delivered' AND ${REACHED('delivered')} >= ?`, today);
  const byStatus = {};
  for (const status of ['pending_payment', 'placed', 'accepted', 'packed', 'shipped', 'out_for_delivery']) {
    byStatus[status] = await one('SELECT COUNT(*) AS n FROM seller_orders WHERE status = ?', status);
  }
  for (const status of ['delivered', 'rejected', 'cancelled']) {
    byStatus[status] = await one(`SELECT COUNT(*) AS n FROM seller_orders WHERE status = ? AND ${REACHED(status)} >= ?`, status, today);
  }
  // The earliest time a part that is still placed was placed (the same as the smallest of each part's first "placed" line).
  const oldest = (await db.get(`SELECT MIN(status_log.at) AS at FROM status_log JOIN seller_orders ON seller_orders.id = status_log.seller_order_id
    WHERE seller_orders.status = 'placed' AND status_log.status = 'placed'`)).at;
  const waitMinutes = oldest ? Math.floor((Date.now() - Date.parse(oldest)) / 60000) : 0;
  const shopsWaiting = await one("SELECT COUNT(*) AS n FROM sellers WHERE status = 'pending'");
  const low = await one('SELECT COUNT(*) AS n FROM products WHERE deleted = 0 AND stock <= low_stock_level');
  const openHelp = await one("SELECT COUNT(*) AS n FROM help_requests WHERE status = 'open'");
  const openReports = await one("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'");
  const openReturns = await one("SELECT COUNT(*) AS n FROM return_requests WHERE status IN ('requested', 'accepted', 'received')"); // fulfilment team
  let payoutsDue = 0;
  for (const shop of await db.all('SELECT id FROM sellers')) payoutsDue += Math.max(await balanceOf(shop.id), 0);
  const ordersToday = await one(`SELECT COUNT(*) AS n FROM customer_orders WHERE created_at >= ? AND (payment_method = 'cod'
      OR EXISTS (SELECT 1 FROM payments WHERE payments.customer_order_id = customer_orders.id AND payments.status = 'paid'))`, today);
  const emailsToday = await one('SELECT COUNT(*) AS n FROM emails WHERE created_at >= ?', today);
  const topShops = await db.all(`
      SELECT sellers.shop_name AS name, SUM(seller_orders.items_total + seller_orders.shipping + seller_orders.gift_wrap) AS sales
      FROM seller_orders JOIN sellers ON sellers.id = seller_orders.seller_id
      WHERE seller_orders.status = 'delivered' AND ${REACHED('delivered')} >= ?
      GROUP BY sellers.id ORDER BY sales DESC LIMIT 5`, week);
  const topCategories = await db.all(`
      SELECT categories.name AS name, SUM(order_items.line_total) AS sales
      FROM order_items JOIN seller_orders ON seller_orders.id = order_items.seller_order_id
      JOIN products ON products.id = order_items.product_id JOIN categories ON categories.id = products.category_id
      WHERE seller_orders.status = 'delivered' AND ${REACHED('delivered')} >= ?
      GROUP BY categories.id ORDER BY sales DESC LIMIT 5`, week);
  res.json({
    // Orders today: placed today and real (cash on delivery, or paid online); unpaid and failed online orders do not count.
    orders_today: ordersToday,
    sales_today: deliveredToday.sales,
    commission_today: deliveredToday.commission,
    by_status: byStatus,
    shops_waiting: shopsWaiting,
    low_products: low,
    payouts_due: payoutsDue,
    open_help: openHelp,
    open_reports: openReports,
    open_returns: openReturns,
    emails_today: emailsToday,
    oldest_wait_minutes: oldest ? waitMinutes : null,
    red: {
      wait: waitMinutes > WAIT_RED_MINUTES, low: low > 0, shops_waiting: shopsWaiting > 0, open_help: openHelp > 0,
    },
    top_shops: topShops,
    top_categories: topCategories,
  });
});

// ---------- Seller ----------

// Seller: their own shop's dashboard.
router.get('/api/seller/dashboard', auth.requireSeller('active', 'suspended'), async (req, res) => {
  const shopId = req.shop.id;
  const today = startOfToday();
  const week = startOfWeek();
  const one = async (sql, ...values) => (await db.get(sql, ...values)).n;
  const late = (await db.all(`SELECT ${REACHED('placed')} AS placed_at FROM seller_orders WHERE seller_id = ? AND status IN ('placed', 'accepted', 'packed')`, shopId))
    .filter((row) => row.placed_at && Date.parse(row.placed_at) + req.shop.dispatch_days * 86400000 < Date.now()).length;
  const views = await one(`SELECT COALESCE(SUM(product_views.count), 0) AS n FROM product_views JOIN products ON products.id = product_views.product_id
    WHERE products.seller_id = ? AND product_views.day >= ?`, shopId, week.slice(0, 10));
  const ordersThisWeek = await one(`SELECT COUNT(*) AS n FROM seller_orders WHERE seller_id = ? AND status <> 'pending_payment' AND ${REACHED('placed')} >= ?`, shopId, week);
  const rating = await db.get('SELECT ROUND(AVG(rating), 1) AS rating, COUNT(*) AS n FROM reviews WHERE seller_id = ? AND hidden = 0', shopId);
  const newOrders = await one("SELECT COUNT(*) AS n FROM seller_orders WHERE seller_id = ? AND status = 'placed'", shopId);
  const toPack = await one("SELECT COUNT(*) AS n FROM seller_orders WHERE seller_id = ? AND status IN ('accepted', 'packed')", shopId);
  const onTheWay = await one("SELECT COUNT(*) AS n FROM seller_orders WHERE seller_id = ? AND status IN ('shipped', 'out_for_delivery')", shopId);
  const openReturns = await one("SELECT COUNT(*) AS n FROM return_requests WHERE seller_id = ? AND status IN ('requested', 'accepted', 'received')", shopId);
  const salesToday = await one(`SELECT COALESCE(SUM(items_total + shipping + gift_wrap), 0) AS n FROM seller_orders WHERE seller_id = ? AND status = 'delivered' AND ${REACHED('delivered')} >= ?`, shopId, today);
  const balance = await balanceOf(shopId);
  const lowProducts = await db.all('SELECT name, stock, low_stock_level FROM products WHERE seller_id = ? AND deleted = 0 AND stock <= low_stock_level ORDER BY name', shopId);
  const weekly = await weeklySales(shopId);
  res.json({
    new_orders: newOrders,
    to_pack: toPack,
    on_the_way: onTheWay,
    open_returns: openReturns,
    late_orders: late,
    sales_today: salesToday,
    balance,
    rating: rating.rating,
    review_count: rating.n,
    views_this_week: views,
    orders_this_week: ordersThisWeek,
    conversion_percent: views > 0 ? Math.round((ordersThisWeek / views) * 1000) / 10 : null,
    low_products: lowProducts,
    weekly_sales: weekly,
  });
});

// The shop's delivered sales for each of the last 6 weeks, split into new buyers and repeat buyers.
// A buyer is "repeat" when the same email already had an earlier order with this shop that was not
// cancelled, rejected or left unpaid. There is only one sales channel, so this is the only honest split.
async function weeklySales(shopId) {
  const rows = await db.all(`
    SELECT ${REACHED('delivered')} AS at, seller_orders.items_total + seller_orders.shipping + seller_orders.gift_wrap AS amount,
      EXISTS (SELECT 1 FROM seller_orders AS earlier JOIN customer_orders AS earlier_order ON earlier_order.id = earlier.customer_order_id
        WHERE earlier.seller_id = seller_orders.seller_id AND earlier.id < seller_orders.id
        AND earlier.status NOT IN ('cancelled', 'rejected', 'pending_payment')
        AND LOWER(earlier_order.email) = LOWER(customer_orders.email)) AS repeat_buyer
    FROM seller_orders JOIN customer_orders ON customer_orders.id = seller_orders.customer_order_id
    WHERE seller_orders.seller_id = ? AND seller_orders.status = 'delivered'`, shopId);
  const series = [{ key: 'new', label: 'New buyers', tone: 1 }, { key: 'repeat', label: 'Repeat buyers', tone: 3 }];
  const thisWeekStart = Date.parse(startOfWeek());
  const bars = [];
  for (let week = 5; week >= 0; week -= 1) {
    const from = thisWeekStart - week * 7 * 86400000;
    const to = from + 7 * 86400000;
    const values = { new: 0, repeat: 0 };
    for (const row of rows) {
      const at = Date.parse(row.at);
      if (at < from || at >= to) continue;
      values[row.repeat_buyer ? 'repeat' : 'new'] += row.amount / 100;
    }
    const label = new Date(from).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    bars.push({ label, values });
  }
  return { series, bars };
}

// ---------- Seller: analytics and the earnings breakdown (vendor team) ----------

const ANALYTICS_PERIODS = [7, 30, 90, 365]; // days the seller can choose; 30 is the default

// Seller: their own shop's analytics for the last 7, 30, 90 or 365 days. Every number is defined on the page:
//   orders = their parts that reached "placed" in the period (unpaid online orders never reach the shop, so they never count)
//   cancellation rate = (cancelled + rejected) / orders
//   return rate = return requests made in the period / parts delivered in the period
//   best sellers = units in the period's orders that were not cancelled or rejected
router.get('/api/seller/analytics', auth.requireSeller('active', 'suspended'), async (req, res) => {
  const shopId = req.shop.id;
  const days = ANALYTICS_PERIODS.includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const from = new Date(Date.parse(startOfToday()) - (days - 1) * 86400000).toISOString();
  const parts = await db.all(`
    SELECT id, status, ${REACHED('placed')} AS placed_at, ${REACHED('delivered')} AS delivered_at
    FROM seller_orders WHERE seller_id = ? AND ${REACHED('placed')} >= ?`, shopId, from);
  const count = (statuses) => parts.filter((part) => statuses.includes(part.status)).length;
  const cancelled = count(['cancelled']);
  const rejected = count(['rejected']);
  const deliveredInPeriod = (await db.get(`SELECT COUNT(*) AS n FROM seller_orders WHERE seller_id = ? AND ${REACHED('delivered')} >= ?`, shopId, from)).n;
  const returns = await returnCounts(shopId, from);
  res.json({
    days,
    from,
    orders: parts.length,
    delivered: deliveredInPeriod,
    cancelled,
    rejected,
    cancellation_percent: percent(cancelled + rejected, parts.length),
    returns,
    return_percent: returns ? percent(returns.requested, deliveredInPeriod) : null,
    best_sellers: await bestSellers(shopId, from),
    orders_over_time: ordersOverTime(parts, days),
  });
});

// a / b as a percent with one decimal, or null when b is 0 (no rate can be worked out).
function percent(a, b) {
  return b > 0 ? Math.round((a / b) * 1000) / 10 : null;
}

// The shop's 5 best-selling products in the period: units, orders and sales (items only), from orders that were not
// cancelled or rejected. The name is the product's name today (a deleted product keeps its name).
async function bestSellers(shopId, from) {
  return db.all(`
    SELECT order_items.product_id, products.name, SUM(order_items.quantity) AS units,
           COUNT(DISTINCT order_items.seller_order_id) AS orders, SUM(order_items.line_total) AS sales
    FROM order_items
    JOIN seller_orders ON seller_orders.id = order_items.seller_order_id
    JOIN products ON products.id = order_items.product_id
    WHERE seller_orders.seller_id = ? AND seller_orders.status NOT IN ('pending_payment', 'cancelled', 'rejected')
      AND ${REACHED('placed')} >= ?
    GROUP BY order_items.product_id, products.name
    ORDER BY units DESC, sales DESC, products.name LIMIT 5`, shopId, from);
}

// Return requests made in the period: all of them, and how many the shop declined. null when returns are not built
// in this copy of the app (no return_requests table).
async function returnCounts(shopId, from) {
  const table = await db.get("SELECT to_regclass('return_requests') IS NOT NULL AS found");
  if (!table.found) return null;
  const row = await db.get(`
    SELECT COUNT(*) AS requested, COALESCE(SUM(CASE WHEN status = 'declined' THEN 1 ELSE 0 END), 0) AS declined,
           COALESCE(SUM(CASE WHEN status = 'refunded' THEN 1 ELSE 0 END), 0) AS refunded
    FROM return_requests WHERE seller_id = ? AND created_at >= ?`, shopId, from);
  return { requested: Number(row.requested), declined: Number(row.declined), refunded: Number(row.refunded) };
}

// The period's orders in bars: one a day for 7 or 30 days, one a week for 90 days, one a month for 365 days.
// Each bar splits into orders kept and orders cancelled or rejected.
function ordersOverTime(parts, days) {
  const buckets = makeBuckets(days);
  for (const part of parts) {
    const at = Date.parse(part.placed_at);
    const bucket = buckets.find((b) => at >= b.from && at < b.to);
    if (!bucket) continue;
    bucket.values[part.status === 'cancelled' || part.status === 'rejected' ? 'stopped' : 'kept'] += 1;
  }
  return {
    unit: days <= 30 ? 'day' : days <= 90 ? 'week' : 'month',
    series: [{ key: 'kept', label: 'Orders', tone: 1 }, { key: 'stopped', label: 'Cancelled or rejected', tone: 3 }],
    bars: buckets.map(({ label, values }) => ({ label, values })),
  };
}

// The time slots for ordersOverTime, oldest first: { from, to, label, values }.
function makeBuckets(days) {
  const today = new Date(startOfToday());
  const slot = (from, to, label) => ({ from: from.getTime(), to: to.getTime(), label, values: { kept: 0, stopped: 0 } });
  const short = (date) => date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  const buckets = [];
  if (days <= 30) {
    for (let back = days - 1; back >= 0; back -= 1) {
      const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back);
      buckets.push(slot(from, new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1), short(from)));
    }
  } else if (days <= 90) {
    for (let back = 12; back >= 0; back -= 1) {
      const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 - back * 7);
      buckets.push(slot(from, new Date(from.getFullYear(), from.getMonth(), from.getDate() + 7), short(from)));
    }
  } else {
    for (let back = 11; back >= 0; back -= 1) {
      const from = new Date(today.getFullYear(), today.getMonth() - back, 1);
      const label = from.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
      buckets.push(slot(from, new Date(from.getFullYear(), from.getMonth() + 1, 1), label));
    }
  }
  return buckets;
}

// Seller: their own earnings, broken down. Only delivered orders are booked (the ledger), so:
//   gross sales = items + shipping + gift wrap of the booked orders
//   commission = the commission copied into each of those orders
//   net earnings = gross sales - commission
//   cash you kept = gross sales of cash-on-delivery orders (you collected it from the customer)
//   adjustments = other ledger lines, like return reversals
//   paid out = the payouts the admin recorded
//   pending settlement = net earnings - cash you kept + adjustments - paid out (= the balance; below 0 means you owe)
// Each order says "Paid" only when recorded payouts cover it (payouts are matched to the oldest online earnings first).
router.get('/api/seller/earnings/summary', auth.requireSeller('active', 'suspended', 'pending'), async (req, res) => {
  const shopId = req.shop.id;
  const ledger = await db.all(`
    SELECT ledger.id, ledger.type, ledger.amount, ledger.note, ledger.created_at, ledger.seller_order_id,
           seller_orders.items_total, seller_orders.shipping, seller_orders.gift_wrap, seller_orders.commission_bps,
           seller_orders.commission, customer_orders.code, customer_orders.payment_method
    FROM ledger
    LEFT JOIN seller_orders ON seller_orders.id = ledger.seller_order_id
    LEFT JOIN customer_orders ON customer_orders.id = seller_orders.customer_order_id
    WHERE ledger.seller_id = ? ORDER BY ledger.id`, shopId);
  const booked = ledger.filter((line) => line.type === 'earning' || line.type === 'commission_owed');
  const payouts = ledger.filter((line) => line.type === 'payout');
  const adjustments = ledger.filter((line) => !['earning', 'commission_owed', 'payout'].includes(line.type));
  const sum = (lines, pick) => lines.reduce((total, line) => total + pick(line), 0);
  const gross = (line) => line.items_total + line.shipping + line.gift_wrap;
  const paidOut = sum(payouts, (line) => -line.amount);
  const totals = {
    gross_sales: sum(booked, gross),
    commission: sum(booked, (line) => line.commission),
    cash_kept: sum(booked.filter((line) => line.type === 'commission_owed'), gross),
    adjustments: sum(adjustments, (line) => line.amount),
    paid_out: paidOut,
    balance: sum(ledger, (line) => line.amount),
  };
  totals.net_earnings = totals.gross_sales - totals.commission;
  res.json({
    totals,
    orders: payoutStatus(booked, paidOut).reverse(), // newest first
    adjustments: adjustments.reverse().map(({ id, type, amount, note, created_at, code }) => ({ id, type, amount, note, created_at, code })),
    payouts: payouts.reverse().map(({ id, amount, note, created_at }) => ({ id, amount: -amount, note, created_at })),
  });
});

// Each booked order with its calculation and its payout status. Online earnings are covered by the recorded payouts
// oldest first: "paid" (fully covered), "part_paid", or "waiting". Cash-on-delivery orders: "cash" (you kept the
// cash; the commission comes off your balance).
function payoutStatus(booked, paidOut) {
  let left = paidOut;
  return booked.map((line) => {
    const row = {
      part_id: line.seller_order_id, code: line.code, payment_method: line.payment_method, delivered_at: line.created_at,
      items_total: line.items_total, shipping: line.shipping, gift_wrap: line.gift_wrap, commission_bps: line.commission_bps,
      commission: line.commission, gross: line.items_total + line.shipping + line.gift_wrap, booked: line.amount,
    };
    row.net = row.gross - row.commission;
    if (line.type === 'commission_owed') return { ...row, payout: 'cash' };
    if (line.amount <= 0) return { ...row, payout: 'nothing_due' };
    const covered = Math.max(0, Math.min(line.amount, left));
    left -= covered;
    return { ...row, payout: covered === line.amount ? 'paid' : covered > 0 ? 'part_paid' : 'waiting', paid_amount: covered };
  });
}

module.exports = router;
