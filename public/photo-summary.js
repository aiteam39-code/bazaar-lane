// photo-summary.js - works out a short summary of a picture, IN THE BROWSER, for "Find by photo" (the customer's
// picture) and for the admin's "Index photos" (the product photos). The same steps for both, so they can be compared:
// 1. take the middle square of the picture;
// 2. colours: shrink it to 32 x 32 and count each pixel into one of 64 colour boxes (4 levels of red x 4 of green x
//    4 of blue); the 64 shares add up to 1;
// 3. shape: shrink it to 8 x 8 in grey; each of the 64 pixels is 1 when it is brighter than the average, else 0;
//    the 64 bits are written as 16 hex letters.
// Only these numbers ever leave the browser, never the picture.

const SUMMARY_LEVELS = 4; // per colour channel: 4 x 4 x 4 = 64 boxes

// The summary of a picture file or a Blob: { colours: [64 numbers], shape_hash: '16 hex letters' }.
async function summariseBlob(blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    return { colours: colourShares(bitmap), shape_hash: shapeHash(bitmap) };
  } finally {
    if (bitmap.close) bitmap.close();
  }
}

// The summary of a photo on this site (like /uploads/....jpg).
async function summariseAddress(address) {
  const answer = await fetch(address, { credentials: 'same-origin' });
  if (!answer.ok) throw new Error('The photo could not be loaded.');
  return summariseBlob(await answer.blob());
}

// The middle square of the picture drawn at size x size: its pixels (r, g, b, a, r, g, b, a, ...).
function middleSquarePixels(bitmap, size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const side = Math.min(bitmap.width, bitmap.height);
  const left = (bitmap.width - side) / 2;
  const top = (bitmap.height - side) / 2;
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, left, top, side, side, 0, 0, size, size);
  return context.getImageData(0, 0, size, size).data;
}

// 64 shares, one per colour box, adding up to 1 (see-through pixels are left out).
function colourShares(bitmap) {
  const pixels = middleSquarePixels(bitmap, 32);
  const boxes = new Array(SUMMARY_LEVELS ** 3).fill(0);
  let counted = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const level = (value) => Math.min(SUMMARY_LEVELS - 1, Math.floor(value / (256 / SUMMARY_LEVELS)));
    boxes[level(pixels[i]) * SUMMARY_LEVELS * SUMMARY_LEVELS + level(pixels[i + 1]) * SUMMARY_LEVELS + level(pixels[i + 2])] += 1;
    counted += 1;
  }
  if (counted === 0) { boxes[0] = 1; return boxes; }
  const shares = boxes.map((count) => Math.round((count / counted) * 10000) / 10000);
  const drift = 1 - shares.reduce((a, b) => a + b, 0); // rounding: give the tiny rest to the biggest box
  shares[shares.indexOf(Math.max(...shares))] += drift;
  return shares.map((share) => Math.min(Math.max(share, 0), 1));
}

// 64 bits (brighter than the average or not) of the picture at 8 x 8 in grey, as 16 hex letters.
function shapeHash(bitmap) {
  const pixels = middleSquarePixels(bitmap, 8);
  const grey = [];
  for (let i = 0; i < pixels.length; i += 4) grey.push(0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]);
  const average = grey.reduce((a, b) => a + b, 0) / grey.length;
  let hex = '';
  for (let i = 0; i < 64; i += 4) {
    let nibble = 0;
    for (let j = 0; j < 4; j += 1) nibble = (nibble << 1) | (grey[i + j] > average ? 1 : 0);
    hex += nibble.toString(16);
  }
  return hex;
}

// Works out summaries for a list of product photos ([{ product_id, photo_url }]), one at a time. Photos that cannot be
// loaded are skipped. Returns [{ product_id, colours, shape_hash }].
async function summarisePhotos(photos) {
  const items = [];
  for (const photo of photos) {
    try {
      items.push({ product_id: photo.product_id, ...(await summariseAddress(photo.photo_url)) });
    } catch (e) {
      // This photo could not be read: it stays without a summary.
    }
  }
  return items;
}
