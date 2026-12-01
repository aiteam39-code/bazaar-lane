// cdn-cache.js - lets the CDN (Netlify's or Vercel's) keep copies of PUBLIC answers for a short while, so a busy moment (many visitors
// at once) is answered from the CDN instead of starting the function (and the database) for every request.
// Only for visitors who are NOT logged in (no bl_session cookie) and never for an admin's ?preview. Only answers with
// status 200 and no cookie being set are kept. Private things (the bag, checkout, tracking, payments, seller and admin
// pages and their /api) are never in these lists, so they are never kept. Netlify empties the CDN on every deploy.
// On a laptop these headers do nothing (there is no CDN).

// Public data every page asks for: the CDN keeps it 5 minutes (and may hand out the old copy for 10 more minutes
// while it fetches a new one); a browser keeps it 1 minute.
const PUBLIC_API = new Set(['/api/categories', '/api/header', '/api/info', '/api/home', '/api/home/rows', '/api/shops']);
const PUBLIC_API_HEADERS = {
  'Cache-Control': 'public, max-age=60',
  'Netlify-CDN-Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600, durable',
  'Vercel-CDN-Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600', // the same rule on Vercel
};

// Customer pages that look the same for every visitor (the server writes their title, description and season look):
// the CDN keeps them 1 minute; a browser always asks again.
const PUBLIC_PAGE = /^\/(?:|search|sell|christmas|about|how-it-works|faq|contact|terms|privacy|refunds|shipping|seller-guidelines|sitemap\.xml|robots\.txt|product\/[^/]+|category\/[^/]+|store\/[^/]+)$/;
const PUBLIC_PAGE_HEADERS = {
  'Cache-Control': 'public, max-age=0, must-revalidate',
  'Netlify-CDN-Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300, durable',
  'Vercel-CDN-Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300',
};

// True when the request carries a login cookie (then nothing is kept: the answer may be personal).
function hasLoginCookie(req) {
  return /(?:^|;\s*)bl_session=/.test(req.get('cookie') || '');
}

// Which CDN headers this request may get (or null for none).
function cdnHeadersFor(req) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return null;
  if (hasLoginCookie(req) || 'preview' in req.query) return null;
  if (PUBLIC_API.has(req.path)) return PUBLIC_API_HEADERS;
  if (PUBLIC_PAGE.test(req.path)) return PUBLIC_PAGE_HEADERS;
  return null;
}

// Express middleware: adds the CDN headers just before the answer goes out, only when it is a plain 200 answer.
function cdnCaching(req, res, next) {
  const headers = cdnHeadersFor(req);
  if (!headers) return next();
  const writeHead = res.writeHead;
  res.writeHead = function writeHeadWithCdnHeaders(status, ...rest) {
    const code = typeof status === 'number' ? status : res.statusCode;
    if (code === 200 && !res.getHeader('Set-Cookie')) {
      for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
      res.setHeader('Netlify-Vary', 'cookie=bl_session'); // a logged-in visitor never gets a kept copy
    }
    return writeHead.call(this, status, ...rest);
  };
  next();
}

// Photos have random names that never change their picture: kept for a year, by the CDN and by browsers.
const PHOTO_HEADERS = {
  'Cache-Control': 'public, max-age=31536000, immutable',
  'Netlify-CDN-Cache-Control': 'public, max-age=31536000, immutable, durable',
  'Vercel-CDN-Cache-Control': 'public, max-age=31536000, immutable',
};

module.exports = { cdnCaching, cdnHeadersFor, PHOTO_HEADERS };
