// pages.js - sends a page from the public folder with its own title and meta description written in by the server,
// so search engines (and link previews) can read them before any script runs.
const fs = require('fs');
const path = require('path');

const PUBLIC_FOLDER = path.join(__dirname, 'public');
const MARKETPLACE_NAME = process.env.MARKETPLACE_NAME || 'Bazaar Lane';
const { seasonForRequest } = require('./seasons');
const { db, photoUrl } = require('./db');
const { siteUrl } = require('./site-url');

// Text made safe to put inside HTML (names come from sellers, so they are never trusted).
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

// Turns a name into the end of a clean address: "Green Chilli Pickle" -> "green-chilli-pickle".
function slugify(text) {
  return String(text).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
}

// "Green Chilli Pickle by Chilli Lane Pantry" -> "Green Chilli Pickle by Chilli Lane Pantry | Bazaar Lane".
function pageTitle(text) {
  return text ? `${text} | ${MARKETPLACE_NAME}` : MARKETPLACE_NAME;
}

// A description of at most 160 characters, on one line.
function shortDescription(text) {
  const oneLine = String(text || '').replace(/\s+/g, ' ').trim();
  return oneLine.length > 160 ? oneLine.slice(0, 157).trimEnd() + '...' : oneLine;
}

// Sends public/<file> with this title and description (status 200, or another, like 404). Without a title, the
// page keeps its own. fill: { name: text } puts each text (escaped) where the page has {{name}}.
// Every page also gets link-preview tags (Open Graph and Twitter: title, description, picture, address) and its
// canonical address, so a link pasted in a chat shows a card. Optional: image (a /uploads/... address; else a
// category photo), type ('website' or 'product'), canonical (the clean address; else this page's address without
// its ?... part), jsonLd (an object written as structured data for search engines), bodyExtra (HTML the caller has
// already made safe, put just before the footer).
// While a season is on (seasons.js), the page also gets data-season="<key>" on its <html> tag and that season's CSS
// and script, written in here on the server, so the festival look shows from the first paint. When no season is
// on, nothing of the season is sent at all.
async function sendPage(res, file, { title, description, status = 200, fill = {}, image, type, canonical, jsonLd, bodyExtra } = {}) {
  let html = fs.readFileSync(path.join(PUBLIC_FOLDER, file), 'utf8');
  for (const [name, text] of Object.entries(fill)) html = html.split(`{{${name}}}`).join(escapeHtml(text));
  if (title) {
    html = html.replace(/<meta name="description"[^>]*>\s*/i, '');
    html = html.replace(/<title>[\s\S]*?<\/title>/i,
      `<title>${escapeHtml(title)}</title>\n  <meta name="description" content="${escapeHtml(shortDescription(description))}">`);
  }
  const req = res.req;
  const tags = await previewTags(html, { req, status, image, type, canonical, jsonLd });
  html = html.replace(/<\/head>/i, `${tags}</head>`);
  if (bodyExtra) html = html.replace(/<footer/i, `${bodyExtra}\n  <footer`);
  html = dressForSeason(html, await seasonForRequest(req));
  res.status(status).type('html').send(html);
}

// The link-preview and search-engine tags for a page: canonical address, Open Graph, Twitter card and (optional)
// structured data. The title and description are read back from the page itself, so they always match.
async function previewTags(html, { req, status, image, type = 'website', canonical, jsonLd }) {
  const site = siteUrl(req);
  const title = decodeHtml((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || MARKETPLACE_NAME);
  const description = decodeHtml((html.match(/<meta name="description" content="([^"]*)"/i) || [])[1] || '');
  const address = site + (canonical || req.path);
  const isPrivate = /^\/(track|pay)(\/|$)/.test(req.path); // tracking and payment links hold a private token
  const imagePath = image || await defaultImage();
  const picture = imagePath ? site + imagePath : '';
  const lines = [
    status === 200 && !isPrivate ? `<link rel="canonical" href="${escapeHtml(address)}">` : '',
    `<meta property="og:site_name" content="${escapeHtml(MARKETPLACE_NAME)}">`,
    `<meta property="og:type" content="${escapeHtml(type)}">`,
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta property="og:description" content="${escapeHtml(description)}">`,
    isPrivate ? '' : `<meta property="og:url" content="${escapeHtml(address)}">`,
    picture ? `<meta property="og:image" content="${escapeHtml(picture)}">` : '',
    picture ? `<meta property="og:image:alt" content="${escapeHtml(title)}">` : '',
    `<meta name="twitter:card" content="${picture ? 'summary_large_image' : 'summary'}">`,
    `<meta name="twitter:title" content="${escapeHtml(title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(description)}">`,
    picture ? `<meta name="twitter:image" content="${escapeHtml(picture)}">` : '',
    jsonLd ? `<script type="application/ld+json">${jsonForHtml(jsonLd)}</script>` : '',
  ].filter(Boolean);
  return '  ' + lines.join('\n  ') + '\n';
}

// A picture for pages without their own: the photo of the first category that has one (looked up once every 10
// minutes), or null when there is none.
let defaultImageCache = { address: null, until: 0 };
async function defaultImage() {
  if (Date.now() < defaultImageCache.until) return defaultImageCache.address;
  let address = null;
  try {
    const row = await db.get("SELECT photo FROM categories WHERE photo IS NOT NULL AND photo <> '' ORDER BY id LIMIT 1");
    address = row ? photoUrl(row.photo) : null;
  } catch (error) {
    address = null; // the page still goes out; the preview just has no picture
  }
  defaultImageCache = { address, until: Date.now() + 10 * 60 * 1000 };
  return address;
}

// Structured data as text that is safe inside <script type="application/ld+json">: no "<" (so "</script>" in a
// seller's text cannot end the block early) and no line separators.
function jsonForHtml(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

// The opposite of escapeHtml, for reading the title back out of a page.
function decodeHtml(text) {
  return String(text).replace(/&(amp|lt|gt|quot|#39);/g, (all, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[name]);
}

// Writes the season into the page: the <html> tag, its stylesheet (after style.css) and its script (last).
function dressForSeason(html, season) {
  if (!season) return html;
  const key = escapeHtml(season.key);
  const preview = season.preview ? ' data-season-preview="yes"' : '';
  return html
    .replace(/<html lang="en">/i, `<html lang="en" data-season="${key}"${preview}>`)
    .replace(/<\/head>/i, `  <link rel="stylesheet" href="/seasons/${key}.css">\n</head>`)
    .replace(/<\/body>/i, `  <script src="/seasons/${key}.js" defer></script>\n</body>`);
}

module.exports = { sendPage, slugify, pageTitle, escapeHtml, shortDescription, jsonForHtml, MARKETPLACE_NAME };
