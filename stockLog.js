// stockLog.js - the stock history. Every change to a product's stock writes one line into stock_changes: how much it
// changed (+ or -), the stock after the change, why, which seller order (if any), who did it and when.
// Call recordStockChange() right AFTER the UPDATE that changed the stock, inside the same transaction, so the history
// and the stock always agree (if the transaction is undone, the line is undone too).
const { db, nowIso } = require('./db');

// Every reason a stock can change, with the words the seller sees.
const STOCK_REASONS = {
  product_added: 'Starting stock (product added)',
  bulk_import: 'Starting stock (bulk upload)',
  seller_added: 'Added by you',
  seller_removed: 'Taken away by you',
  order_placed: 'Order placed',
  order_cancelled: 'Order cancelled, stock back',
  order_rejected: 'Order rejected, stock back',
  return_restocked: 'Return received, stock back',
};

// Writes one line of stock history. change is a whole number (+ added, - taken away); 0 writes nothing.
// details: { sellerOrderId, byRole } (byRole: seller, customer, admin or system; default system).
async function recordStockChange(productId, change, reason, details = {}) {
  if (!Object.hasOwn(STOCK_REASONS, reason)) throw new Error('recordStockChange: unknown reason ' + reason);
  if (!Number.isInteger(change) || change === 0) return;
  const product = await db.get('SELECT seller_id, stock FROM products WHERE id = ?', productId);
  if (!product) return;
  await db.run(`
    INSERT INTO stock_changes (product_id, seller_id, quantity_change, stock_after, reason, seller_order_id, by_role, at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  productId, product.seller_id, change, product.stock, reason, details.sellerOrderId || null, details.byRole || 'system', nowIso());
}

// The newest lines of one product's stock history (newest first), with the order code when there is one.
async function stockHistory(productId, limit = 100) {
  const rows = await db.all(`
    SELECT stock_changes.id, stock_changes.quantity_change, stock_changes.stock_after, stock_changes.reason,
           stock_changes.by_role, stock_changes.at, customer_orders.code AS order_code
    FROM stock_changes
    LEFT JOIN seller_orders ON seller_orders.id = stock_changes.seller_order_id
    LEFT JOIN customer_orders ON customer_orders.id = seller_orders.customer_order_id
    WHERE stock_changes.product_id = ?
    ORDER BY stock_changes.id DESC LIMIT ?`, productId, limit);
  return rows.map((row) => ({ ...row, reason_words: STOCK_REASONS[row.reason] }));
}

module.exports = { recordStockChange, stockHistory, STOCK_REASONS };
