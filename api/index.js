// api/index.js - the live site on Vercel: every address that is not a static file (pages, /api, photos) is answered by
// the same Express app as on the laptop (app.js); vercel.json sends them here. The database is Supabase
// (DATABASE_URL, a secret set only in Vercel's project settings, never in a file).
// Live means production (the phone code is not shown unless SHOW_TEST_CODES=1) and the login cookie is https-only.
process.env.NODE_ENV = process.env.NODE_ENV || 'production';
process.env.COOKIE_SECURE = process.env.COOKIE_SECURE || '1';

const app = require('../app');
const payments = require('../payments');
const { ready } = require('../db');

// Vercel's free plan runs timed jobs only once a day, so unpaid online orders older than 30 minutes are also cancelled
// here: at most once every 5 minutes per running copy, just before a request is answered.
const EXPIRY_EVERY_MS = 5 * 60 * 1000;
let lastExpiryCheck = 0;

// Cancels expired unpaid orders when it is time (a problem here never stops the visitor's request).
async function expireUnpaidOrdersNow() {
  if (Date.now() - lastExpiryCheck < EXPIRY_EVERY_MS) return;
  lastExpiryCheck = Date.now();
  try {
    await ready();
    await payments.cancelExpiredPayments();
  } catch (err) {
    console.error('Could not cancel expired payments:', err.message);
  }
}

// Vercel calls this for each request.
module.exports = async (req, res) => {
  await expireUnpaidOrdersNow();
  return app(req, res);
};
