// app.js - the Bazaar Lane app itself (every route and page). server.js runs it on a laptop; netlify/functions/app.js
// runs it live on Netlify. Nothing here listens on a port or starts a timer.
const path = require('path');
const express = require('express');
const { ready, loadPhoto } = require('./db');
const auth = require('./auth');
const payments = require('./payments');
const { cdnCaching, PHOTO_HEADERS } = require('./cdn-cache');
const { KIT_FILES, FONT_FOLDER, FONT_ADDRESS } = require('./static-files');

// Payments are TEST MODE only: a live Razorpay key stops the app before it starts.
if (payments.hasLiveKey()) {
  console.error('A live (or unknown) Razorpay key is set. This app only takes TEST keys (rzp_test_...). Stopping.');
  process.exit(1); // on a laptop the app stops; live, the function cannot start either
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true); // live, Netlify passes on the visitor's address and https

// Nothing is answered before the database is ready (the first request after a start waits a moment).
app.use(async (req, res, next) => {
  await ready();
  next();
});

// Extra safety on every answer: scripts, styles, fonts and pictures only from this site (React, the kit and the font are
// served by this app, see below), no framing, no leaking links to other sites.
// Only when Razorpay test keys are set, its checkout script and window are allowed too.
const RAZORPAY_ALLOWED = payments.PROVIDER === 'razorpay'
  ? { script: ' https://checkout.razorpay.com', frame: "; frame-src https://api.razorpay.com https://checkout.razorpay.com", connect: ' https://lumberjack.razorpay.com https://api.razorpay.com' }
  : { script: '', frame: '', connect: '' };
const SAFETY_POLICY = `default-src 'self'; script-src 'self'${RAZORPAY_ALLOWED.script}; style-src 'self'; font-src 'self'; `
  + `img-src 'self' data:; connect-src 'self'${RAZORPAY_ALLOWED.connect}; object-src 'none'; base-uri 'none'; `
  + `frame-ancestors 'none'; form-action 'self'${RAZORPAY_ALLOWED.frame}`;
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': SAFETY_POLICY,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  next();
});

app.use(express.json({ limit: '20kb' }));
app.use(auth.loadUser); // finds who is logged in, for every request

// Staff pages (/admin and /seller): only the right login can open them. The seller sign-up page is open to everyone.
app.use(auth.protectStaffPages);

// Answers from /api can hold private details (a tracking page, a seller's orders), so browsers must not keep copies.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// Live: public answers for visitors who are not logged in may be kept a short while by Netlify's CDN (cdn-cache.js).
app.use(cdnCaching);

// One file of routes for each area. More areas are added in later sectors.
app.use(require('./routes/auth'));
app.use(require('./routes/account')); // customer accounts: /account, /register, orders and the saved wishlist
app.use(require('./routes/sellers'));
app.use(require('./routes/products'));
app.use(require('./routes/bulk')); // sellers' bulk product upload from a CSV file (vendor team)
app.use(require('./routes/gallery')); // a product's extra photos and details list
app.use(require('./routes/storefront'));
app.use(require('./routes/discover')); // makers, recommendations, find by photo (discovery team)
app.use(require('./routes/home'));
app.use(require('./routes/ai')); // the concierge and Write it for me (Claude; the key comes from the environment only)
app.use(require('./routes/concierge')); // POST /api/concierge: the gift concierge engine (also behind /api/ai/concierge)
app.use(require('./routes/giftboxes')); // curated gift boxes (/gift-boxes) and the admin's Gift boxes page
app.use(require('./routes/checkout'));
app.use(require('./routes/fulfilment'));
app.use(require('./routes/returns')); // returns after delivery and the admin's Returns and complaints (fulfilment team)
app.use(require('./routes/notifications')); // the seller's in-app notifications (fulfilment team)
app.use(require('./routes/payments'));
app.use(require('./routes/reviews'));
app.use(require('./routes/commissions'));
const trust = require('./routes/trust');
app.use(trust);
app.use(require('./routes/seasons'));
app.use(require('./routes/dashboard'));
app.use(require('./routes/admin-insights')); // admin: audit log, vendor performance, product and order search, customers (admin team)

// Any other /api address does not exist.
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'That address does not exist.' });
});

// Pages, styles and scripts live in the public folder. The browser may keep styles and scripts, but asks each time
// whether they changed (a quick "not changed" answer), so an update shows at once.
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, file) => {
    if (/\.(css|js)$/.test(file)) res.set('Cache-Control', 'no-cache'); // kept, but checked each time, so an update shows at once
  },
}));

// The Interaction Kit's look (kit/), and React 18 and the Instrument Sans font from node_modules. Only these files
// are served (listed in static-files.js), from this app, never from an outside website.
for (const [address, file] of Object.entries(KIT_FILES)) {
  app.get(address, (req, res) => res.sendFile(path.join(__dirname, file), { maxAge: '7d' })); // fixed versions: kept 7 days
}
// The font: its four weights (400, 500, 600, 700) and their font files.
app.get(FONT_ADDRESS, (req, res) => {
  res.sendFile(path.join(__dirname, FONT_FOLDER, req.params[0]), { maxAge: '30d' });
});

// Photos (kept in the database under random names made by the server). A name never changes its photo, so browsers
// may keep it for a year.
app.get(/^\/uploads\/([a-f0-9]{32}\.(?:jpg|png|webp))$/, async (req, res, next) => {
  const photo = await loadPhoto(req.params[0]);
  if (!photo) return next();
  res.set({ 'Content-Type': photo.type, ...PHOTO_HEADERS }).send(photo.bytes);
});

// Any other page does not exist (also an address with a broken %-code): the friendly "page not found" page, with
// the search box and a link home.
app.use(trust.sendNotFound);

// Every error ends up here and goes back as a plain message: { error: '...' }.
app.use((err, req, res, next) => {
  if (err instanceof auth.HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'The data sent was not valid.' });
  if (err.type === 'entity.too.large' && req.path.endsWith('/photo')) {
    return res.status(413).json({ error: 'The photo must be 2 MB or smaller.' });
  }
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'The data sent was too big.' });
  // Other mistakes in the request itself (for example a broken %-code in the address) are the sender's, not the server's.
  // A person opening a page gets a plain sentence; the pages' own requests to /api get { error }.
  if (Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
    if (!req.path.startsWith('/api/')) {
      return res.status(err.status).type('text').send('That address is not valid. Go to the home page: /');
    }
    return res.status(err.status).json({ error: 'The address or the data sent was not valid.' });
  }
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server.' });
});

module.exports = app;
