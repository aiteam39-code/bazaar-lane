// audit.js - the audit trail: one line in audit_log for every admin action (who, what, on what, details, when).
// Routes call logAudit(req, action, target, details) right after the change was saved. A line is never changed or
// deleted. Writing the line never stops the action itself: if it fails, the problem is printed for the server log.
const { db, nowIso } = require('./db');

// The actions the audit page can filter by, with the words it shows. A new action still works without being listed.
const AUDIT_ACTIONS = {
  'shop.approve': 'Shop approved',
  'shop.reject': 'Shop rejected',
  'shop.suspend': 'Shop suspended',
  'shop.reactivate': 'Shop reactivated',
  'product.hide': 'Product hidden',
  'product.unhide': 'Product shown again',
  'commission.default': 'Default rate changed',
  'commission.category': 'Category rate changed',
  'commission.shop': 'Shop rate changed',
  'commission.early_bird': 'Early-bird offer changed',
  'category.add': 'Category added',
  'payout.record': 'Payout recorded',
  'order.cancel': 'Order part cancelled',
  'order.deliver': 'Order part marked delivered',
  'help.resolve': 'Help request resolved',
  'refund.retry': 'Refund tried again',
  'payments.cod': 'Cash on delivery switched',
  'payments.expiry': 'Unpaid orders check run',
  'season.change': 'Season changed',
  'promo.change': 'Promo card changed',
  'promo.photo': 'Promo card photo changed',
  'category.photo': 'Category photo changed',
  'review.hide': 'Review hidden',
  'review.show': 'Review shown again',
  'report.hide': 'Reported product hidden',
  'report.dismiss': 'Report dismissed',
};

// Writes one audit line. req tells who did it (the logged-in person). target is short text like "shop 3 (Chilli Lane
// Pantry)"; details is anything useful (an object is saved as JSON text). Long text is cut to keep the table small.
async function logAudit(req, action, target, details) {
  try {
    const user = (req && req.user) || {};
    const detailText = typeof details === 'string' ? details : details === undefined ? '' : JSON.stringify(details);
    await db.run('INSERT INTO audit_log (user_id, user_email, role, action, target, details, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      user.id || null, String(user.email || ''), String(user.role || ''), String(action).slice(0, 60),
      String(target ?? '').slice(0, 200), detailText.slice(0, 1000), nowIso());
  } catch (err) {
    console.error('The audit line could not be written:', action, err.message);
  }
}

module.exports = { logAudit, AUDIT_ACTIONS };
