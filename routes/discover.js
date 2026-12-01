// routes/discover.js - ways to discover makers and products (discovery team, 2026-11-30):
// - /makers and /makers/<city>: the open shops by state and city, with counts (GET /api/makers).
// - "Picked for you" (POST /api/recommendations): products like the ones this browser viewed or saved, and for a
//   signed-in customer the categories of their own past orders; a new visitor gets popular products and new arrivals.
// - /find-by-photo: the customer's picture never leaves their browser. The browser works out a short summary (a
//   64-part colour histogram and an 8x8 brightness hash), and the server compares it with the same summary of each
//   product photo (product_photo_features), which an admin's browser works out ("Index photos") or a visitor's page
//   fills in when some are missing. It matches by colour and shape only, and says so.
// Customers only ever see products they could see anywhere else (CUSTOMER_CAN_SEE), never another customer's data.
const express = require('express');
const { db, nowIso, photoUrl } = require('../db');
const auth = require('../auth');
const { sendPage, slugify, pageTitle, MARKETPLACE_NAME } = require('../pages');
const { CUSTOMER_CAN_SEE, CUSTOMER_FIELDS, FROM_PRODUCTS, customerProduct, daysAgoIso, NEW_ARRIVAL_DAYS } = require('./storefront');

const router = express.Router();
const { HttpError } = auth;

const HISTOGRAM_PARTS = 64;    // 4 levels of red x 4 of green x 4 of blue
const MOST_SEEDS = 20;         // at most 20 viewed and 20 saved product ids are read
const MOST_PICKS = 12;         // "Picked for you" shows at most 12 products
const PHOTO_MATCHES = 12;      // find by photo answers with at most 12 products
const FEATURE_BATCH = 20;      // features are sent 20 photos at a time
const VISITOR_FILLS_AT_ONCE = 8; // a visitor's page fills at most 8 missing photos per request

// ---------- Discover local makers ----------

// The open shops for /makers: each with its city, state, the clean address of its city, how many products can be
// bought, its rating and a cover photo; and the states with their cities and counts (shops in each).
router.get('/api/makers', async (req, res) => {
  const rows = await db.all(`
    SELECT sellers.id, sellers.shop_name, sellers.slug, sellers.description, sellers.city, sellers.state, sellers.story,
      (SELECT COUNT(*) FROM products WHERE products.seller_id = sellers.id AND products.active = 1 AND products.deleted = 0
         AND products.hidden = 0 AND products.stock > 0) AS product_count,
      (SELECT products.photo FROM products WHERE products.seller_id = sellers.id AND products.active = 1 AND products.deleted = 0
         AND products.hidden = 0 AND products.photo IS NOT NULL AND products.photo <> '' ORDER BY products.stock = 0,
           -- prefer a product from the shop's own main category (so a soap maker is not shown with a baby photo)
           (products.category_id = (SELECT p2.category_id FROM products p2 WHERE p2.seller_id = sellers.id AND p2.deleted = 0
              GROUP BY p2.category_id ORDER BY COUNT(*) DESC, p2.category_id LIMIT 1)) DESC,
           products.id LIMIT 1) AS cover,
      (SELECT ROUND(AVG(rating), 1) FROM reviews WHERE reviews.seller_id = sellers.id AND reviews.hidden = 0) AS rating,
      (SELECT COUNT(*) FROM reviews WHERE reviews.seller_id = sellers.id AND reviews.hidden = 0) AS review_count
    FROM sellers WHERE sellers.status = 'active'
    ORDER BY sellers.shop_name COLLATE NOCASE`);
  const shops = rows.map(({ id, cover, ...shop }) => ({
    ...shop,
    product_count: Number(shop.product_count),
    review_count: Number(shop.review_count),
    city_slug: shop.city ? slugify(shop.city) : '',
    cover_photo_url: photoUrl(cover),
  }));
  res.json({ shops, states: statesWithCities(shops) });
});

// [{ state, shop_count, cities: [{ city, slug, shop_count }] }], states and cities A to Z. A shop without a state is
// under "Other places"; a shop without a city is counted in its state only.
function statesWithCities(shops) {
  const states = new Map();
  for (const shop of shops) {
    const name = shop.state || 'Other places';
    if (!states.has(name)) states.set(name, { state: name, shop_count: 0, cities: new Map() });
    const state = states.get(name);
    state.shop_count += 1;
    if (!shop.city) continue;
    if (!state.cities.has(shop.city_slug)) state.cities.set(shop.city_slug, { city: shop.city, slug: shop.city_slug, shop_count: 0 });
    state.cities.get(shop.city_slug).shop_count += 1;
  }
  const byName = (a, b, key) => a[key].localeCompare(b[key]);
  return [...states.values()]
    .map((state) => ({ ...state, cities: [...state.cities.values()].sort((a, b) => byName(a, b, 'city')) }))
    .sort((a, b) => (a.state === 'Other places') - (b.state === 'Other places') || byName(a, b, 'state'));
}

// The makers page: every open shop by state and city.
router.get('/makers', async (req, res) => {
  await sendPage(res, 'makers.html', {
    title: pageTitle('Discover local makers'),
    description: `Find independent makers near you on ${MARKETPLACE_NAME}, by state and city, and shop straight from them.`,
    canonical: '/makers',
  });
});

// One city's makers: /makers/jaipur. A city with no open shop gets the page with status 404 ("No makers here yet").
router.get('/makers/:city', async (req, res) => {
  const cities = await db.all("SELECT DISTINCT city FROM sellers WHERE status = 'active' AND city <> ''");
  const found = cities.find((row) => slugify(row.city) === String(req.params.city));
  if (!found) {
    return await sendPage(res, 'makers.html', { status: 404, title: pageTitle('No makers here yet'), description: 'There are no open shops in this city yet.' });
  }
  await sendPage(res, 'makers.html', {
    title: pageTitle(`Makers in ${found.city}`),
    description: `Independent shops from ${found.city} on ${MARKETPLACE_NAME}. Shop straight from the makers.`,
    canonical: '/makers/' + slugify(found.city),
  });
});

// ---------- Picked for you ----------

// Products picked for this visitor. Body: { viewed: [ids], wishlist: [ids], exclude: [ids], limit }. The ids come from
// this browser (recently viewed and saved products; skip_new_only: true leaves the row empty when all it could show is
// the newest products); a signed-in customer's own past orders add their categories,
// when orders are linked to accounts (customer_orders.customer_id). Answer: { mode: 'personal' | 'popular', title,
// products }. 'popular' (nothing to go on yet): the most viewed and ordered products of the last 30 days, mixed with
// new arrivals. Only products that can be bought; never the ones sent in, never anything about other customers.
router.post('/api/recommendations', async (req, res) => {
  const body = req.body || {};
  const viewed = readIdList(body.viewed);
  const saved = readIdList(body.wishlist);
  const exclude = new Set([...viewed, ...saved, ...readIdList(body.exclude)]);
  const limit = Math.min(Math.max(Number.parseInt(body.limit, 10) || 8, 1), MOST_PICKS);
  const seeds = await seedCategoriesAndShops([...viewed, ...saved]);
  for (const categoryId of await pastOrderCategories(req.user)) seeds.categories.set(categoryId, (seeds.categories.get(categoryId) || 0) + 2);
  const candidates = await buyableWithPopularity();
  const left = candidates.filter((row) => !exclude.has(row.id));
  const personal = seeds.categories.size > 0 || seeds.shops.size > 0;
  const anyPopular = left.some((row) => row.popularity > 0); // no views or orders yet: only say "new", never "popular"
  // skip_new_only: the home page already shows the newest products, so it asks for nothing rather than the same again.
  const nothingNew = !personal && !anyPopular && body.skip_new_only === true;
  const picked = nothingNew ? [] : personal ? pickPersonal(left, seeds, limit) : pickPopular(left, limit);
  const general = anyPopular
    ? { title: 'Popular and new', note: 'Popular with shoppers this month, and new from makers.' }
    : { title: 'New from makers', note: 'The newest products from makers.' };
  res.json({
    mode: personal ? 'personal' : 'popular',
    title: personal ? 'Picked for you' : general.title,
    note: personal ? 'Based on what you looked at and saved on this device.' : general.note,
    products: picked.map(({ popularity, seller_id: sellerId, ...row }) => customerProduct(row)),
  });
});

// A list of product ids from the browser: whole numbers only, at most 20, no repeats.
function readIdList(value) {
  if (!Array.isArray(value)) return [];
  const ids = value.map((id) => Number(id)).filter((id) => Number.isSafeInteger(id) && id > 0);
  return [...new Set(ids)].slice(0, MOST_SEEDS);
}

// The categories and shops of the products this browser looked at or saved (only products customers may see):
// { categories: Map(id -> weight), shops: Map(id -> weight) }.
async function seedCategoriesAndShops(ids) {
  const categories = new Map();
  const shops = new Map();
  if (ids.length === 0) return { categories, shops };
  const rows = await db.all(`
    SELECT products.category_id, products.seller_id ${FROM_PRODUCTS}
    WHERE products.id = ANY(?::int[]) AND ${CUSTOMER_CAN_SEE}`, ids);
  for (const row of rows) {
    categories.set(row.category_id, (categories.get(row.category_id) || 0) + 1);
    shops.set(row.seller_id, (shops.get(row.seller_id) || 0) + 1);
  }
  return { categories, shops };
}

// The categories of a signed-in customer's own past orders (newest 20 orders). Empty for visitors, staff, or while
// orders are not linked to customer accounts yet (the accounts team adds customer_orders.customer_id).
let hasCustomerColumn = null;
async function pastOrderCategories(user) {
  if (!user || user.role !== 'customer') return [];
  if (hasCustomerColumn === null) {
    hasCustomerColumn = Boolean(await db.get(`
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'customer_orders' AND column_name = 'customer_id'`));
  }
  if (!hasCustomerColumn) return [];
  const rows = await db.all(`
    SELECT DISTINCT products.category_id
    FROM customer_orders
    JOIN seller_orders ON seller_orders.customer_order_id = customer_orders.id
    JOIN order_items ON order_items.seller_order_id = seller_orders.id
    JOIN products ON products.id = order_items.product_id
    WHERE customer_orders.id IN (SELECT id FROM customer_orders WHERE customer_id = ? ORDER BY id DESC LIMIT 20)`, user.id);
  return rows.map((row) => row.category_id);
}

// Every product that can be bought, with its popularity: views in the last 30 days + 3 x the number ordered in real
// orders (paid or cash on delivery, not cancelled or rejected) in the last 30 days. Counts only, no names.
async function buyableWithPopularity() {
  const since = daysAgoIso(30);
  const rows = await db.all(`
    SELECT ${CUSTOMER_FIELDS}, products.seller_id,
      COALESCE((SELECT SUM(count) FROM product_views WHERE product_views.product_id = products.id AND product_views.day >= ?), 0)
      + 3 * COALESCE((SELECT SUM(order_items.quantity) FROM order_items
          JOIN seller_orders ON seller_orders.id = order_items.seller_order_id
          WHERE order_items.product_id = products.id AND seller_orders.created_at >= ?
            AND seller_orders.status NOT IN ('pending_payment', 'cancelled', 'rejected')), 0) AS popularity
    ${FROM_PRODUCTS}
    WHERE ${CUSTOMER_CAN_SEE} AND products.stock > 0`, since.slice(0, 10), since);
  return rows.map((row) => ({ ...row, popularity: Number(row.popularity) }));
}

// Personal picks: the same categories count most, then the same shops, then popularity, then the newest. At most 3
// from one shop, so the row shows several makers.
function pickPersonal(rows, seeds, limit) {
  const score = (row) => 3 * (seeds.categories.get(row.category_id) || 0) + (seeds.shops.get(row.seller_id) || 0);
  const ranked = rows.map((row) => ({ row, score: score(row) })).filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || b.row.popularity - a.row.popularity || b.row.created_at.localeCompare(a.row.created_at))
    .map((item) => item.row);
  const picked = fewPerShop(ranked, limit, 3);
  // Too few like them: fill up with popular products.
  return picked.length >= limit ? picked : [...picked, ...pickPopular(rows.filter((row) => !picked.includes(row)), limit - picked.length)];
}

// For a new visitor: the most popular, taking turns with the newest arrivals; at most 2 from one shop.
function pickPopular(rows, limit) {
  const popular = [...rows].sort((a, b) => b.popularity - a.popularity || b.created_at.localeCompare(a.created_at) || b.id - a.id);
  const newest = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
  const mixed = [];
  for (let i = 0; i < rows.length; i += 1) mixed.push(popular[i], newest[i]);
  return fewPerShop([...new Set(mixed)], limit, 2);
}

// The first products of the list, at most perShop from each shop.
function fewPerShop(rows, limit, perShop) {
  const fromShop = new Map();
  const picked = [];
  for (const row of rows) {
    if (picked.length >= limit) break;
    const count = fromShop.get(row.seller_id) || 0;
    if (count >= perShop) continue;
    fromShop.set(row.seller_id, count + 1);
    picked.push(row);
  }
  return picked;
}

// ---------- Find by photo ----------

// The find-by-photo page.
router.get('/find-by-photo', async (req, res) => {
  await sendPage(res, 'find-by-photo.html', {
    title: pageTitle('Find by photo'),
    description: 'Pick a picture and find products with similar colours and shapes. Your picture stays on your device.',
    canonical: '/find-by-photo',
  });
});

// Finds products whose photo looks like the customer's picture, by colour and shape only. Body: { colours: [64
// numbers], shape_hash: '16 hex letters' }: a summary the customer's browser worked out (the picture itself is never
// sent). Answer: { products (closest first, each with match: 0 to 100), indexed, missing }. missing = photos without a
// summary yet; the page may fill some (GET /api/photo-features/missing) and ask again.
router.post('/api/find-by-photo', async (req, res) => {
  const wanted = readFeatures(req.body || {});
  const rows = await db.all(`
    SELECT ${CUSTOMER_FIELDS}, product_photo_features.colours, product_photo_features.shape_hash
    ${FROM_PRODUCTS}
    JOIN product_photo_features ON product_photo_features.product_id = products.id AND product_photo_features.photo = products.photo
    WHERE ${CUSTOMER_CAN_SEE} AND products.stock > 0`);
  const scored = rows.map((row) => ({ row, distance: featureDistance(wanted, { colours: JSON.parse(row.colours), hash: row.shape_hash }) }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, PHOTO_MATCHES);
  const counts = await photoCounts();
  res.json({
    products: scored.map(({ row, distance }) => {
      const { colours, shape_hash: hash, ...product } = row;
      return { ...customerProduct(product), match: Math.round((1 - distance) * 100) };
    }),
    indexed: counts.indexed,
    missing: counts.missing,
  });
});

// Photos of products that can be bought with no up-to-date summary yet (at most 8): { photos: [{ product_id,
// photo_url }] }. A visitor's page works these out and sends them back (POST /api/photo-features).
router.get('/api/photo-features/missing', async (req, res) => {
  const rows = await photosToIndex({ buyableOnly: true, redoAll: false, limit: VISITOR_FILLS_AT_ONCE });
  res.json({ photos: rows });
});

// A visitor's page sends summaries for photos that had none (at most 8). Each is kept only if that product's photo
// still has NO summary (the first one wins, and never replaces one, least of all the admin's).
router.post('/api/photo-features', async (req, res) => {
  const items = readFeatureList((req.body || {}).items, VISITOR_FILLS_AT_ONCE);
  let saved = 0;
  for (const item of items) {
    const product = await db.get("SELECT photo FROM products WHERE id = ? AND photo IS NOT NULL AND photo <> ''", item.product_id);
    if (!product) continue;
    const result = await db.run(`
      INSERT INTO product_photo_features (product_id, photo, colours, shape_hash, source, created_at)
      VALUES (?, ?, ?, ?, 'visitor', ?)
      ON CONFLICT (product_id) DO UPDATE SET photo = excluded.photo, colours = excluded.colours,
        shape_hash = excluded.shape_hash, source = 'visitor', created_at = excluded.created_at
      WHERE product_photo_features.photo <> excluded.photo
      RETURNING product_id`,
    item.product_id, product.photo, JSON.stringify(item.colours), item.hash, nowIso());
    saved += result.changes;
  }
  res.json({ saved });
});

// Admin: how many product photos have a summary, how many are missing or out of date, how many were filled by visitors.
router.get('/api/admin/photo-features', auth.requireRole('admin'), async (req, res) => {
  res.json(await photoCounts());
});

// Admin: the next photos to work out (at most 20): missing or out of date, plus visitors' ones; with redo=1 every photo,
// after the id in ?after= (so the page can go through them all once).
router.get('/api/admin/photo-features/todo', auth.requireRole('admin'), async (req, res) => {
  const after = auth.readId(String(req.query.after || '')) || 0;
  const photos = await photosToIndex({ buyableOnly: false, redoAll: req.query.redo === '1', limit: FEATURE_BATCH, after });
  res.json({ photos });
});

// Admin: saves summaries worked out in the admin's browser (at most 20). They replace any earlier one.
router.post('/api/admin/photo-features', auth.requireRole('admin'), async (req, res) => {
  const items = readFeatureList((req.body || {}).items, FEATURE_BATCH);
  let saved = 0;
  for (const item of items) {
    const product = await db.get("SELECT photo FROM products WHERE id = ? AND photo IS NOT NULL AND photo <> ''", item.product_id);
    if (!product) continue;
    await db.run(`
      INSERT INTO product_photo_features (product_id, photo, colours, shape_hash, source, created_at)
      VALUES (?, ?, ?, ?, 'admin', ?)
      ON CONFLICT (product_id) DO UPDATE SET photo = excluded.photo, colours = excluded.colours,
        shape_hash = excluded.shape_hash, source = 'admin', created_at = excluded.created_at
      RETURNING product_id`,
    item.product_id, product.photo, JSON.stringify(item.colours), item.hash, nowIso());
    saved += 1;
  }
  res.json({ saved, ...(await photoCounts()) });
});

// { with_photo, indexed, missing, by_visitors }: products that are not deleted and have a photo.
async function photoCounts() {
  const row = await db.get(`
    SELECT COUNT(*) AS with_photo,
      COUNT(product_photo_features.product_id) FILTER (WHERE product_photo_features.photo = products.photo) AS indexed,
      COUNT(product_photo_features.product_id) FILTER (WHERE product_photo_features.photo = products.photo AND product_photo_features.source = 'visitor') AS by_visitors
    FROM products LEFT JOIN product_photo_features ON product_photo_features.product_id = products.id
    WHERE products.deleted = 0 AND products.photo IS NOT NULL AND products.photo <> ''`);
  const withPhoto = Number(row.with_photo);
  const indexed = Number(row.indexed);
  return { with_photo: withPhoto, indexed, missing: withPhoto - indexed, by_visitors: Number(row.by_visitors) };
}

// Product photos to work out next: [{ product_id, photo_url }], by product id.
async function photosToIndex({ buyableOnly, redoAll, limit, after = 0 }) {
  const which = redoAll ? 'TRUE'
    : "(product_photo_features.product_id IS NULL OR product_photo_features.photo <> products.photo OR product_photo_features.source = 'visitor')";
  const visitorWhich = '(product_photo_features.product_id IS NULL OR product_photo_features.photo <> products.photo)';
  const rows = await db.all(`
    SELECT products.id AS product_id, products.photo
    FROM products JOIN sellers ON sellers.id = products.seller_id
    LEFT JOIN product_photo_features ON product_photo_features.product_id = products.id
    WHERE products.deleted = 0 AND products.photo IS NOT NULL AND products.photo <> '' AND products.id > ?
      AND ${buyableOnly ? `${visitorWhich} AND ${CUSTOMER_CAN_SEE} AND products.stock > 0` : which}
    ORDER BY products.id LIMIT ?`, after, limit);
  return rows.map((row) => ({ product_id: row.product_id, photo_url: photoUrl(row.photo) }));
}

// A list of { product_id, colours, shape_hash } sent by a browser: every item checked, at most `most`.
function readFeatureList(value, most) {
  if (!Array.isArray(value) || value.length === 0) throw new HttpError(400, 'Send at least one photo summary.');
  if (value.length > most) throw new HttpError(400, `Send at most ${most} photo summaries at a time.`);
  return value.map((item) => {
    const productId = Number(item && item.product_id);
    if (!Number.isSafeInteger(productId) || productId < 1) throw new HttpError(400, 'Each summary needs its product number.');
    return { product_id: productId, ...readFeatures(item) };
  });
}

// One summary: colours = 64 numbers from 0 to 1 that add up to about 1 (kept to 4 decimals); shape_hash = 16 hex
// letters. Anything else is refused.
function readFeatures(item) {
  const colours = item.colours;
  if (!Array.isArray(colours) || colours.length !== HISTOGRAM_PARTS || !colours.every((n) => typeof n === 'number' && n >= 0 && n <= 1)) {
    throw new HttpError(400, `The colour summary must be ${HISTOGRAM_PARTS} numbers from 0 to 1.`);
  }
  const sum = colours.reduce((a, b) => a + b, 0);
  if (sum < 0.98 || sum > 1.02) throw new HttpError(400, 'The colour summary must add up to 1.');
  const hash = String(item.shape_hash || '');
  if (!/^[0-9a-f]{16}$/.test(hash)) throw new HttpError(400, 'The shape summary must be 16 hex letters.');
  return { colours: colours.map((n) => Math.round(n * 10000) / 10000), hash };
}

// How different two summaries are, from 0 (the same) to 1: 70% colour (1 - the overlap of the two histograms) and
// 30% shape (the share of the 64 brightness bits that differ).
function featureDistance(a, b) {
  let overlap = 0;
  for (let i = 0; i < HISTOGRAM_PARTS; i += 1) overlap += Math.min(a.colours[i], b.colours[i] || 0);
  let differentBits = 0;
  for (let i = 0; i < 16; i += 1) {
    let x = parseInt(a.hash[i], 16) ^ parseInt(b.hash[i], 16);
    while (x) { differentBits += x & 1; x >>= 1; }
  }
  const colourDistance = Math.min(Math.max(1 - overlap, 0), 1);
  return 0.7 * colourDistance + 0.3 * (differentBits / 64);
}

module.exports = router;
module.exports.featureDistance = featureDistance;
module.exports.NEW_ARRIVAL_DAYS = NEW_ARRIVAL_DAYS;
