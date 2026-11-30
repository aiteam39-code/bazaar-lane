// routes/admin-insights.js - the admin's look-and-find pages: the audit log, vendor performance, product search with
// filters, order search with each order's commission and the platform's revenue, the customers list, and the
// commission calculator. Everything is read straight from the database; nothing here changes an order or a product.
// Every /api/admin/... route here is admin only (401 when not logged in, 403 for anyone else).
const express = require('express');
const { db, photoUrl } = require('../db');
const auth = require('../auth');
const { commissionFor, paiseFromRupeesText } = require('../money');
const { AUDIT_ACTIONS } = require('../audit');

const router = express.Router();
const { HttpError } = auth;
const adminOnly = auth.requireRole('admin');
const MOST_ROWS = 200;
const DAY_MS = 86400000;

// When each part reached a status (its first status_log line with that status).
const REACHED = (status) => `(SELECT MIN(at) FROM status_log WHERE status_log.seller_order_id = seller_orders.id AND status_log.status = '${status}')`;
// A part's total for the customer: items + shipping + gift wrap.
const PART_TOTAL = 'seller_orders.items_total + seller_orders.shipping + seller_orders.gift_wrap';

// True when a table has this column (some columns come from other teams' work; the pages still work without them).
async function hasColumn(table, column) {
  const row = await db.get(`SELECT COUNT(*) AS n FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?`, table, column);
  return row.n > 0;
}

// A date typed as YYYY-MM-DD, or '' when empty or not a real date.
function readDay(value) {
  const text = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) ? text : '';
}

// ---------- G6: the audit log ----------

// Admin: the audit log, newest first, filtered by action, who did it, words in the target or details, and dates.
router.get('/api/admin/audit', adminOnly, async (req, res) => {
  const where = ['1 = 1'];
  const values = [];
  const action = String(req.query.action || '');
  if (action) { where.push('action = ?'); values.push(action); }
  const who = auth.cleanEmail(req.query.who);
  if (who) { where.push('lower(user_email) = ?'); values.push(who); }
  const search = auth.cleanSearch(req.query.search);
  if (search) {
    where.push("(search_text(target) LIKE ? ESCAPE '\\' OR search_text(details) LIKE ? ESCAPE '\\')");
    values.push(auth.likePattern(search), auth.likePattern(search));
  }
  const from = readDay(req.query.from);
  const to = readDay(req.query.to);
  // The dates are the admin's days (this laptop's clock): from midnight of "from" to the end of "to".
  if (from) { where.push('at >= ?'); values.push(new Date(from + 'T00:00:00').toISOString()); }
  if (to) { where.push('at < ?'); values.push(new Date(Date.parse(to + 'T00:00:00') + DAY_MS).toISOString()); }
  const rows = await db.all(`SELECT * FROM audit_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`, ...values, MOST_ROWS + 1);
  const people = await db.all("SELECT DISTINCT lower(user_email) AS email FROM audit_log WHERE user_email <> '' ORDER BY 1");
  const usedActions = await db.all('SELECT DISTINCT action FROM audit_log ORDER BY action');
  const actions = { ...AUDIT_ACTIONS };
  for (const row of usedActions) if (!actions[row.action]) actions[row.action] = row.action;
  res.json({
    entries: rows.slice(0, MOST_ROWS).map((row) => ({ ...row, action_words: actions[row.action] || row.action })),
    more: rows.length > MOST_ROWS,
    actions,
    people: people.map((row) => row.email),
  });
});

// ---------- G8: vendor performance ----------

// What each number means, shown on the page next to the table.
const METRIC_DEFINITIONS = [
  ['Total sales', 'The items, shipping and gift wrap of every delivered part of an order. Parts that are not delivered yet do not count; items returned later are not taken off.'],
  ['Orders', 'Every part of an order that reached "placed" (cash on delivery, or paid online). Unpaid online orders do not count.'],
  ['Rating', 'The average of the shop\'s visible reviews (hidden reviews count for nothing), with how many there are.'],
  ['Cancellation rate', 'Parts rejected by the shop or cancelled (by the customer or the admin), divided by all placed parts.'],
  ['Late-delivery rate', 'Shipped parts that were shipped after their Ship-by time, divided by all shipped parts. Ship-by = the time the part was placed + the shop\'s dispatch days (its setting today).'],
  ['Complaints', 'Help requests about the shop\'s orders plus reports about its listings, open or closed.'],
];
const SORTABLE = ['shop_name', 'sales', 'orders', 'rating', 'cancel_rate', 'late_rate', 'complaints'];

// A rate in percent with one decimal (null when there is nothing to divide by).
function percentOf(part, whole) {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

// Admin: each shop's performance from real orders, reviews, help requests and reports. Sorted by ?sort= and ?dir=.
router.get('/api/admin/vendor-performance', adminOnly, async (req, res) => {
  const shops = await db.all(`
    SELECT sellers.id, sellers.shop_name, sellers.slug, sellers.status, sellers.city, sellers.dispatch_days,
      (SELECT COALESCE(SUM(${PART_TOTAL}), 0) FROM seller_orders WHERE seller_orders.seller_id = sellers.id AND seller_orders.status = 'delivered') AS sales,
      (SELECT ROUND(AVG(rating), 1) FROM reviews WHERE reviews.seller_id = sellers.id AND hidden = 0) AS rating,
      (SELECT COUNT(*) FROM reviews WHERE reviews.seller_id = sellers.id AND hidden = 0) AS review_count,
      (SELECT COUNT(*) FROM help_requests JOIN seller_orders ON seller_orders.id = help_requests.seller_order_id WHERE seller_orders.seller_id = sellers.id) AS help_requests,
      (SELECT COUNT(*) FROM reports JOIN products ON products.id = reports.product_id WHERE products.seller_id = sellers.id) AS reports
    FROM sellers WHERE sellers.status <> 'pending'`);
  // Every part that was ever placed, with when it was placed and shipped (if it was).
  const parts = await db.all(`
    SELECT seller_orders.seller_id, seller_orders.status, ${REACHED('placed')} AS placed_at, ${REACHED('shipped')} AS shipped_at
    FROM seller_orders WHERE EXISTS (SELECT 1 FROM status_log WHERE status_log.seller_order_id = seller_orders.id AND status_log.status = 'placed')`);
  const rows = shops.map((shop) => {
    const mine = parts.filter((part) => part.seller_id === shop.id);
    const cancelled = mine.filter((part) => part.status === 'cancelled' || part.status === 'rejected').length;
    const shipped = mine.filter((part) => part.shipped_at);
    const late = shipped.filter((part) => Date.parse(part.shipped_at) > Date.parse(part.placed_at) + shop.dispatch_days * DAY_MS).length;
    return {
      ...shop,
      rating: shop.rating === null ? null : Number(shop.rating),
      orders: mine.length,
      cancelled,
      cancel_rate: percentOf(cancelled, mine.length),
      shipped: shipped.length,
      late,
      late_rate: percentOf(late, shipped.length),
      complaints: shop.help_requests + shop.reports,
    };
  });
  const sort = SORTABLE.includes(req.query.sort) ? req.query.sort : 'sales';
  const dir = req.query.dir === 'asc' ? 1 : -1;
  rows.sort((a, b) => compareForSort(a[sort], b[sort], dir) || a.shop_name.localeCompare(b.shop_name));
  res.json({ shops: rows, sort, dir: dir === 1 ? 'asc' : 'desc', definitions: METRIC_DEFINITIONS });
});

// Compares two values for sorting; an empty value (no data yet) always goes last.
function compareForSort(a, b, dir) {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === 'string') return dir * a.localeCompare(b);
  return dir * (a - b);
}

// ---------- Product search with filters ----------

// The one status the admin sees for a product (the first that fits, in this order).
const PRODUCT_STATUS_SQL = `CASE
    WHEN products.deleted = 1 THEN 'deleted'
    WHEN sellers.status = 'pending' THEN 'draft'
    WHEN products.hidden = 1 THEN 'hidden'
    WHEN sellers.status <> 'active' THEN 'shop_closed'
    WHEN products.active = 0 THEN 'switched_off'
    WHEN products.stock = 0 THEN 'sold_out'
    ELSE 'on_sale' END`;
const PRODUCT_STATUS_WORDS = {
  on_sale: 'On sale', sold_out: 'Sold out', switched_off: 'Switched off', hidden: 'Hidden',
  draft: 'Draft (shop waiting for approval)', shop_closed: 'Shop not open', deleted: 'Deleted',
};

// Admin: products from every shop, filtered by words (product or shop name), shop, category and status.
router.get('/api/admin/insights/products', adminOnly, async (req, res) => {
  const where = ['1 = 1'];
  const values = [];
  const search = auth.cleanSearch(req.query.search);
  if (search) {
    where.push("(search_text(products.name) LIKE ? ESCAPE '\\' OR search_text(sellers.shop_name) LIKE ? ESCAPE '\\')");
    values.push(auth.likePattern(search), auth.likePattern(search));
  }
  const shopId = auth.readId(String(req.query.shop || ''));
  if (shopId) { where.push('products.seller_id = ?'); values.push(shopId); }
  const categoryId = auth.readId(String(req.query.category || ''));
  if (categoryId) { where.push('products.category_id = ?'); values.push(categoryId); }
  const base = `
    SELECT products.id, products.name, products.photo, products.price, products.stock, products.low_stock_level, products.active,
           products.hidden, products.hidden_reason, products.deleted, products.created_at, categories.name AS category_name,
           sellers.shop_name, sellers.status AS shop_status, ${PRODUCT_STATUS_SQL} AS status
    FROM products JOIN sellers ON sellers.id = products.seller_id JOIN categories ON categories.id = products.category_id
    WHERE ${where.join(' AND ')}`;
  const counts = {};
  for (const row of await db.all(`SELECT status, COUNT(*) AS n FROM (${base}) AS found GROUP BY status`, ...values)) counts[row.status] = row.n;
  const status = Object.hasOwn(PRODUCT_STATUS_WORDS, req.query.status) ? req.query.status : '';
  const rows = await db.all(`SELECT * FROM (${base}) AS found ${status ? 'WHERE status = ?' : ''}
    ORDER BY lower(shop_name), lower(name) LIMIT ?`, ...values, ...(status ? [status] : []), MOST_ROWS + 1);
  res.json({
    products: rows.slice(0, MOST_ROWS).map((row) => ({
      ...row, low: row.deleted === 0 && row.stock <= row.low_stock_level, photo_url: photoUrl(row.photo), status_words: PRODUCT_STATUS_WORDS[row.status],
    })),
    more: rows.length > MOST_ROWS,
    counts,
    statuses: PRODUCT_STATUS_WORDS,
    shops: await db.all('SELECT id, shop_name FROM sellers ORDER BY lower(shop_name)'),
    categories: await db.all('SELECT id, name FROM categories WHERE merged_into IS NULL ORDER BY lower(name)'),
  });
});

// ---------- Order search, commission breakdown and the platform's revenue ----------

// Commission given back on returns: the returns work (table return_requests) keeps, per return, the commission the
// platform gives back; it counts once the return is refunded. Without that table it is 0, and the page says so.
async function commissionReversed(customerOrderIds) {
  const table = await db.get("SELECT to_regclass('return_requests') IS NOT NULL AS found");
  if (!table.found) return { amount: 0, tracked: false, byPart: {} };
  const rows = await db.all(`SELECT seller_order_id, COALESCE(SUM(commission_reversed), 0) AS amount FROM return_requests
    WHERE status = 'refunded' ${customerOrderIds ? 'AND seller_order_id IN (SELECT id FROM seller_orders WHERE customer_order_id = ANY(?))' : ''}
    GROUP BY seller_order_id`, ...(customerOrderIds ? [customerOrderIds] : []));
  const byPart = {};
  let amount = 0;
  for (const row of rows) { byPart[row.seller_order_id] = row.amount; amount += row.amount; }
  return { amount, tracked: true, byPart };
}

// The platform's revenue for some parts (all of them, or those of some orders): commission earned on delivered parts,
// minus commission given back on returns; also the commission still waiting (parts not delivered yet) and refunds.
async function revenueTotals(customerOrderIds) {
  const only = customerOrderIds ? 'AND seller_orders.customer_order_id = ANY(?)' : '';
  const value = customerOrderIds ? [customerOrderIds] : [];
  const delivered = await db.get(`SELECT COALESCE(SUM(commission), 0) AS commission, COALESCE(SUM(${PART_TOTAL}), 0) AS sales, COUNT(*) AS n
    FROM seller_orders WHERE status = 'delivered' ${only}`, ...value);
  const waiting = await db.get(`SELECT COALESCE(SUM(commission), 0) AS n FROM seller_orders
    WHERE status NOT IN ('delivered', 'rejected', 'cancelled', 'pending_payment') ${only}`, ...value);
  const refunded = await db.get(`SELECT COALESCE(SUM(refunds.amount), 0) AS n FROM refunds JOIN seller_orders ON seller_orders.id = refunds.seller_order_id
    WHERE 1 = 1 ${only}`, ...value);
  const reversed = await commissionReversed(customerOrderIds);
  // Refunds of returns that were paid back (online at once; cash on delivery once the admin marks it paid).
  const returnRefunds = reversed.tracked ? await db.get(`SELECT COALESCE(SUM(return_refunds.amount), 0) AS n FROM return_refunds
    JOIN seller_orders ON seller_orders.id = return_refunds.seller_order_id WHERE return_refunds.status = 'paid' ${only}`, ...value) : { n: 0 };
  return {
    delivered_sales: Number(delivered.sales),
    delivered_parts: delivered.n,
    commission_earned: Number(delivered.commission),
    commission_reversed: reversed.amount,
    reversals_tracked: reversed.tracked,
    platform_revenue: Number(delivered.commission) - reversed.amount,
    commission_waiting: Number(waiting.n),
    refunded: Number(refunded.n) + Number(returnRefunds.n),
    byPart: reversed.byPart,
  };
}

// Admin: search orders by order code, the customer's name, email or phone, and/or a shop. Newest first, at most 200,
// each with every part's commission breakdown; plus the platform's revenue for all orders and for the ones found.
router.get('/api/admin/insights/orders', adminOnly, async (req, res) => {
  const where = ['1 = 1'];
  const values = [];
  const search = auth.cleanSearch(req.query.q);
  if (search) {
    const pattern = auth.likePattern(search);
    const digits = search.replace(/\D/g, '');
    where.push(`(search_text(code) LIKE ? ESCAPE '\\' OR search_text(customer_name) LIKE ? ESCAPE '\\' OR search_text(email) LIKE ? ESCAPE '\\'
      ${digits.length >= 3 ? 'OR phone LIKE ?' : ''})`);
    values.push(pattern, pattern, pattern, ...(digits.length >= 3 ? [`%${digits}%`] : []));
  }
  const shopId = auth.readId(String(req.query.shop || ''));
  if (shopId) {
    where.push('EXISTS (SELECT 1 FROM seller_orders WHERE seller_orders.customer_order_id = customer_orders.id AND seller_orders.seller_id = ?)');
    values.push(shopId);
  }
  const filtered = Boolean(search || shopId);
  const ids = (await db.all(`SELECT id FROM customer_orders WHERE ${where.join(' AND ')} ORDER BY id DESC`, ...values)).map((row) => row.id);
  const shown = ids.slice(0, MOST_ROWS);
  const found = filtered ? await revenueTotals(ids) : null;
  const all = await revenueTotals(null);
  const orders = [];
  for (const id of shown) orders.push(await orderWithBreakdown(id, (found || all).byPart));
  delete all.byPart;
  if (found) delete found.byPart;
  res.json({
    orders, found: ids.length, more: ids.length > MOST_ROWS, totals_all: all, totals_found: found,
    shops: await db.all('SELECT id, shop_name FROM sellers ORDER BY lower(shop_name)'),
  });
});

// One order as the admin Orders page draws it, with each part's commission breakdown.
async function orderWithBreakdown(customerOrderId, reversedByPart) {
  const order = await db.get('SELECT * FROM customer_orders WHERE id = ?', customerOrderId);
  const returns = (await db.get("SELECT to_regclass('return_refunds') IS NOT NULL AS found")).found;
  const returnRefunded = returns
    ? "+ (SELECT COALESCE(SUM(amount), 0) FROM return_refunds WHERE return_refunds.seller_order_id = seller_orders.id AND return_refunds.status = 'paid')" : '';
  const parts = await db.all(`
    SELECT seller_orders.*, sellers.shop_name,
      (SELECT COALESCE(SUM(amount), 0) FROM refunds WHERE refunds.seller_order_id = seller_orders.id) ${returnRefunded} AS refunded
    FROM seller_orders JOIN sellers ON sellers.id = seller_orders.seller_id
    WHERE seller_orders.customer_order_id = ? ORDER BY lower(sellers.shop_name), seller_orders.id`, customerOrderId);
  const views = [];
  for (const part of parts) {
    const total = part.items_total + part.shipping + part.gift_wrap;
    const reversed = reversedByPart[part.id] || 0;
    views.push({
      id: part.id, shop_name: part.shop_name, status: part.status, reason: part.reason, courier: part.courier,
      tracking_number: part.tracking_number, payment_status: part.payment_status,
      items_total: part.items_total, shipping: part.shipping, gift_wrap: part.gift_wrap, total,
      commission_bps: part.commission_bps, commission: part.commission,
      shop_share: total - part.commission,
      refunded: Number(part.refunded),
      commission_reversed: reversed,
      // The commission the platform keeps from this part: only once it is delivered, minus anything given back.
      platform_keeps: part.status === 'delivered' ? part.commission - reversed : 0,
      items: await db.all('SELECT name, unit_price, quantity, line_total FROM order_items WHERE seller_order_id = ? ORDER BY id', part.id),
      history: await db.all('SELECT status, by_role, at FROM status_log WHERE seller_order_id = ? ORDER BY id', part.id),
    });
  }
  return {
    id: order.id, code: order.code, created_at: order.created_at, customer_name: order.customer_name, phone: order.phone,
    email: order.email, address: order.address, payment_method: order.payment_method, items_total: order.items_total,
    shipping_total: order.shipping_total, gift_wrap_total: order.gift_wrap_total, grand_total: order.grand_total,
    platform_keeps: views.reduce((sum, part) => sum + part.platform_keeps, 0),
    parts: views,
  };
}

// ---------- Customers ----------

// Admin: customer accounts (once customers can sign up) and guest buyers grouped by email from their orders.
// A guest is not an account: it is only the email typed at checkout. Search by name, email or phone.
router.get('/api/admin/customers', adminOnly, async (req, res) => {
  const search = auth.cleanSearch(req.query.search);
  const pattern = auth.likePattern(search);
  const linked = await hasColumn('customer_orders', 'customer_id');
  const hasName = await hasColumn('users', 'name');
  const hasPhone = await hasColumn('users', 'phone');
  const spent = `(SELECT COALESCE(SUM(${PART_TOTAL}), 0) FROM seller_orders WHERE seller_orders.customer_order_id = customer_orders.id
    AND seller_orders.status NOT IN ('pending_payment', 'cancelled', 'rejected'))`;
  const accounts = await db.all(`
    SELECT users.id, users.email, ${hasName ? 'users.name' : "''"} AS name, ${hasPhone ? 'users.phone' : "''"} AS phone, users.created_at,
      ${linked ? '(SELECT COUNT(*) FROM customer_orders WHERE customer_orders.customer_id = users.id)' : '0'} AS orders,
      ${linked ? `(SELECT COALESCE(SUM(${spent}), 0) FROM customer_orders WHERE customer_orders.customer_id = users.id)` : '0'} AS spent
    FROM users WHERE users.role = 'customer'
      AND (search_text(users.email) LIKE ? ESCAPE '\\' ${hasName ? "OR search_text(users.name) LIKE ? ESCAPE '\\'" : ''} ${hasPhone ? 'OR users.phone LIKE ?' : ''})
    ORDER BY users.id DESC LIMIT ?`, pattern, ...(hasName ? [pattern] : []), ...(hasPhone ? [pattern] : []), MOST_ROWS);
  const guests = await db.all(`
    SELECT lower(email) AS email, (array_agg(customer_name ORDER BY id DESC))[1] AS name, (array_agg(phone ORDER BY id DESC))[1] AS phone,
      COUNT(*) AS orders, COALESCE(SUM(${spent}), 0) AS spent, MAX(created_at) AS last_order_at
    FROM customer_orders
    WHERE ${linked ? 'customer_id IS NULL AND' : ''} (search_text(email) LIKE ? ESCAPE '\\' OR search_text(customer_name) LIKE ? ESCAPE '\\' OR phone LIKE ?)
    GROUP BY lower(email) ORDER BY MAX(id) DESC LIMIT ?`, pattern, pattern, pattern, MOST_ROWS);
  const accountCount = (await db.get("SELECT COUNT(*) AS n FROM users WHERE role = 'customer'")).n;
  res.json({
    accounts: accounts.map((row) => ({ ...row, spent: Number(row.spent) })),
    account_count: accountCount,
    accounts_supported: linked,
    guests: guests.map((row) => ({ ...row, spent: Number(row.spent) })),
  });
});

// Admin: one customer's orders: an account (?account=<id>) or a guest email (?email=...). Newest 50.
router.get('/api/admin/customers/orders', adminOnly, async (req, res) => {
  const accountId = auth.readId(String(req.query.account || ''));
  const email = auth.cleanEmail(req.query.email);
  let rows;
  if (accountId) {
    if (!(await hasColumn('customer_orders', 'customer_id'))) throw new HttpError(404, 'No customer accounts yet.');
    rows = await db.all('SELECT id, code, created_at, grand_total, payment_method FROM customer_orders WHERE customer_id = ? ORDER BY id DESC LIMIT 50', accountId);
  } else if (auth.isValidEmail(email)) {
    const linked = await hasColumn('customer_orders', 'customer_id');
    rows = await db.all(`SELECT id, code, created_at, grand_total, payment_method FROM customer_orders
      WHERE lower(email) = ? ${linked ? 'AND customer_id IS NULL' : ''} ORDER BY id DESC LIMIT 50`, email);
  } else {
    throw new HttpError(400, 'Please choose a customer from the list.');
  }
  const orders = [];
  for (const row of rows) {
    const parts = await db.all(`SELECT sellers.shop_name, seller_orders.status FROM seller_orders JOIN sellers ON sellers.id = seller_orders.seller_id
      WHERE seller_orders.customer_order_id = ? ORDER BY lower(sellers.shop_name)`, row.id);
    orders.push({ ...row, parts });
  }
  res.json({ orders });
});

// ---------- G15: the commission calculator ----------

// Anyone (the admin's Commissions page, the Sell with us page): an items amount and a rate in, the commission and what
// the shop gets out, by the same rules as real orders (whole paise; commission on the items only, exactly half a paisa
// rounds up). Shipping is optional and is never charged commission. No data is read; it is only arithmetic.
router.get('/api/commission-calculator', async (req, res) => {
  const amount = paiseFromRupeesText(String(req.query.amount ?? ''));
  if (amount === null || amount < 1) throw new HttpError(400, 'Enter the items amount in rupees, like 1000 or 999.50.');
  const shippingText = String(req.query.shipping ?? '').trim();
  const shipping = shippingText === '' ? 0 : paiseFromRupeesText(shippingText);
  if (shipping === null) throw new HttpError(400, 'Enter the shipping in rupees, like 40, or leave it empty.');
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(String(req.query.percent ?? '').trim());
  const bps = match ? Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0')) : NaN;
  if (!Number.isInteger(bps) || bps > 10000) throw new HttpError(400, 'Enter a rate from 0 to 100 percent, like 10 or 8.5.');
  const commission = commissionFor(amount, bps);
  res.json({ amount, shipping, bps, commission, shop_gets: amount + shipping - commission });
});

module.exports = router;
