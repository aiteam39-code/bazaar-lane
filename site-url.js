// site-url.js - the site's public address, like https://bazaar-lane.netlify.app (never with a / at the end).
// Used wherever the server writes a full link: robots.txt, sitemap.xml, emails, share tags.
// 1. SITE_URL, when it is set (Netlify: Site configuration > Environment variables).
// 2. Else Netlify's own URL variable, or Vercel's VERCEL_PROJECT_PRODUCTION_URL (live).
// 3. Else the address the visitor used (live, Netlify passes it on as x-forwarded-host; https except on this laptop).
// 4. Else (no request, for example an email sent by a timer) Netlify's own URL variable, then this laptop (the visitor's host is only used on a laptop or test copy).
const LAPTOP_URL = `http://localhost:${Number(process.env.PORT) || 3000}`;

// The address without a / at the end.
function withoutSlash(address) {
  return String(address).replace(/\/+$/, '');
}

// True for this laptop's own addresses (they stay http).
function isLaptopHost(host) {
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
}

// The site's address for this request (req may be left out).
function siteUrl(req) {
  if (process.env.SITE_URL) return withoutSlash(process.env.SITE_URL);
  // Live, Netlify's own URL comes before any request header, so a made-up Host can never reach a cached page.
  if (process.env.URL) return withoutSlash(process.env.URL);
  // On Vercel, its own address for the live site (a host name without https://).
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return 'https://' + withoutSlash(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  const forwarded = req && req.get ? (req.get('x-forwarded-host') || req.get('host') || '') : '';
  const host = forwarded.split(',')[0].trim();
  if (/^[a-z0-9.-]+(:\d+)?$/i.test(host) || /^\[::1\](:\d+)?$/.test(host)) {
    return (isLaptopHost(host) ? 'http://' : 'https://') + host.toLowerCase();
  }
  if (process.env.URL) return withoutSlash(process.env.URL); // set by Netlify for the live site
  return LAPTOP_URL;
}

module.exports = { siteUrl };
