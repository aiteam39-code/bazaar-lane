// routes/account.js - customer accounts: create an account, the account page's details, the orders placed while
// signed in, the saved address and the wishlist saved to the account.
// Guests can still shop and check out without an account, exactly as before. Every /api/account route is for
// customers only: a visitor gets 401, a seller or the admin gets 403 (their logins are for running shops).
const express = require('express');
const { db, nowIso, photoUrl } = require('../db');
const auth = require('../auth');
const { sendPage, pageTitle, slugify, MARKETPLACE_NAME } = require('../pages');

const router = express.Router();
const { HttpError } = auth;

const MOST_WISHLIST = 200;   // the most products one wishlist may hold
const MOST_ORDERS_SHOWN = 50; // the account page lists the newest 50 orders

// Only a signed-in customer. 401 when nobody is signed in, 403 for a seller or the admin.
const requireCustomer = auth.requireRole('customer');

// ---------- Pages ----------

// The account page: the customer's orders, wishlist and details (it asks a visitor to sign in).
router.get('/account', async (req, res) => {
  await sendPage(res, 'account.html', {
    title: pageTitle('Your account'),
    description: `Your orders, wishlist and saved details on ${MARKETPLACE_NAME}.`,
  });
});

// The "Create an account" page.
router.get('/register', async (req, res) => {
  await sendPage(res, 'register.html', {
    title: pageTitle('Create an account'),
    description: `Create a free ${MARKETPLACE_NAME} account to keep your orders and wishlist in one place.`,
  });
});

// ---------- Creating an account ----------

// Creates a customer account (name, email, password, optional phone), signs the customer in and answers where to go.
router.post('/api/account/register', async (req, res) => {
  const body = req.body || {};
  const form = readNewAccount(body);
  const fields = form.fields;
  if (!fields.email && await db.get('SELECT 1 FROM users WHERE email = ?', form.email)) {
    fields.email = 'An account with this email already exists. Log in instead.';
  }
  if (Object.keys(fields).length > 0) return res.status(400).json({ error: 'Please check the details marked below.', fields });

  let userId;
  try {
    userId = Number((await db.run(`
      INSERT INTO users (email, password_hash, role, seller_id, name, phone, created_at)
      VALUES (?, ?, 'customer', NULL, ?, ?, ?) RETURNING id`,
    form.email, auth.hashPassword(form.password), form.name, form.phone, nowIso())).lastInsertRowid);
  } catch (err) {
    if (err.code !== 'UNIQUE_VIOLATION') throw err;
    return res.status(400).json({ error: 'Please check the details marked below.',
      fields: { email: 'An account with this email already exists. Log in instead.' } });
  }
  await auth.startSession(res, userId);
  res.status(201).json({ ok: true, role: 'customer', redirect: '/account' });
});

// Name (2 to 60), email, password (8 to 100) and an optional 10-digit mobile number. Returns the clean values and
// { field: message } for every field that is wrong (all of them at once).
function readNewAccount(body) {
  const fields = {};
  const name = readName(body.name);
  if (!name) fields.name = 'Enter your name (2 to 60 characters).';
  const email = auth.cleanEmail(body.email);
  if (!auth.isValidEmail(email)) fields.email = 'Enter a valid email, like name@example.com.';
  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < 8 || password.length > 100) fields.password = 'Choose a password of 8 to 100 characters.';
  const phone = readOptionalPhone(body.phone);
  if (phone === null) fields.phone = 'Enter a 10-digit mobile number that starts with 6, 7, 8 or 9, or leave it empty.';
  return { name, email, password, phone, fields };
}

// A name on one line, 2 to 60 characters, or '' when it is not right.
function readName(value) {
  const name = auth.cleanText(value).replace(/\s+/g, ' ');
  return name.length >= 2 && name.length <= 60 ? name : '';
}

// '' when empty, the 10 digits when right, null when typed but wrong.
function readOptionalPhone(value) {
  const phone = auth.cleanPhone(value).replace(/^\+91/, '');
  if (phone === '') return '';
  return /^[6-9]\d{9}$/.test(phone) ? phone : null;
}

// ---------- Who is signed in (for the header) ----------

// Says whether a customer is signed in, and their first name. Never an error, so the header can ask on every page.
// A seller or the admin is not signed in as a customer.
router.get('/api/account/status', async (req, res) => {
  if (!req.user || req.user.role !== 'customer') {
    return res.json({ signed_in: false, staff: Boolean(req.user) });
  }
  const me = await db.get('SELECT name FROM users WHERE id = ?', req.user.id);
  res.json({ signed_in: true, first_name: firstName(me.name) });
});

// "Asha Rao" -> "Asha".
function firstName(name) {
  return String(name || '').split(' ')[0] || '';
}

// ---------- The account's details ----------

// The signed-in customer's name, email, phone and saved address (the checkout page fills its boxes from it).
router.get('/api/account', requireCustomer, async (req, res) => {
  const me = await db.get('SELECT email, name, phone, saved_address, created_at FROM users WHERE id = ?', req.user.id);
  res.json({ email: me.email, name: me.name, phone: me.phone, address: readSavedAddress(me.saved_address), created_at: me.created_at });
});

// Changes the customer's name and phone (the email is the login and stays).
router.put('/api/account', requireCustomer, async (req, res) => {
  const body = req.body || {};
  const fields = {};
  const name = readName(body.name);
  if (!name) fields.name = 'Enter your name (2 to 60 characters).';
  const phone = readOptionalPhone(body.phone);
  if (phone === null) fields.phone = 'Enter a 10-digit mobile number that starts with 6, 7, 8 or 9, or leave it empty.';
  if (Object.keys(fields).length > 0) return res.status(400).json({ error: 'Please check the details marked below.', fields });
  await db.run('UPDATE users SET name = ?, phone = ? WHERE id = ?', name, phone, req.user.id);
  res.json({ ok: true, message: 'Your details are saved.' });
});

// Forgets the saved delivery address.
router.delete('/api/account/address', requireCustomer, async (req, res) => {
  await db.run("UPDATE users SET saved_address = '' WHERE id = ?", req.user.id);
  res.json({ ok: true, message: 'The saved address is removed.' });
});

// The saved address as { house, street, city, state, pin }, or null.
function readSavedAddress(text) {
  if (!text) return null;
  try {
    const saved = JSON.parse(text);
    const parts = ['house', 'street', 'city', 'state', 'pin'];
    return saved && parts.every((part) => typeof saved[part] === 'string') ? pick(saved, parts) : null;
  } catch (e) {
    return null;
  }
}

// Only these keys of an object.
function pick(object, keys) {
  return Object.fromEntries(keys.map((key) => [key, object[key]]));
}

// Saves the address of an order the customer just placed (the checkout calls this). Only a signed-in customer.
async function saveAddressForCustomer(userId, address) {
  const parts = pick(address, ['house', 'street', 'city', 'state', 'pin']);
  await db.run("UPDATE users SET saved_address = ? WHERE id = ? AND role = 'customer'", JSON.stringify(parts), userId);
}

// ---------- Orders ----------

// The orders this customer placed while signed in, newest first: code, tracking link, date, how it was paid, the
// total, and each shop's part with its status and items. (Orders placed as a guest are found with "Find my orders".)
router.get('/api/account/orders', requireCustomer, async (req, res) => {
  const orders = await db.all(`
    SELECT id, code, tracking_token, payment_method, grand_total, created_at FROM customer_orders
    WHERE customer_id = ? ORDER BY id DESC LIMIT ?`, req.user.id, MOST_ORDERS_SHOWN);
  const answer = [];
  for (const order of orders) {
    const parts = await db.all(`
      SELECT seller_orders.id, seller_orders.status, sellers.shop_name
      FROM seller_orders JOIN sellers ON sellers.id = seller_orders.seller_id
      WHERE seller_orders.customer_order_id = ? ORDER BY sellers.shop_name`, order.id);
    for (const part of parts) {
      part.items = await db.all('SELECT name, quantity FROM order_items WHERE seller_order_id = ? ORDER BY id', part.id);
      delete part.id;
    }
    answer.push({
      code: order.code, token: order.tracking_token, tracking_url: '/track/' + order.tracking_token,
      payment_method: order.payment_method, grand_total: order.grand_total, created_at: order.created_at, parts,
    });
  }
  res.json({ orders: answer });
});

// ---------- The wishlist ----------

// The products in this customer's wishlist (newest first), with what a card needs and whether it can be bought.
router.get('/api/account/wishlist', requireCustomer, async (req, res) => {
  const rows = await db.all('SELECT product_id FROM wishlist WHERE user_id = ? ORDER BY created_at DESC, product_id DESC', req.user.id);
  const ids = rows.map((row) => row.product_id);
  res.json({ product_ids: ids, products: await wishlistProducts(ids) });
});

// For a guest's wishlist (kept in their browser): the same product details for a list of product numbers.
router.post('/api/wishlist/products', async (req, res) => {
  res.json({ products: await wishlistProducts(readProductIds((req.body || {}).product_ids)) });
});

// Saves one product in the wishlist (a product customers can see; saving it twice is fine).
router.put('/api/account/wishlist/:productId', requireCustomer, async (req, res) => {
  const productId = auth.readId(req.params.productId);
  if (!productId || !(await customerCanSee(productId))) throw new HttpError(404, 'This product is not available.');
  const count = (await db.get('SELECT COUNT(*) AS n FROM wishlist WHERE user_id = ?', req.user.id)).n;
  if (Number(count) >= MOST_WISHLIST) throw new HttpError(400, `Your wishlist holds ${MOST_WISHLIST} products, the most it can. Remove one first.`);
  await db.run('INSERT INTO wishlist (user_id, product_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING RETURNING user_id',
    req.user.id, productId, nowIso());
  res.json({ ok: true });
});

// Takes one product out of the wishlist.
router.delete('/api/account/wishlist/:productId', requireCustomer, async (req, res) => {
  const productId = auth.readId(req.params.productId);
  if (!productId) throw new HttpError(404, 'This product is not available.');
  await db.run('DELETE FROM wishlist WHERE user_id = ? AND product_id = ?', req.user.id, productId);
  res.json({ ok: true });
});

// After signing in: the products saved in this browser as a guest join the account's wishlist (nothing is lost and
// nothing is doubled). Answers with the whole list.
router.post('/api/account/wishlist/merge', requireCustomer, async (req, res) => {
  const ids = readProductIds((req.body || {}).product_ids);
  const now = nowIso();
  for (const productId of ids) {
    const count = (await db.get('SELECT COUNT(*) AS n FROM wishlist WHERE user_id = ?', req.user.id)).n;
    if (Number(count) >= MOST_WISHLIST) break;
    if (!(await customerCanSee(productId))) continue; // a product that is gone is simply not kept
    await db.run('INSERT INTO wishlist (user_id, product_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING RETURNING user_id',
      req.user.id, productId, now);
  }
  const rows = await db.all('SELECT product_id FROM wishlist WHERE user_id = ? ORDER BY created_at DESC, product_id DESC', req.user.id);
  res.json({ product_ids: rows.map((row) => row.product_id) });
});

// Product numbers sent by a page: whole numbers only, no doubles, at most 200.
function readProductIds(value) {
  if (!Array.isArray(value)) return [];
  const ids = value.filter((id) => Number.isSafeInteger(id) && id > 0);
  return [...new Set(ids)].slice(0, MOST_WISHLIST);
}

// True when customers may see this product (on sale, not deleted or hidden, its shop open). Sold-out ones count.
async function customerCanSee(productId) {
  return Boolean(await db.get(`
    SELECT 1 FROM products JOIN sellers ON sellers.id = products.seller_id
    WHERE products.id = ? AND products.active = 1 AND products.deleted = 0 AND products.hidden = 0 AND sellers.status = 'active'`,
  productId));
}

// The wishlist cards, in the order of ids: only products customers may see. sold_out says whether "Move to bag" works.
// Customers never get stock numbers, only few_left when 5 or fewer are left.
async function wishlistProducts(ids) {
  if (ids.length === 0) return [];
  const rows = await db.all(`
    SELECT products.id, products.name, products.price, NULLIF(products.photo, '') AS photo, products.size_label,
           CASE WHEN products.stock = 0 THEN 1 ELSE 0 END AS sold_out,
           CASE WHEN products.stock BETWEEN 1 AND 5 THEN products.stock END AS few_left,
           sellers.shop_name, sellers.slug AS shop_slug, sellers.city
    FROM products JOIN sellers ON sellers.id = products.seller_id
    WHERE products.id = ANY(?::int[]) AND products.active = 1 AND products.deleted = 0 AND products.hidden = 0
      AND sellers.status = 'active'`, ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.filter((id) => byId.has(id)).map((id) => {
    const { photo, ...row } = byId.get(id);
    return { ...row, sold_out: Number(row.sold_out) === 1, photo_url: photoUrl(photo), url: `/product/${row.id}-${slugify(row.name)}` };
  });
}

module.exports = router;
module.exports.saveAddressForCustomer = saveAddressForCustomer;
