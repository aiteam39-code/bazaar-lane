// picked-for-you.js - "Picked for you": a row of products picked by the server (POST /api/recommendations) from what
// this browser looked at recently and saved to the wishlist (and, for a signed-in customer, their own past orders).
// A new visitor sees "Popular and new" instead, and the heading says so. Recently viewed products are kept in this
// browser only (bazaarRecent, the newest 20). Loaded by home.js and product.js.

const RECENT_KEY = 'bazaarRecent';
const MOST_RECENT = 20;

// The product numbers this browser viewed, newest first (broken values are left out).
function readRecentlyViewed() {
  try {
    const saved = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(saved) ? saved.filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, MOST_RECENT) : [];
  } catch (e) {
    return [];
  }
}

// Remembers that this product was viewed (it moves to the front).
function rememberViewed(productId) {
  const list = [productId, ...readRecentlyViewed().filter((id) => id !== productId)].slice(0, MOST_RECENT);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch (e) {
    // Saving is blocked: the picks just stay general.
  }
}

// Adds the row just after the element with id afterId. exclude: product numbers not to show (like this page's
// product). skipNewOnly: leave the row out when all it would show is the newest products (the home page has those).
// The row is left out when there is nothing to show or the server cannot be reached.
async function showPickedForYou({ afterId, exclude = [], limit = 8, skipNewOnly = false }) {
  const anchor = document.getElementById(afterId);
  if (!anchor) return;
  try {
    const answer = await api('POST', '/api/recommendations', {
      viewed: readRecentlyViewed(), wishlist: readWishlist(), exclude, limit, skip_new_only: skipNewOnly,
    });
    if (answer.products.length === 0) return;
    anchor.after(pickedSection(answer));
  } catch (e) {
    // No row: the rest of the page works as before.
  }
}

// The section: a heading (Picked for you, or Popular and new), one line saying why, and the product cards.
function pickedSection(answer) {
  const section = make('section', 'picked-section');
  section.setAttribute('aria-labelledby', 'picked-title');
  const title = make('h2', '', answer.title);
  title.id = 'picked-title';
  const grid = make('div', 'product-grid picked-row');
  grid.append(...answer.products.map(productCard));
  section.append(title, make('p', 'small muted', answer.note), grid);
  return section;
}
