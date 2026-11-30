// makers.js - /makers and /makers/<city>: every open shop, grouped by state and then city, with how many shops each
// place has. The State and City lists narrow it down (kept in the address: ?state=Bihar or /makers/jaipur, so a
// place can be shared). Each shop card shows a photo, its name, its place, how many products it has to buy, its
// rating and the start of its story, and opens its shop page.

const STORY_PREVIEW = 140; // characters of the story shown on a card

// What the address asks for: { state, citySlug }.
function chosenPlace() {
  const address = new URLSearchParams(location.search);
  const citySlug = pagePathPart(2) || slugOfPlace(address.get('city') || '');
  return { state: address.get('state') || '', citySlug };
}

// "Navi Mumbai" -> "navi-mumbai" (the same rule as the server's slugify).
function slugOfPlace(name) {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// Loads every maker and draws the chosen place.
async function loadMakers() {
  try {
    const data = await api('GET', '/api/makers');
    const choice = chosenPlace();
    fillPlaceLists(data.states, choice);
    drawMakers(data, choice);
  } catch (error) {
    showMessage(document.getElementById('message'), error.message, 'error');
  }
}

// The State and City lists, with the counts, and the chosen ones selected. Choosing a city opens /makers/<city>.
function fillPlaceLists(states, choice) {
  const stateBox = document.getElementById('maker-state');
  const cityBox = document.getElementById('maker-city');
  for (const state of states) {
    const option = make('option', '', `${state.state} (${state.shop_count})`);
    option.value = state.state;
    option.selected = state.state === choice.state;
    stateBox.append(option);
  }
  const drawCities = () => {
    const shown = stateBox.value ? states.filter((state) => state.state === stateBox.value) : states;
    const cities = shown.flatMap((state) => state.cities).sort((a, b) => a.city.localeCompare(b.city));
    cityBox.replaceChildren(make('option', '', 'Every city'), ...cities.map((city) => {
      const option = make('option', '', `${city.city} (${city.shop_count})`);
      option.value = city.slug;
      option.selected = city.slug === choice.citySlug;
      return option;
    }));
    cityBox.firstChild.value = '';
  };
  drawCities();
  stateBox.addEventListener('change', drawCities);
  document.getElementById('maker-filters').addEventListener('submit', (event) => {
    event.preventDefault();
    if (cityBox.value) location.href = '/makers/' + encodeURIComponent(cityBox.value);
    else location.href = '/makers' + (stateBox.value ? '?state=' + encodeURIComponent(stateBox.value) : '');
  });
}

// The shops in the chosen place, under a heading for each state and city.
function drawMakers(data, choice) {
  const shops = data.shops.filter((shop) => (!choice.citySlug || shop.city_slug === choice.citySlug)
    && (!choice.state || (shop.state || 'Other places') === choice.state));
  const cityName = choice.citySlug && shops[0] ? shops[0].city : '';
  if (cityName) {
    document.getElementById('makers-title').textContent = 'Makers in ' + cityName;
    document.getElementById('crumb-city').replaceChildren(make('span', '', ' › '), make('span', '', cityName));
    document.getElementById('crumb-city').firstChild.setAttribute('aria-hidden', 'true');
  } else if (choice.state) {
    document.getElementById('makers-title').textContent = 'Makers in ' + choice.state;
  }
  document.getElementById('maker-count').textContent = shops.length === 0 ? ''
    : `${shops.length} shop${shops.length === 1 ? '' : 's'} in ${placesCount(shops)}`;
  document.getElementById('no-makers').classList.toggle('hidden', shops.length > 0);
  const states = data.states.filter((state) => shops.some((shop) => (shop.state || 'Other places') === state.state));
  document.getElementById('maker-places').replaceChildren(...states.map((state) => stateSection(state, shops)));
}

// "3 cities" or "1 city".
function placesCount(shops) {
  const cities = new Set(shops.map((shop) => shop.city_slug || shop.state));
  return `${cities.size} ${cities.size === 1 ? 'place' : 'places'}`;
}

// One state: its name and shop count, links to its cities, and its shops' cards.
function stateSection(state, shops) {
  const section = make('section', 'maker-state');
  const id = 'state-' + slugOfPlace(state.state);
  section.setAttribute('aria-labelledby', id);
  const mine = shops.filter((shop) => (shop.state || 'Other places') === state.state);
  const title = make('h2', '', `${state.state} · ${mine.length} shop${mine.length === 1 ? '' : 's'}`);
  title.id = id;
  const cities = make('nav', 'chips chip-strip');
  cities.setAttribute('aria-label', 'Cities in ' + state.state);
  cities.append(...state.cities.map((city) => {
    const link = make('a', 'chip', `${city.city} (${city.shop_count})`);
    link.href = '/makers/' + encodeURIComponent(city.slug);
    if (city.slug === chosenPlace().citySlug) link.setAttribute('aria-current', 'page');
    return link;
  }));
  const grid = make('div', 'maker-grid');
  grid.append(...mine.map(makerCard));
  section.append(title, cities, grid);
  return section;
}

// One shop: photo, name, place, products to buy, rating, the start of its story, and a link to the shop.
function makerCard(shop) {
  const card = make('a', 'card maker-card');
  card.href = '/store/' + encodeURIComponent(shop.slug);
  const image = make('img', 'maker-photo');
  image.src = shop.cover_photo_url || placeholderArt(shop.slug.length * 13);
  image.alt = shop.cover_photo_url ? `A product from ${shop.shop_name}` : '';
  image.loading = 'lazy';
  image.width = 320;
  image.height = 400;
  const words = make('div', 'maker-words');
  words.append(make('h3', '', shop.shop_name));
  const place = [shop.city, shop.state].filter(Boolean).join(', ');
  if (place) words.append(make('p', 'vendor-line', place));
  words.append(ratingLine(shop.rating, shop.review_count, true));
  words.append(make('p', 'small muted', `${shop.product_count} product${shop.product_count === 1 ? '' : 's'} to buy`));
  const text = (shop.story || shop.description || '').trim();
  if (text) words.append(make('p', 'description', text.length > STORY_PREVIEW ? text.slice(0, STORY_PREVIEW - 1).trimEnd() + '…' : text));
  words.append(make('span', 'see-all', 'Visit the shop'));
  card.append(image, words);
  return card;
}

loadMakers();
