// routes/giftboxes.js - curated gift boxes (/gift-boxes) and the admin's Gift boxes page.
// A gift box is only a list of real products from several shops. It has NO price of its own: the page asks the server
// to price the box like any bag (POST /api/cart), so every price, shipping fee and total comes from the server.
// Each shop sends its own part; there is no combined delivery. A product that cannot be bought right now stays in
// the box (the admin may want it back later) and the page shows it with a note and skips it.
const express = require('express');
const { db, nowIso, photoUrl } = require('../db');
const auth = require('../auth');
const { sendPage, pageTitle, slugify, MARKETPLACE_NAME } = require('../pages');
const { productAddress } = require('./storefront');
const { logAudit } = require('../audit');

const router = express.Router();
const { HttpError } = auth;
const MOST_PRODUCTS_IN_A_BOX = 8;
const MOST_BOXES = 30;

// The fields a box page needs for each product (the shop's name and city, so every product names its maker).
const ITEM_FIELDS = `
  products.id, products.name, NULLIF(products.photo, '') AS photo, products.price, products.size_label, products.stock,
  products.active, products.deleted, products.hidden,
  sellers.shop_name, sellers.slug AS shop_slug, sellers.city, sellers.status AS shop_status, sellers.dispatch_days`;

// The gift boxes page, with its own title and description.
router.get('/gift-boxes', async (req, res) => {
  await sendPage(res, 'gift-boxes.html', {
    title: pageTitle('Gift boxes'),
    description: `Gift boxes of hand-made things from several independent shops on ${MARKETPLACE_NAME}, or build your own box of 3 to 6 products.`,
  });
});

// Every switched-on gift box, in the admin's order, with its products (and whether each can be bought right now).
router.get('/api/gift-boxes', async (req, res) => {
  const boxes = await db.all('SELECT id, name, slug, description FROM gift_boxes WHERE enabled = 1 ORDER BY position, id');
  const answer = [];
  for (const box of boxes) {
    const items = (await itemsOf(box.id)).map(customerItem);
    answer.push({ name: box.name, slug: box.slug, description: box.description, items,
      shop_count: new Set(items.map((item) => item.shop_slug)).size });
  }
  res.json({ boxes: answer });
});

// ---------- Admin ----------

// Admin: every box (switched on or off) with its products.
router.get('/api/admin/gift-boxes', auth.requireRole('admin'), async (req, res) => {
  const boxes = await db.all('SELECT id, name, slug, description, enabled, position FROM gift_boxes ORDER BY position, id');
  for (const box of boxes) box.items = (await itemsOf(box.id)).map(customerItem);
  res.json({ boxes, most_products: MOST_PRODUCTS_IN_A_BOX });
});

// Admin: products to add to a box, found by part of their name or their shop's name (not deleted; at most 20).
router.get('/api/admin/gift-boxes/products', auth.requireRole('admin'), async (req, res) => {
  const search = auth.cleanSearch(req.query.search);
  if (search.length < 2) return res.json({ products: [] });
  const pattern = auth.likePattern(search);
  const rows = await db.all(`
    SELECT ${ITEM_FIELDS} FROM products JOIN sellers ON sellers.id = products.seller_id
    WHERE products.deleted = 0
      AND (search_text(products.name) LIKE ? ESCAPE '\\' OR search_text(sellers.shop_name) LIKE ? ESCAPE '\\')
    ORDER BY products.name LIMIT 20`, pattern, pattern);
  res.json({ products: rows.map(customerItem) });
});

// Admin: adds a new box (switched off, at the end), with a name and a short description.
router.post('/api/admin/gift-boxes', auth.requireRole('admin'), async (req, res) => {
  const { name, description } = readBoxWords(req.body);
  if ((await db.get('SELECT COUNT(*) AS n FROM gift_boxes')).n >= MOST_BOXES) {
    throw new HttpError(400, `There can be at most ${MOST_BOXES} gift boxes. Remove products from an old one and reuse it.`);
  }
  const slug = slugify(name);
  if (await db.get('SELECT 1 FROM gift_boxes WHERE slug = ?', slug)) throw new HttpError(409, 'A gift box with that name already exists. Choose another name.');
  const last = await db.get('SELECT COALESCE(MAX(position), 0) AS position FROM gift_boxes');
  const result = await db.run('INSERT INTO gift_boxes (name, slug, description, enabled, position, created_at) VALUES (?, ?, ?, 0, ?, ?)',
    name, slug, description, last.position + 1, nowIso());
  await logAudit(req, 'giftbox.add', `Gift box ${name}`, '');
  res.status(201).json({ ok: true, id: Number(result.lastInsertRowid), message: `${name} added. It is switched off until you switch it on.` });
});

// Admin: changes a box's name, description and whether customers see it. The web address (slug) never changes.
router.put('/api/admin/gift-boxes/:id', auth.requireRole('admin'), async (req, res) => {
  const box = await findBox(req.params.id);
  const { name, description } = readBoxWords(req.body);
  const enabled = req.body.enabled === true ? 1 : 0;
  await db.run('UPDATE gift_boxes SET name = ?, description = ?, enabled = ? WHERE id = ?', name, description, enabled, box.id);
  await logAudit(req, 'giftbox.change', `Gift box ${name}`, enabled ? 'shown' : 'switched off');
  res.json({ ok: true, message: `${name} saved. ${enabled ? 'Customers can see it.' : 'It is switched off.'}` });
});

// Admin: moves a box one place up or down the page (it swaps places with its neighbour).
router.post('/api/admin/gift-boxes/:id/move', auth.requireRole('admin'), async (req, res) => {
  const box = await findBox(req.params.id);
  const direction = (req.body || {}).direction;
  if (direction !== 'up' && direction !== 'down') throw new HttpError(400, 'Choose up or down.');
  await db.tx(async () => {
    await db.lock('gift-box-order');
    const boxes = await db.all('SELECT id FROM gift_boxes ORDER BY position, id');
    const index = boxes.findIndex((row) => row.id === box.id);
    const other = direction === 'up' ? index - 1 : index + 1;
    if (other < 0 || other >= boxes.length) return;
    [boxes[index], boxes[other]] = [boxes[other], boxes[index]];
    for (let i = 0; i < boxes.length; i += 1) await db.run('UPDATE gift_boxes SET position = ? WHERE id = ?', i + 1, boxes[i].id);
  });
  await logAudit(req, 'giftbox.move', `Gift box ${box.name}`, direction);
  res.json({ ok: true });
});

// Admin: puts a product in a box (a product that is not deleted; at most 8 in a box; never twice).
router.post('/api/admin/gift-boxes/:id/items', auth.requireRole('admin'), async (req, res) => {
  const box = await findBox(req.params.id);
  const productId = auth.readId(String((req.body || {}).product_id || ''));
  const product = productId ? await db.get('SELECT id, name FROM products WHERE id = ? AND deleted = 0', productId) : null;
  if (!product) throw new HttpError(404, 'That product does not exist.');
  await db.tx(async () => {
    await db.lock('gift-box-' + box.id);
    const count = (await db.get('SELECT COUNT(*) AS n FROM gift_box_items WHERE box_id = ?', box.id)).n;
    if (await db.get('SELECT 1 FROM gift_box_items WHERE box_id = ? AND product_id = ?', box.id, product.id)) {
      throw new HttpError(409, `${product.name} is already in ${box.name}.`);
    }
    if (count >= MOST_PRODUCTS_IN_A_BOX) throw new HttpError(400, `A gift box holds at most ${MOST_PRODUCTS_IN_A_BOX} products. Remove one first.`);
    const last = await db.get('SELECT COALESCE(MAX(position), 0) AS position FROM gift_box_items WHERE box_id = ?', box.id);
    await db.run('INSERT INTO gift_box_items (box_id, product_id, position) VALUES (?, ?, ?)', box.id, product.id, last.position + 1);
  });
  await logAudit(req, 'giftbox.item_add', `Gift box ${box.name}`, product.name);
  res.status(201).json({ ok: true, message: `${product.name} added to ${box.name}.` });
});

// Admin: takes a product out of a box (the product itself is not changed).
router.delete('/api/admin/gift-boxes/:id/items/:productId', auth.requireRole('admin'), async (req, res) => {
  const box = await findBox(req.params.id);
  const productId = auth.readId(req.params.productId);
  const removed = productId ? await db.run('DELETE FROM gift_box_items WHERE box_id = ? AND product_id = ?', box.id, productId) : { changes: 0 };
  if (removed.changes === 0) throw new HttpError(404, 'That product is not in this box.');
  await logAudit(req, 'giftbox.item_remove', `Gift box ${box.name}`, `product ${productId}`);
  res.json({ ok: true, message: `Taken out of ${box.name}.` });
});

// ---------- Helpers ----------

// A box's products, in the box's order.
async function itemsOf(boxId) {
  return db.all(`
    SELECT ${ITEM_FIELDS}
    FROM gift_box_items JOIN products ON products.id = gift_box_items.product_id JOIN sellers ON sellers.id = products.seller_id
    WHERE gift_box_items.box_id = ? AND products.deleted = 0
    ORDER BY gift_box_items.position, gift_box_items.id`, boxId);
}

// A product as the gift box pages show it: never the stock number, only whether it can be bought now and, if not, why.
function customerItem(row) {
  const why = whyNotAvailable(row);
  return {
    product_id: row.id, name: row.name, photo_url: photoUrl(row.photo), price: row.price, size_label: row.size_label || '',
    shop_name: row.shop_name, shop_slug: row.shop_slug, city: row.city || '', url: productAddress(row),
    delivery: { from_days: row.dispatch_days + 2, to_days: row.dispatch_days + 5 },
    available: !why, unavailable_reason: why,
  };
}

// Why a product in a box cannot be bought right now (plain words), or null when it can.
function whyNotAvailable(row) {
  if (row.shop_status !== 'active') return 'Its shop is not open right now.';
  if (!row.active || row.hidden) return 'Not for sale right now.';
  if (row.stock <= 0) return 'Sold out.';
  return null;
}

// A box by its id, or a 404.
async function findBox(idText) {
  const id = auth.readId(idText);
  const box = id ? await db.get('SELECT id, name FROM gift_boxes WHERE id = ?', id) : null;
  if (!box) throw new HttpError(404, 'That gift box does not exist.');
  return box;
}

// A box's name (2 to 50 characters) and description (up to 300), or a 400 with a plain message.
function readBoxWords(body) {
  const name = auth.cleanText((body || {}).name).replace(/\s+/g, ' ');
  const description = auth.cleanText((body || {}).description).replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 50) throw new HttpError(400, 'Give the box a name of 2 to 50 characters.');
  if (description.length > 300) throw new HttpError(400, 'The description can be at most 300 characters.');
  return { name, description };
}

module.exports = router;
