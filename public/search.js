// search.js - /search?search=... (or ?q=...): the products that can be bought, with filters (price from and to, shop, city,
// rating) and sorting, all kept in the page address so a search can be shared.

// The title says what was searched for.
function showSearchTitle() {
  const address = new URLSearchParams(location.search);
  const search = address.get('search') || address.get('q');
  document.getElementById('search-title').textContent = search ? `Results for "${search}"` : 'Search all products';
}

// "Try the gift concierge for this": when nothing was found, or the words read like a request (4 or more words),
// a link to /concierge?q=... which asks the concierge the same words at once.
function showConciergeBanner(found) {
  const address = new URLSearchParams(location.search);
  const search = (address.get('search') || address.get('q') || '').trim();
  const words = search.split(/\s+/).filter(Boolean).length;
  const banner = document.getElementById('concierge-banner');
  if (!search || search.length > 300 || (found > 0 && words < 4)) { banner.classList.add('hidden'); return; }
  const link = make('a', 'button secondary', 'Try the gift concierge for this');
  link.href = '/concierge?q=' + encodeURIComponent(search);
  banner.replaceChildren(make('p', '', found === 0 ? 'Nothing matched those words exactly.' : 'This sounds like a gift request.'), link);
  banner.classList.remove('hidden');
}

// Builds the filters and loads the results.
async function loadSearch() {
  showSearchTitle();
  try {
    await buildFilterForm(document.getElementById('filters'));
    const data = await loadProductList(document.getElementById('products'), {}, document.getElementById('result-count'));
    showConciergeBanner(data.products.length);
  } catch (error) {
    showMessage(document.getElementById('message'), error.message, 'error');
  }
}

loadSearch();
