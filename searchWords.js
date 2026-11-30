// searchWords.js - how search understands what a customer typed: small letters without accents, plurals ("pickles"
// finds "pickle"), everyday Indian words ("achaar" finds pickle, "diya" finds lamp), and a relevance score so the best
// matches come first: the name starting with the words > the name containing them > the category > the shop > the
// description. Every word typed must match somewhere, so "christmas" only finds products that really say Christmas.

// Words that mean the same thing. Each group is searched as one: typing any word finds the others too.
const SYNONYM_GROUPS = [
  ['pickle', 'achaar', 'achar', 'aachar', 'pikle', 'pickel'],
  ['lamp', 'diya', 'deepak', 'lantern'],
  ['sari', 'saree'],
  ['dupatta', 'stole', 'chunni', 'chunri'],
  ['tea', 'chai'],
  ['sweet', 'mithai'],
  ['snack', 'namkeen'],
  ['spice', 'masala'],
  ['bangle', 'chooda', 'chura', 'choodi', 'churi'],
  ['pot', 'handi', 'matka'],
  ['bag', 'jhola', 'thaila'],
  ['jaggery', 'gur', 'gud'],
  ['honey', 'shahad'],
  ['incense', 'agarbatti', 'dhoop'],
  ['earring', 'jhumka', 'jhumki'],
  ['necklace', 'haar'],
  ['lentil', 'dal', 'daal'],
  ['flour', 'atta'],
  ['soap', 'sabun'],
  ['broom', 'jhadu'],
  ['candle', 'mombatti'],
  ['blanket', 'razai', 'quilt'],
  ['basket', 'tokri'],
  ['cushion', 'pillow'],
  ['christmas', 'xmas'],
];

// Text in the form search compares: small letters, no accents (so "CRÈME" finds "Crème").
function plainText(text) {
  return String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

// One typed word and its singular ("pickles" -> "pickle", "boxes" -> "box", "candies" -> "candy").
function ownForms(word) {
  const forms = new Set([word]);
  if (word.length >= 4 && word.endsWith('s') && !word.endsWith('ss')) forms.add(word.slice(0, -1));
  if (word.length >= 5 && word.endsWith('es')) forms.add(word.slice(0, -2));
  if (word.length >= 5 && word.endsWith('ies')) forms.add(word.slice(0, -3) + 'y');
  return [...forms];
}

// The word's own forms plus every synonym of them.
function wordForms(word) {
  const forms = new Set(ownForms(word));
  for (const form of [...forms]) {
    for (const group of SYNONYM_GROUPS) if (group.includes(form)) group.forEach((same) => forms.add(same));
  }
  return [...forms];
}

// What was typed, as a list of words, each with its forms. Words without a letter or a digit (like "%") are dropped;
// when nothing is left, nothing matches.
function readQuery(searchText) {
  const words = plainText(searchText).split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));
  return { whole: words.join(' '), words: words.map((word) => ({ typed: word, own: ownForms(word), forms: wordForms(word) })) };
}

// True when text has a word that starts with this form ("green chilli pickle" has a word starting with "pick").
function hasWordStarting(text, form) {
  const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}`, 'u').test(text);
}

// True when text has this form as a whole word ("assam tea" has "tea"; "tealight" does not).
function hasWholeWord(text, form) {
  const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'u').test(text);
}

// How well one typed word matches a product (0 = not at all). A synonym counts a little less than the word itself
// ("lamp" puts lamps before diyas). "gift" also matches every product its seller marked giftable.
function wordScore(word, fields, giftable) {
  let best = 0;
  if (word.typed.length >= 4 && fields.name.includes(word.typed)) best = 20; // part of the name, as typed
  for (const form of word.forms) {
    const less = word.own.includes(form) ? 0 : 2;
    if (hasWholeWord(fields.name, form)) best = Math.max(best, 35 - less);    // a whole word of the name ("tea", not "tealight")
    if (hasWordStarting(fields.name, form)) best = Math.max(best, 30 - less); // a word of the name starts with it
    if (hasWordStarting(fields.category, form)) best = Math.max(best, 10 - less);
    if (hasWordStarting(fields.shop, form)) best = Math.max(best, 6 - less);
    if (form.length >= 3 && hasWordStarting(fields.description, form)) best = Math.max(best, 3 - less);
  }
  if (giftable && word.forms.some((form) => form === 'gift')) best = Math.max(best, 8);
  return best;
}

// The relevance of a product for the query, or 0 when one of the words does not match it.
// product: { name, category_name, shop_name, description, giftable }.
function relevance(query, product) {
  if (query.words.length === 0) return 0;
  const fields = {
    name: plainText(product.name),
    category: plainText(product.category_name),
    shop: plainText(product.shop_name),
    description: plainText(product.description),
  };
  let total = 0;
  for (const word of query.words) {
    const score = wordScore(word, fields, product.giftable === 1 || product.giftable === true);
    if (score === 0) return 0;
    total += score;
  }
  if (fields.name === query.whole) total += 100;            // the exact name
  else if (fields.name.startsWith(query.whole)) total += 50; // the name starts with everything typed
  return total;
}

// Keeps the products that match the query, best first (ties in A to Z order). keepOrder: true keeps the order they
// came in (when the customer picked another sort).
function rankProducts(searchText, products, keepOrder = false) {
  const query = readQuery(searchText);
  const scored = products.map((product) => ({ product, score: relevance(query, product) })).filter((item) => item.score > 0);
  if (!keepOrder) {
    scored.sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name, 'en', { sensitivity: 'base' }));
  }
  return scored.map((item) => item.product);
}

// True when a word of a category or shop name starts with every typed word (for the suggestions while typing).
function nameMatches(searchText, name) {
  const query = readQuery(searchText);
  const text = plainText(name);
  return query.words.length > 0 && query.words.every((word) => word.forms.some((form) => hasWordStarting(text, form)));
}

module.exports = { rankProducts, nameMatches, readQuery, plainText, SYNONYM_GROUPS };
