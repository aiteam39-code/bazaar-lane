// notifications.js - a seller's in-app notifications: new order, return request, help request and payout recorded.
// They are shown with a count badge in the seller's header (kit.js) and listed at /seller/notifications.html.
// The emails still go out as before (mail.js); a notification is just the same news inside the app.
// A notification never stops the thing it is about: if writing it fails, the problem is logged and the work goes on.
const { db, nowIso } = require('./db');

const KINDS = ['new_order', 'return_request', 'help_request', 'payout'];

// Adds one notification for one shop. message is plain text (pages show it with textContent); link is a page of
// the seller's own area, like /seller/orders.html?tab=new.
async function notifySeller(sellerId, kind, message, link) {
  if (!KINDS.includes(kind)) throw new Error('notifySeller: unknown kind ' + kind); // a mistake in the code
  try {
    await db.run('INSERT INTO notifications (seller_id, kind, message, link, created_at) VALUES (?, ?, ?, ?, ?)',
      sellerId, kind, String(message).slice(0, 300), link || '', nowIso());
  } catch (err) {
    console.error('A notification could not be saved:', err.message);
  }
}

// How many notifications of this shop are not read yet.
async function unreadCount(sellerId) {
  return (await db.get('SELECT COUNT(*) AS n FROM notifications WHERE seller_id = ? AND read_at IS NULL', sellerId)).n;
}

module.exports = { KINDS, notifySeller, unreadCount };
