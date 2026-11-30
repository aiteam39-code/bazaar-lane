// category.js - a category page (/category/<slug>): a breadcrumb, the category's name, the category chips, and a grid
// of the category's products that can be bought (the same kit product cards as search), with the filters and sorting
// from listing.js. The products are asked for the moment the page starts, so the grid fills fast.
// "Turn the carousel" (?view=carousel) shows the same products on the 3D ring (carousel.js) instead.
// ?view=list is the grid too (old links keep working). The chips switch category without loading a new page.

let categoryCarousel = null;
let categoriesAsk = null; // the one /api/categories request, shared by every load

// The category's clean name in the address: /category/home-and-kitchen -> "home-and-kitchen".
function chosenCategorySlug() {
  return pagePathPart(2);
}

// True when the address asks for the turning carousel (?view=carousel).
function showsCarousel() {
  return new URLSearchParams(location.search).get('view') === 'carousel';
}

// Every category (asked for once).
function loadCategories() {
  if (!categoriesAsk) categoriesAsk = api('GET', '/api/categories').then((data) => data.categories);
  return categoriesAsk;
}

// The name the server already put in the page title ("Pantry and spices | Bazaar Lane" -> "Pantry and spices").
function nameFromTitle() {
  return document.title.split(' | ')[0];
}

// Starts the products request first, then fills in the heading, the chips and the filters around it.
async function loadCategoryPage(swing) {
  const slug = chosenCategorySlug();
  const productsAsk = showsCarousel() ? askCarouselProducts(slug) : askGridProducts(slug);
  productsAsk.catch(() => {}); // a problem is shown below; this only stops a second, unhandled report
  try {
    const categories = await loadCategories();
    const category = categories.find((c) => c.slug === slug);
    if (!category) return showCategoryNotFound();
    showCategoryHeading(category, categories);
    if (!showsCarousel()) await buildFilterForm(document.getElementById('filters'), { category: category.slug });
    const products = await productsAsk;
    if (showsCarousel()) showCarousel(category, products, swing);
  } catch (error) {
    if (error.status === 404) return showCategoryNotFound();
    showMessage(document.getElementById('message'), error.message, 'error');
  }
}

// The grid: SkeletonCards at once, then the kit's product cards (listing.js asks the server with the address's filters).
function askGridProducts(slug) {
  document.getElementById('carousel-host').classList.add('hidden');
  document.getElementById('list').classList.remove('hidden');
  return loadProductList(document.getElementById('products'), { category: slug }, document.getElementById('result-count'));
}

// The carousel's products (no filters on the ring).
async function askCarouselProducts(slug) {
  document.getElementById('list').classList.add('hidden');
  const data = await api('GET', '/api/products?category=' + encodeURIComponent(slug));
  return data.products;
}

// The name, the breadcrumb, the chips and the view link.
function showCategoryHeading(category, categories) {
  document.title = `${category.name} | ${siteName()}`;
  document.getElementById('category-name').textContent = category.name;
  document.getElementById('crumb-name').textContent = category.name;
  showChips(categories, category.slug);
  showViewLinks(category.slug);
  document.getElementById('not-found').classList.add('hidden');
  document.getElementById('category').classList.remove('hidden');
}

// The products on the turning ring.
function showCarousel(category, products, swing) {
  const host = document.getElementById('carousel-host');
  host.classList.remove('hidden');
  if (!categoryCarousel) categoryCarousel = new ProductCarousel(host, '');
  categoryCarousel.setLabel(`${category.name}: products`);
  categoryCarousel.show(products, swing);
}

// One small chip per category in a single sideways-scrolling strip. A plain click shows that category without
// loading a new page, keeping the filters (or the carousel) the address has now.
function showChips(categories, chosenSlug) {
  const chips = categories.map((category) => {
    const link = make('a', category.slug === chosenSlug ? 'chip active' : 'chip', category.name);
    link.href = '/category/' + category.slug + location.search;
    if (category.slug === chosenSlug) link.setAttribute('aria-current', 'page');
    link.addEventListener('click', (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; // a new tab
      event.preventDefault();
      history.pushState(null, '', link.href);
      loadCategoryPage(true);
    });
    return link;
  });
  const strip = document.getElementById('categories');
  strip.replaceChildren(...chips);
  const active = strip.querySelector('.active');
  if (active) strip.scrollLeft += active.getBoundingClientRect().left - strip.getBoundingClientRect().left - 16; // the chosen category is in view
}

// "Turn the carousel" under the grid's heading, or "See all as a grid, with filters" while the carousel shows.
function showViewLinks(slug) {
  const turning = showsCarousel();
  const link = make('a', '', turning ? 'See all as a grid, with filters' : 'Turn the carousel');
  link.href = '/category/' + slug + (turning ? '' : '?view=carousel');
  document.getElementById('view-links').replaceChildren(link);
}

// "This category does not exist".
function showCategoryNotFound() {
  document.title = 'Category not found | ' + siteName();
  document.getElementById('category').classList.add('hidden');
  document.getElementById('products').replaceChildren(); // no SkeletonCards left behind
  document.getElementById('not-found').classList.remove('hidden');
}

// The filters start open beside the grid on a wide screen (900px and up, see style.css) and folded above it on a phone or tablet.
function openFiltersOnWideScreens() {
  document.getElementById('filter-box').open = window.matchMedia('(min-width: 900px)').matches;
}

window.addEventListener('popstate', () => loadCategoryPage(true));

document.getElementById('category-name').textContent = nameFromTitle();
openFiltersOnWideScreens();
loadCategoryPage(false);
