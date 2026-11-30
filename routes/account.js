// routes/account.js - customer accounts: sign up, the account page's data, orders kept in the account, and the
// wishlist saved to the account. Checking out as a guest still works; an account is optional.
// Every route here (apart from sign-up) needs a logged-in CUSTOMER: a visitor gets 401, a seller or the admin 403.
const express = require('express');
const { db, nowIso, photoUrl } = require('../db');
const auth = require('../auth');
const { HttpError } = auth;
const { sendPage, pageTitle } = require('../pages');
const { productAddress } = require('./storefront');

const router = express.Router();

const CUSTOMER_HINT = 'bl_customer'; // a plain cookie (no secret in it) that tells the pages "a customer is logged in"
const MAX_SAVED = 200;               // at most this many saved products per account
const requireCustomer = auth.requireRole('customer');

// Tells the pages a customer is logged in (so they ask for the account only then). It holds no secret: every
// account answer still checks the real httpOnly session cookie.
function setCustomerHint(res, on) {
  if (on) res.cookie(CUSTOMER_HINT, '1', { sameSite: 'lax', path: '/', maxAge: 8 * 3600 * 1000, secure: process.env.COOKIE_SECURE === '1' });
  else res.clearCookie(CUSTOMER_HINT, { sameSite: 'lax', path: '/' });
}

// ---------- Pages ----------

// The sign-up page and the account page (the account page's data needs a customer login; the page itself is plain).
router.get('/signup', async (req, res) => {
  await sendPage(res, 'signup.html', { title: pageTitle('Create an account'), description: 'Create an account to keep your orders and saved products in one place.' });
});
router.get('/account', async (req, res) => {
  await sendPage(res, 'account.html', { title: pageTitle('Your account'), description: 'Your details, orders and saved products.' });
});

// ---------- Sign up ----------

// Reads and checks the sign-up form. Returns { name, email, password } or throws 400 with every problem named.
function readSignup(body) {
  const name = auth.cleanText(body.name);
  const email = auth.cleanEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  const fields = {};
  if (name.length < 2 || name.length > 60) fields.name = 'Please enter your name (2 to 60 characters).';
  if (!auth.isValidEmail(email)) fields.email = 'Please enter a valid email, like name@example.com.';
  if (password.length < 8 || password.length > 100) fields.password = 'Please choose a password of 8 to 100 characters.';
  return { name, email, password, fields };
}

// Creates a customer account and logs it in.
router.post('/api/customers/signup', async (req, res) => {
  const { name, email, password, fields } = readSignup(req.body || {});
  if (Object.keys(fields).length > 0) return res.status(400).json({ error: 'Please check the details marked below.', fields });
  const used = await db.get('SELECT 1 AS found FROM users WHERE email = ?', email);
  if (used) return res.status(409).json({ error: 'This email already has an account. Log in instead.', fields: { email: 'This email already has an account.' } });
  let userId;
  try {
    userId = (await db.get(
      "INSERT INTO users (email, password_hash, role, seller_id, name, created_at) VALUES (?, ?, 'customer', NULL, ?, ?) RETURNING id",
      email, auth.hashPassword(password), name, nowIso())).id;
  } catch (error) {
    if (error.code === 'UNIQUE_VIOLATION') throw new HttpError(409, 'This email already has an account. Log in instead.');
    throw error;
  }
  await auth.startSession(res, userId);
  setCustomerHint(res, true);
  res.status(201).json({ ok: true, redirect: '/account' });
});

// ---------- The account ----------

// The customer's own details: { name, email, order_count, saved_count }.
router.get('/api/account', requireCustomer, async (req, res) => {
  const me = await db.get('SELECT name, email FROM users WHERE id = ?', req.user.id);
  const orders = await db.get('SELECT COUNT(*) AS n FROM customer_orders WHERE user_id = ?', req.user.id);
  const saved = await db.get('SELECT COUNT(*) AS n FROM wishlist WHERE user_id = ?', req.user.id);
  res.json({ name: me.name, email: me.email, order_count: Number(orders.n), saved_count: Number(saved.n) });
});

// The orders kept in this account, newest first (at most 100): code, tracking token, total and when.
// The tracking token is the customer's own private link to each order.
router.get('/api/account/orders', requireCustomer, async (req, res) => {
  const rows = await db.all(`
    SELECT code, tracking_token, grand_total, created_at FROM customer_orders
    WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 100`, req.user.id);
  res.json({ orders: rows.map((row) => ({ code: row.code, token: row.tracking_token, total: row.grand_total, at: row.created_at })) });
});

// Keeps guest orders placed in this browser in the account. The tracking tokens prove they are the customer's own
// (only someone with the private link has one). An order already kept by another account is never moved.
router.post('/api/account/orders/keep', requireCustomer, async (req, res) => {
  const tokens = Array.isArray((req.body || {}).tokens) ? req.body.tokens.slice(0, 50) : [];
  let kept = 0;
  for (const token of tokens) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) continue;
    const row = await db.get('UPDATE customer_orders SET user_id = ? WHERE tracking_token = ? AND user_id IS NULL RETURNING id', req.user.id, token);
    if (row) kept += 1;
  }
  res.json({ ok: true, kept });
});

// ---------- The wishlist ----------

// The saved products customers may still see (with what a card needs), newest saved first.
router.get('/api/account/wishlist', requireCustomer, async (req, res) => {
  const rows = await db.all(`
    SELECT products.id, products.name, products.price, products.photo, products.stock, products.size_label,
           sellers.shop_name, sellers.city
    FROM wishlist
    JOIN products ON products.id = wishlist.product_id
    JOIN sellers ON sellers.id = products.seller_id
    WHERE wishlist.user_id = ? AND products.active = 1 AND products.deleted = 0 AND products.hidden = 0 AND sellers.status = 'active'
    ORDER BY wishlist.created_at DESC`, req.user.id);
  const ids = (await db.all('SELECT product_id FROM wishlist WHERE user_id = ?', req.user.id)).map((row) => row.product_id);
  res.json({
    ids, // every saved product id, also ones that are not for sale right now (the hearts stay filled)
    products: rows.map((row) => ({
      id: row.id, name: row.name, price: row.price, size_label: row.size_label, shop_name: row.shop_name, city: row.city,
      photo_url: photoUrl(row.photo), url: productAddress(row), sold_out: row.stock <= 0,
    })),
  });
});

// A product id from the address that customers may save (not deleted). 404 otherwise.
async function savableProductId(text) {
  const id = auth.readId(text);
  const product = id ? await db.get('SELECT id FROM products WHERE id = ? AND deleted = 0', id) : null;
  if (!product) throw new HttpError(404, 'This product is not available.');
  return product.id;
}

// How many products this account has saved.
async function savedCount(userId) {
  return Number((await db.get('SELECT COUNT(*) AS n FROM wishlist WHERE user_id = ?', userId)).n);
}

// Saves one product to the wishlist (saving it twice changes nothing).
router.put('/api/account/wishlist/:productId', requireCustomer, async (req, res) => {
  const productId = await savableProductId(req.params.productId);
  if (await savedCount(req.user.id) >= MAX_SAVED) throw new HttpError(400, `You can save up to ${MAX_SAVED} products. Remove some first.`);
  await db.run('INSERT INTO wishlist (user_id, product_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', req.user.id, productId, nowIso());
  res.json({ ok: true });
});

// Removes one product from the wishlist.
router.delete('/api/account/wishlist/:productId', requireCustomer, async (req, res) => {
  const productId = auth.readId(req.params.productId);
  if (productId) await db.run('DELETE FROM wishlist WHERE user_id = ? AND product_id = ?', req.user.id, productId);
  res.json({ ok: true });
});

// Adds the products saved in this browser before logging in (ids that do not exist are skipped).
router.post('/api/account/wishlist/merge', requireCustomer, async (req, res) => {
  const given = Array.isArray((req.body || {}).ids) ? req.body.ids : [];
  const ids = [...new Set(given.filter((id) => Number.isSafeInteger(id) && id > 0))].slice(0, MAX_SAVED);
  let room = MAX_SAVED - await savedCount(req.user.id);
  for (const id of ids) {
    if (room <= 0) break;
    const added = await db.get(`
      INSERT INTO wishlist (user_id, product_id, created_at)
      SELECT ?, id, ? FROM products WHERE id = ? AND deleted = 0
      ON CONFLICT DO NOTHING RETURNING product_id`, req.user.id, nowIso(), id);
    if (added) room -= 1;
  }
  res.json({ ok: true });
});

module.exports = router;
module.exports.setCustomerHint = setCustomerHint;
