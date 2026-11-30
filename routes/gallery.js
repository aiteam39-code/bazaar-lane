// routes/gallery.js - a product's extra photos (up to 4 more than its main photo) and its details list ("Material:
// cotton", "Shelf life: 6 months"). The seller changes only their OWN products (anything else gets 403); customers get
// both through /api/products/:id (storefront.js calls productGallery below).
const express = require('express');
const { db, photoUrl, nowIso } = require('../db');
const auth = require('../auth');
const { readPhotoBody, savePhoto, removeOldPhoto } = require('../photos');

const router = express.Router();
const { HttpError } = auth;

const MAX_EXTRA_PHOTOS = 4;   // the main photo plus 4 more
const MAX_DETAILS = 12;       // at most 12 lines in the details list
const MAX_LABEL = 30;         // "Material", "Shelf life", ...
const MAX_VALUE = 200;        // "Hand-woven cotton", ...
const CAN_CHANGE = ['active', 'pending']; // the same shops that may change products (routes/products.js)

// The seller's view of one of their products: its details and its extra photos.
router.get('/api/seller/products/:id/extras', auth.requireSeller('active', 'pending', 'suspended'), async (req, res) => {
  const product = await findOwnProduct(req, req.params.id);
  res.json({
    product: { id: product.id, name: product.name, photo_url: photoUrl(product.photo) },
    details: readDetails(product.details),
    photos: await extraPhotos(product.id),
    most_photos: MAX_EXTRA_PHOTOS,
  });
});

// Save the details list: { details: [{ label, value }, ...] } (empty lines are dropped; an empty list clears it).
router.put('/api/seller/products/:id/details', auth.requireSeller(...CAN_CHANGE), async (req, res) => {
  const product = await findOwnProduct(req, req.params.id);
  const details = cleanDetails((req.body || {}).details);
  await db.run('UPDATE products SET details = ? WHERE id = ?', Object.keys(details).length ? JSON.stringify(details) : '', product.id);
  res.json({ ok: true, details, message: `The details of ${product.name} were saved.` });
});

// Add one extra photo (the file is the body; JPEG, PNG or WebP of at most 2 MB, checked by photos.js).
router.post('/api/seller/products/:id/photos', auth.requireSeller(...CAN_CHANGE), readPhotoBody, async (req, res) => {
  const product = await findOwnProduct(req, req.params.id);
  const count = (await db.get('SELECT COUNT(*) AS n FROM product_photos WHERE product_id = ?', product.id)).n;
  if (count >= MAX_EXTRA_PHOTOS) throw new HttpError(400, `A product can have ${MAX_EXTRA_PHOTOS} extra photos. Remove one first.`);
  const fileName = await savePhoto(req.body);
  await db.run('INSERT INTO product_photos (product_id, photo, position, created_at) VALUES (?, ?, ?, ?)', product.id, fileName, count + 1, nowIso());
  res.status(201).json({ ok: true, photos: await extraPhotos(product.id), message: 'The photo was added.' });
});

// Remove one extra photo of the seller's own product.
router.delete('/api/seller/products/:id/photos/:photoId', auth.requireSeller(...CAN_CHANGE), async (req, res) => {
  const product = await findOwnProduct(req, req.params.id);
  const photo = await db.get('SELECT id, photo FROM product_photos WHERE id = ? AND product_id = ?', auth.readId(req.params.photoId), product.id);
  if (!photo) throw new HttpError(404, 'That photo does not exist.');
  await db.run('DELETE FROM product_photos WHERE id = ?', photo.id);
  await removeOldPhoto(photo.photo);
  res.json({ ok: true, photos: await extraPhotos(product.id), message: 'The photo was removed.' });
});

// ---------- Helpers ----------

// A product of this seller's shop (not deleted). Another shop's product gets 403, a missing one 404.
async function findOwnProduct(req, idText) {
  const id = auth.readId(idText);
  const product = id ? await db.get('SELECT id, seller_id, name, photo, details FROM products WHERE id = ? AND deleted = 0', id) : null;
  if (!product) throw new HttpError(404, 'This product does not exist.');
  if (product.seller_id !== req.shop.id) throw new HttpError(403, 'This belongs to another shop.');
  return product;
}

// The extra photos of a product, in order: [{ id, url }].
async function extraPhotos(productId) {
  const rows = await db.all('SELECT id, photo FROM product_photos WHERE product_id = ? ORDER BY position, id', productId);
  return rows.map((row) => ({ id: row.id, url: photoUrl(row.photo) }));
}

// The saved details text as { label: value } (bad or empty text gives {}).
function readDetails(text) {
  try {
    const value = JSON.parse(text || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (error) {
    return {};
  }
}

// Checks the lines a seller typed: at most 12, each label 1 to 30 characters and each value 1 to 200.
function cleanDetails(lines) {
  if (!Array.isArray(lines) || lines.length > 50) throw new HttpError(400, 'Please send the details as a list of lines.');
  const details = new Map(); // a Map, so a label like "__proto__" is only ever text
  for (const line of lines) {
    const label = auth.cleanText(line && line.label);
    const value = auth.cleanText(line && line.value);
    if (!label && !value) continue;
    if (!label || !value) throw new HttpError(400, 'Each detail needs a name and a value, like "Material" and "Cotton".');
    if (label.length > MAX_LABEL) throw new HttpError(400, `A detail's name can be at most ${MAX_LABEL} characters.`);
    if (value.length > MAX_VALUE) throw new HttpError(400, `A detail can be at most ${MAX_VALUE} characters.`);
    details.set(label, value);
  }
  if (details.size > MAX_DETAILS) throw new HttpError(400, `A product can have at most ${MAX_DETAILS} details.`);
  return Object.fromEntries(details);
}

// What customers get for one product: its details and its extra photos' addresses.
async function productGallery(productId) {
  const row = await db.get('SELECT details FROM products WHERE id = ?', productId);
  return { details: readDetails(row && row.details), photos: (await extraPhotos(productId)).map((photo) => photo.url) };
}

module.exports = router;
module.exports.productGallery = productGallery;
