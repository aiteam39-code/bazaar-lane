// routes/notifications.js - the seller's notifications (see notifications.js). A seller only ever sees and marks
// their OWN shop's notifications: every query has "seller_id = the logged-in seller's shop".
const express = require('express');
const { db, nowIso } = require('../db');
const auth = require('../auth');
const { unreadCount } = require('../notifications');

const router = express.Router();
const { HttpError } = auth;
const ANY_SHOP_STATUS = ['active', 'suspended', 'pending', 'rejected'];

// Seller: how many notifications are unread (the header badge asks this).
router.get('/api/seller/notifications/count', auth.requireSeller(...ANY_SHOP_STATUS), async (req, res) => {
  res.json({ unread: await unreadCount(req.shop.id) });
});

// Seller: their newest 100 notifications, newest first, and the unread count.
router.get('/api/seller/notifications', auth.requireSeller(...ANY_SHOP_STATUS), async (req, res) => {
  const notifications = await db.all(`
    SELECT id, kind, message, link, created_at, read_at FROM notifications
    WHERE seller_id = ? ORDER BY id DESC LIMIT 100`, req.shop.id);
  res.json({ notifications, unread: await unreadCount(req.shop.id) });
});

// Seller: mark every unread notification as read.
router.post('/api/seller/notifications/read-all', auth.requireSeller(...ANY_SHOP_STATUS), async (req, res) => {
  const done = await db.run('UPDATE notifications SET read_at = ? WHERE seller_id = ? AND read_at IS NULL', nowIso(), req.shop.id);
  res.json({ ok: true, unread: 0, message: done.changes === 1 ? '1 notification marked read.' : `${done.changes} notifications marked read.` });
});

// Seller: mark one of their own notifications as read (another shop's gets 404, as if it did not exist).
router.post('/api/seller/notifications/:id/read', auth.requireSeller(...ANY_SHOP_STATUS), async (req, res) => {
  const id = auth.readId(req.params.id);
  const note = id && id <= 2147483647 ? await db.get('SELECT id, read_at FROM notifications WHERE id = ? AND seller_id = ?', id, req.shop.id) : null;
  if (!note) throw new HttpError(404, 'That notification does not exist.');
  if (!note.read_at) await db.run('UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL', nowIso(), note.id);
  res.json({ ok: true, unread: await unreadCount(req.shop.id) });
});

module.exports = router;
