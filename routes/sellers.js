// routes/sellers.js - seller sign-up, and the admin's Shops page (approve, reject, suspend, reactivate).
const express = require('express');
const { db, nowIso, photoUrl } = require('../db');
const auth = require('../auth');
const mail = require('../mail');
const { sendPage, pageTitle } = require('../pages');
const { rupees, paiseFromRupeesText, commissionFor } = require('../money');

const router = express.Router();
const { HttpError } = auth;

const SHOP_TABS = ['pending', 'active', 'suspended', 'rejected'];
const RETURN_CHOICES = [0, 7, 10, 15, 30]; // days to return a product (0 = no returns)
const MOST_SHIPPING = rupees(10000);     // a shipping fee or free-shipping limit is at most Rs 10,000
const MOST_PROFILE_TEXT = 1000; // the maker's story and "how it is made" are each at most 1000 characters
// The states and union territories of India, for the maker's state (Shop settings, the makers page's filter).
const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh',
  'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha',
  'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
  'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir',
  'Ladakh', 'Lakshadweep', 'Puducherry',
];

// What the admin may do to a shop: which statuses it can start from, the new status, and whether a reason is needed.
const SHOP_ACTIONS = {
  approve:    { from: ['pending', 'rejected'], to: 'active',    needsReason: false, done: 'approved' },
  reject:     { from: ['pending'],             to: 'rejected',  needsReason: true,  done: 'rejected' },
  suspend:    { from: ['active'],              to: 'suspended', needsReason: true,  done: 'suspended' },
  reactivate: { from: ['suspended'],           to: 'active',    needsReason: false, done: 'reactivated' },
};

// Shop statuses in plain words, for messages.
const SHOP_STATUS_WORDS = { pending: 'waiting for approval', active: 'live', rejected: 'not approved', suspended: 'suspended' };

// What the admin can do with a shop in this status, as a next step: "You can approve or reject it."
function nextShopStep(status) {
  const allowed = Object.keys(SHOP_ACTIONS).filter((name) => SHOP_ACTIONS[name].from.includes(status));
  if (allowed.length === 0) return 'Choose another action.';
  return `You can ${allowed.join(' or ')} it.`;
}

// A new shop starts with these shipping settings. The seller can change them in Shop settings (sector 2).
const NEW_SHOP_SHIPPING_FEE = rupees(50);
const NEW_SHOP_FREE_SHIPPING_OVER = rupees(499);

// The seller sign-up page, sent by the server like every customer page, so it wears the same look (and season) as
// the storefront and gets its own title and description.
router.get('/seller/signup.html', async (req, res) => {
  await sendPage(res, 'seller/signup.html', {
    title: pageTitle('Open your shop'),
    description: 'Open your own shop on Bazaar Lane: sign up with your shop name, email and phone. We check every new shop, usually within a day.',
  });
});

// Seller sign-up: shop name, email, password and a 10-digit phone. The shop starts as pending, and the seller is logged in.
router.post('/api/sellers/signup', async (req, res) => {
  const form = readSignupForm(req.body || {});
  const userId = await createPendingShop(form);
  await autoApproveNewShop(userId); // shops go live at once, unless the admin switched auto-approval off
  await auth.startSession(res, userId);
  res.status(201).json({ ok: true, redirect: '/seller/' });
});

// Auto-approval (the owner's choice on 2026-12-01): a new shop goes live as soon as it signs up. The admin can still
// reject or suspend it later. Setting auto_approve_shops = '0' in the settings table switches this off again.
async function autoApproveNewShop(userId) {
  const setting = await db.get("SELECT value FROM settings WHERE key = 'auto_approve_shops'");
  if (setting && setting.value === '0') return;
  const user = await db.get('SELECT seller_id FROM users WHERE id = ?', userId);
  if (!user || !user.seller_id) return;
  await db.tx(async () => {
    const result = await db.run("UPDATE sellers SET status = 'active', status_reason = NULL WHERE id = ? AND status = 'pending'", user.seller_id);
    if (result.changes === 1) await markApproved(user.seller_id);
  });
  await mail.sendShopDecision(user.seller_id, true);
}

// Admin: the shops in one tab (pending, active, suspended or rejected), and how many shops each tab has.
router.get('/api/admin/shops', auth.requireRole('admin'), async (req, res) => {
  const tab = SHOP_TABS.includes(req.query.tab) ? req.query.tab : 'pending';
  // Pending: the shop that has waited longest comes first. Other tabs: A to Z.
  const order = tab === 'pending' ? 'sellers.created_at ASC' : 'sellers.shop_name COLLATE NOCASE ASC';
  const shops = await db.all(`
    SELECT sellers.id, sellers.shop_name, sellers.slug, sellers.phone, sellers.status,
           sellers.status_reason, sellers.created_at, users.email, ${PAYOUT_COLUMNS}
    FROM sellers LEFT JOIN users ON users.seller_id = sellers.id
    WHERE sellers.status = ?
    ORDER BY ${order}`, tab);
  res.json({ tab, counts: await countShopsByStatus(), shops: shops.map(withMaskedPayoutDetails) });
});

// Admin: approve, reject (reason needed), suspend (reason needed) or reactivate one shop.
router.post('/api/admin/shops/:id/:action', auth.requireRole('admin'), async (req, res) => {
  const actionName = req.params.action;
  if (!Object.hasOwn(SHOP_ACTIONS, actionName)) throw new HttpError(404, 'That action does not exist.');
  const action = SHOP_ACTIONS[actionName];
  const shop = await findShop(req.params.id);
  const reason = auth.cleanText((req.body || {}).reason);

  if (!action.from.includes(shop.status)) {
    throw new HttpError(400, `${shop.shop_name} is ${SHOP_STATUS_WORDS[shop.status]}, so it cannot be ${action.done}. ${nextShopStep(shop.status)}`);
  }
  if (action.needsReason && !reason) throw new HttpError(400, `Please give a reason to ${actionName} this shop.`);
  if (reason.length > 200) throw new HttpError(400, 'The reason must be 200 characters or fewer.');

  // Only changes the shop if its status is still what we checked, in case two admins click at once.
  await db.tx(async () => {
    const result = await db.run('UPDATE sellers SET status = ?, status_reason = ? WHERE id = ? AND status = ?',
      action.to, action.needsReason ? reason : null, shop.id, shop.status);
    if (result.changes !== 1) throw new HttpError(409, 'This shop just changed. Please look again.');
    if (actionName === 'approve') await markApproved(shop.id);
  });
  if (actionName === 'approve') await mail.sendShopDecision(shop.id, true);
  if (actionName === 'reject') await mail.sendShopDecision(shop.id, false, reason);
  await require('../audit').logAudit(req, 'shop.' + actionName, `shop ${shop.id} (${shop.shop_name})`, { from: shop.status, to: action.to, reason: reason || undefined });

  res.json({ ok: true, status: action.to, message: `${shop.shop_name} is now ${action.to}.` });
});

// Seller: their own shop settings and payout details (a suspended shop may look; a pending shop may get ready).
router.get('/api/seller/shop', auth.requireSeller('active', 'suspended', 'pending'), async (req, res) => {
  const payout = await db.get(`SELECT ${PAYOUT_COLUMNS} FROM sellers WHERE id = ?`, req.shop.id);
  res.json({ shop: await shopSettings(req.shop.id), payout, return_choices: RETURN_CHOICES, states: INDIAN_STATES });
});

// Seller: change their shop's name, description, city, dispatch days, return window, shipping fee and free-shipping
// limit. The web address (slug) never changes. Old orders keep what was copied into them. A pending shop may get its
// settings ready too; it still only goes live when the admin approves it.
router.put('/api/seller/shop', auth.requireSeller('active', 'pending'), async (req, res) => {
  const form = readShopSettings(req.body || {});
  const sameName = await db.get('SELECT id FROM sellers WHERE lower(shop_name) = lower(?) AND id <> ?', form.shopName, req.shop.id);
  if (sameName) throw new HttpError(409, 'Another shop already has this name. Please choose another name.');
  await db.run(`
    UPDATE sellers SET shop_name = ?, description = ?, city = ?, dispatch_days = ?, return_days = ?, shipping_fee = ?,
      free_shipping_over = ?, gift_wrap_price = ?, story = ?, how_made = ?, state = ?, maker_since = ? WHERE id = ?`,
    form.shopName, form.description, form.city, form.dispatchDays, form.returnDays, form.shippingFee,
      form.freeShippingOver, form.giftWrapPrice, form.story, form.howMade, form.state, form.makerSince, req.shop.id);
  res.json({ ok: true, shop: await shopSettings(req.shop.id), message: 'Your shop settings were saved.' });
});

// Seller: their own payout details: who gets paid, UPI ID or bank account + IFSC, PAN, GSTIN (optional), and the
// pickup address with its PIN. The server checks every format. Only this seller's own shop is changed.
router.put('/api/seller/payout-details', auth.requireSeller('active', 'pending', 'suspended'), async (req, res) => {
  const form = readPayoutDetails(req.body || {});
  await db.run(`
    UPDATE sellers SET payout_name = ?, payout_upi = ?, payout_account = ?, payout_ifsc = ?, pan = ?, gstin = ?,
      pickup_address = ?, pickup_pin = ? WHERE id = ?`,
    form.payout_name, form.payout_upi, form.payout_account, form.payout_ifsc, form.pan, form.gstin,
    form.pickup_address, form.pickup_pin, req.shop.id);
  res.json({ ok: true, payout: form, message: 'Your payout details were saved.' });
});

// The "Sell with us" page: the default commission, the early-bird offer (with how many places are left), when
// sellers are paid, and a worked example with the real default rate.
router.get('/api/sell-info', async (req, res) => {
  const setting = async (key) => Number((await db.get('SELECT value FROM settings WHERE key = ?', key)).value);
  const slots = await setting('early_bird_slots');
  const taken = (await db.get('SELECT COUNT(*) AS n FROM sellers WHERE early_bird = 1')).n;
  const defaultBps = await setting('default_commission_bps');
  res.json({
    hero_photo_url: await sellHeroPhoto(),
    payout_schedule: PAYOUT_SCHEDULE,
    example: payoutExample(defaultBps),
    default_commission_bps: defaultBps,
    early_bird: slots > 0 ? {
      slots, places_left: Math.max(slots - taken, 0), rate_bps: await setting('early_bird_bps'), days: await setting('early_bird_days'),
    } : null,
  });
});

// ---------- Helpers ----------

// When sellers are paid, in the words shown on /sell and on the Earnings page.
const PAYOUT_SCHEDULE = 'Paid every Monday for orders delivered the week before, minus the commission.';
const EXAMPLE_ORDER = rupees(1000); // the worked example: a ₹1,000 order

// A worked example with a real rate (paise): { order: 100000, rate_bps: 1000, commission: 10000, to_you: 90000 }.
function payoutExample(rateBps) {
  const commission = commissionFor(EXAMPLE_ORDER, rateBps);
  return { order: EXAMPLE_ORDER, rate_bps: rateBps, commission, to_you: EXAMPLE_ORDER - commission };
}

// The photo at the top of /sell: a product photo from a sample maker shop customers can see (Mithila Rang first), else
// any category tile photo. Null when there is none.
async function sellHeroPhoto() {
  const product = await db.get(`
    SELECT products.photo FROM products JOIN sellers ON sellers.id = products.seller_id
    WHERE sellers.status = 'active' AND products.active = 1 AND products.deleted = 0 AND products.hidden = 0
      AND products.photo IS NOT NULL AND products.photo <> ''
    ORDER BY (sellers.slug = 'mithila-rang') DESC, products.id LIMIT 1`);
  if (product) return photoUrl(product.photo);
  const category = await db.get("SELECT photo FROM categories WHERE photo IS NOT NULL AND photo <> '' ORDER BY id LIMIT 1");
  return category ? photoUrl(category.photo) : null;
}

// The payout detail columns (seller and admin only; never in any customer answer).
const PAYOUT_COLUMNS = 'sellers.payout_name, sellers.payout_upi, sellers.payout_account, sellers.payout_ifsc, sellers.pan, '
  + 'sellers.gstin, sellers.pickup_address, sellers.pickup_pin';

// The formats the server accepts (the same as the banks and the tax office use).
const PAYOUT_FORMATS = {
  ifsc: /^[A-Z]{4}0[A-Z0-9]{6}$/,
  pan: /^[A-Z]{5}[0-9]{4}[A-Z]$/,
  gstin: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/,
  upi: /^[\w.-]{2,}@[a-zA-Z]{2,}$/,
  account: /^\d{9,18}$/,
  pin: /^[1-9]\d{5}$/,
};

// Checks the payout details form and returns clean values. Every problem is listed at once, so the seller can fix
// them all in one go.
function readPayoutDetails(body) {
  const text = (value) => auth.cleanText(value).replace(/\s+/g, ' ');
  const upper = (value) => text(value).replace(/\s/g, '').toUpperCase();
  const form = {
    payout_name: text(body.payout_name),
    payout_upi: text(body.payout_upi).replace(/\s/g, ''),
    payout_account: text(body.payout_account).replace(/[\s-]/g, ''),
    payout_ifsc: upper(body.payout_ifsc),
    pan: upper(body.pan),
    gstin: upper(body.gstin),
    pickup_address: text(body.pickup_address),
    pickup_pin: text(body.pickup_pin).replace(/\s/g, ''),
  };
  const problems = [];
  if (form.payout_name.length < 2 || form.payout_name.length > 60) problems.push('Account holder name must be 2 to 60 characters.');
  if (!form.payout_upi && !form.payout_account) problems.push('Give a UPI ID, or a bank account number with its IFSC.');
  if (form.payout_upi && (form.payout_upi.length > 60 || !PAYOUT_FORMATS.upi.test(form.payout_upi))) problems.push('UPI ID must look like name@bank.');
  if (form.payout_account && !PAYOUT_FORMATS.account.test(form.payout_account)) problems.push('Bank account number must be 9 to 18 digits.');
  if (form.payout_account && !PAYOUT_FORMATS.ifsc.test(form.payout_ifsc)) problems.push('IFSC must be 11 characters, like SBIN0001234.');
  if (!form.payout_account && form.payout_ifsc) problems.push('Add the bank account number for this IFSC, or leave IFSC empty.');
  if (!PAYOUT_FORMATS.pan.test(form.pan)) problems.push('PAN must be 10 characters, like ABCDE1234F.');
  if (form.gstin && !PAYOUT_FORMATS.gstin.test(form.gstin)) problems.push('GSTIN must be 15 characters, like 22ABCDE1234F1Z5, or empty.');
  if (form.pickup_address.length < 10 || form.pickup_address.length > 300) problems.push('Pickup address must be 10 to 300 characters.');
  if (!PAYOUT_FORMATS.pin.test(form.pickup_pin)) problems.push('PIN code must be 6 digits and not start with 0, like 302001.');
  if (problems.length) throw new HttpError(400, problems.join(' '));
  return form;
}

// "ending 1234" for a bank account number: the admin sees only the last 4 digits.
function maskAccount(account) {
  return account ? 'ending ' + account.slice(-4) : '';
}

// A shop row for the admin, with its payout details grouped and the account number masked.
function withMaskedPayoutDetails(row) {
  const { payout_name, payout_upi, payout_account, payout_ifsc, pan, gstin, pickup_address, pickup_pin, ...shop } = row;
  const filled = Boolean(payout_name && (payout_upi || payout_account) && pan && pickup_pin);
  return {
    ...shop,
    payout_details: filled ? {
      name: payout_name, upi: payout_upi, account: maskAccount(payout_account), ifsc: payout_ifsc,
      pan, gstin, pickup_address, pickup_pin,
    } : null,
  };
}

// Checks the sign-up form and returns the cleaned values. Throws a plain message for the first problem.
function readSignupForm(body) {
  const shopName = auth.cleanText(body.shop_name).replace(/\s+/g, ' ');
  const email = auth.cleanEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  const phone = auth.cleanPhone(body.phone);

  if (shopName.length < 2 || shopName.length > 40) throw new HttpError(400, 'Shop name must be 2 to 40 characters.');
  const slug = makeSlug(shopName);
  if (!slug) throw new HttpError(400, 'Shop name needs at least one English letter or number.');
  if (!auth.isValidEmail(email)) throw new HttpError(400, 'Please enter a valid email, like name@example.com.');
  if (password.length < 8 || password.length > 100) throw new HttpError(400, 'Password must be 8 to 100 characters.');
  if (!auth.isValidPhone(phone)) throw new HttpError(400, 'Phone must be exactly 10 digits.');
  return { shopName, slug, email, password, phone };
}

// Turns a shop name into its web address: "Chilli Lane Pantry" -> "chilli-lane-pantry".
function makeSlug(shopName) {
  return shopName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// Saves the new pending shop and its login together (both or neither). Returns the new user's id.
async function createPendingShop(form) {
  if (await db.get('SELECT 1 FROM users WHERE email = ?', form.email)) {
    throw new HttpError(409, 'This email already has an account. Please log in instead.');
  }
  if (await db.get('SELECT 1 FROM sellers WHERE slug = ?', form.slug)) {
    throw new HttpError(409, 'A shop with this name already exists. Please choose another name.');
  }
  const passwordHash = auth.hashPassword(form.password);
  const saveBoth = () => db.tx(async () => {
    const shop = await db.run(`
      INSERT INTO sellers (shop_name, slug, description, phone, status, shipping_fee, free_shipping_over, created_at)
      VALUES (?, ?, '', ?, 'pending', ?, ?, ?)`,
      form.shopName, form.slug, form.phone, NEW_SHOP_SHIPPING_FEE, NEW_SHOP_FREE_SHIPPING_OVER, nowIso());
    const user = await db.run(`
      INSERT INTO users (email, password_hash, role, seller_id, created_at)
      VALUES (?, ?, 'seller', ?, ?)`,
      form.email, passwordHash, shop.lastInsertRowid, nowIso());
    return user.lastInsertRowid;
  });
  try {
    return await saveBoth();
  } catch (err) {
    // Two sign-ups with the same email or name at the same moment: the database refuses the second one.
    if (err.code === 'UNIQUE_VIOLATION') throw new HttpError(409, 'This email or shop name is already taken.');
    throw err;
  }
}

// One shop's settings, as the seller sees them (the money in paise).
async function shopSettings(shopId) {
  return db.get(`
    SELECT shop_name, slug, description, city, dispatch_days, return_days, shipping_fee, free_shipping_over, gift_wrap_price, status,
           story, how_made, state, maker_since
    FROM sellers WHERE id = ?`, shopId);
}

// Checks the shop settings form. Money is typed in rupees. Throws a plain message for the first problem.
function readShopSettings(body) {
  const shopName = auth.cleanText(body.shop_name).replace(/\s+/g, ' ');
  if (shopName.length < 2 || shopName.length > 40) throw new HttpError(400, 'Shop name must be 2 to 40 characters.');
  const description = auth.cleanText(body.description);
  if (description.length > 500) throw new HttpError(400, 'Description must be 500 characters or fewer.');
  const city = auth.cleanText(body.city).replace(/\s+/g, ' ');
  if (city.length < 2 || city.length > 40) throw new HttpError(400, 'City must be 2 to 40 characters, like Jaipur.');
  const dispatchDays = auth.readWholeNumber(body.dispatch_days, 'Dispatch days', 1, 7);
  const returnDays = Number(body.return_days);
  if (!RETURN_CHOICES.includes(returnDays)) throw new HttpError(400, 'Returns must be no returns, 7, 10, 15 or 30 days.');
  const shippingFee = paiseFromRupeesText(String(body.shipping_fee ?? ''));
  if (shippingFee === null || shippingFee > MOST_SHIPPING) {
    throw new HttpError(400, 'Shipping fee must be in rupees, from 0 to 10,000, like 40.');
  }
  const freeText = String(body.free_shipping_over ?? '').trim();
  const freeShippingOver = freeText === '' ? null : paiseFromRupeesText(freeText);
  if (freeText !== '' && (freeShippingOver === null || freeShippingOver > MOST_SHIPPING * 10)) {
    throw new HttpError(400, 'Free shipping limit must be in rupees, like 499, or empty for never.');
  }
  const wrapText = String(body.gift_wrap_price ?? '0').trim() || '0';
  const giftWrapPrice = paiseFromRupeesText(wrapText);
  if (giftWrapPrice === null || giftWrapPrice > MOST_SHIPPING) throw new HttpError(400, 'Gift wrap must be in rupees, from 0 (not offered) to 10,000, like 30.');
  const maker = readMakerProfile(body);
  return { shopName, description, city, dispatchDays, returnDays, shippingFee, freeShippingOver, giftWrapPrice, ...maker };
}

// The maker's profile ("Meet the maker" on the shop page): their story, how the products are made (each up to 1000
// characters, may be empty), their state (from the list, or empty) and the year they started (optional).
function readMakerProfile(body) {
  const story = auth.cleanText(body.story);
  if (story.length > MOST_PROFILE_TEXT) throw new HttpError(400, `Your story must be ${MOST_PROFILE_TEXT} characters or fewer.`);
  const howMade = auth.cleanText(body.how_made);
  if (howMade.length > MOST_PROFILE_TEXT) throw new HttpError(400, `How your products are made must be ${MOST_PROFILE_TEXT} characters or fewer.`);
  const state = auth.cleanText(body.state);
  if (state !== '' && !INDIAN_STATES.includes(state)) throw new HttpError(400, 'Please choose your state from the list.');
  const yearText = String(body.maker_since ?? '').trim();
  const thisYear = new Date().getFullYear();
  const makerSince = yearText === '' ? null : Number(yearText);
  if (makerSince !== null && (!/^\d{4}$/.test(yearText) || makerSince < 1900 || makerSince > thisYear)) {
    throw new HttpError(400, `Making since must be a year from 1900 to ${thisYear}, like 2015, or empty.`);
  }
  return { story, howMade, state, makerSince };
}

// A shop was approved: remember when, and put it in the early-bird group while the offer has places left
// (a shop that was in the group before keeps its place). Runs inside the approve transaction; the lock makes two
// approvals at the same moment take their turn, so they can never both take the last place.
async function markApproved(shopId) {
  await db.lock('early-bird');
  await db.run('UPDATE sellers SET approved_at = ? WHERE id = ?', nowIso(), shopId);
  const slots = Number((await db.get("SELECT value FROM settings WHERE key = 'early_bird_slots'")).value);
  const taken = (await db.get('SELECT COUNT(*) AS n FROM sellers WHERE early_bird = 1')).n;
  if (taken < slots) await db.run('UPDATE sellers SET early_bird = 1 WHERE id = ?', shopId);
}

// Finds a shop by the id in the address (digits only), or answers 404.
async function findShop(idText) {
  const id = auth.readId(idText);
  const shop = id ? await db.get('SELECT * FROM sellers WHERE id = ?', id) : null;
  if (!shop) throw new HttpError(404, 'That shop does not exist.');
  return shop;
}

// { pending: 1, active: 3, suspended: 0, rejected: 0 }
async function countShopsByStatus() {
  const counts = { pending: 0, active: 0, suspended: 0, rejected: 0 };
  for (const row of await db.all('SELECT status, COUNT(*) AS n FROM sellers GROUP BY status')) {
    counts[row.status] = row.n;
  }
  return counts;
}

module.exports = router;
module.exports.PAYOUT_COLUMNS = PAYOUT_COLUMNS;
module.exports.withMaskedPayoutDetails = withMaskedPayoutDetails;
module.exports.PAYOUT_SCHEDULE = PAYOUT_SCHEDULE;
module.exports.payoutExample = payoutExample;
module.exports.INDIAN_STATES = INDIAN_STATES;
