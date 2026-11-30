// sample-details.js - believable product details for the SAMPLE products (filled in once by db.js, only where a product
// has no details yet; a seller's own details are never replaced). Every value is plain text, shown as "label: value".
// Food gets Ingredients, Net quantity, Shelf life, Storage, Diet (Vegetarian, drawn with the green veg mark) and an
// FSSAI licence line marked "(sample)". Other things get Material, Size, Weight, Care, In the box and Made in.

// Food: [ingredients, shelf life].
const FOOD = {
  'Green Chilli Pickle': ['Green chillies, mustard oil, lemon juice, salt, mustard seeds, fenugreek, turmeric', '9 months'],
  'Red Chilli Garlic Chutney': ['Red chillies, garlic, mustard oil, salt, vinegar, cumin', '6 months'],
  'Hot Chilli Sauce': ['Red chillies, vinegar, garlic, sugar, salt', '9 months'],
  'Smoky Chilli Oil': ['Groundnut oil, dried red chillies, garlic, sesame seeds, salt', '6 months'],
  'Chilli Masala Spice Mix': ['Red chilli, coriander, cumin, black pepper, dry mango, salt', '9 months'],
  'Chilli Pickle Gift Box': ['Green chilli pickle, red chilli garlic chutney, mango pickle (see each jar)', '9 months'],
  'Whole Cumin Seeds': ['Cumin seeds', '12 months'],
  'Turmeric Powder': ['Turmeric', '12 months'],
  'Organic Jaggery Block': ['Organic sugarcane juice', '9 months'],
  'Organic Red Chilli Flakes': ['Organic dried red chillies', '12 months'],
  'Mango Chilli Jam': ['Mango pulp, sugar, red chilli, lemon juice', '9 months'],
  'Roasted Peanut Butter': ['Roasted peanuts, salt', '6 months'],
  'Turmeric Honey': ['Raw honey, turmeric, black pepper', '12 months'],
  'Roasted Sattu Flour': ['Roasted Bengal gram (chana)', '6 months'],
  'Mixed Fruit Jam': ['Apple, papaya, pineapple and grape pulp, sugar, lemon juice', '9 months'],
  'Wild Forest Honey': ['Raw forest honey', '18 months'],
  'Roasted Poha': ['Flattened rice (thick poha)', '6 months'],
  'Millet Muesli': ['Ragi flakes, jowar flakes, oats, almonds, raisins, pumpkin seeds, jaggery', '6 months'],
  'Almond Butter': ['Roasted almonds', '6 months'],
  'Amla Murabba': ['Indian gooseberry (amla), jaggery, cardamom', '12 months'],
  'Mango Pickle': ['Raw mango, mustard oil, salt, fennel, fenugreek, nigella, red chilli, turmeric', '12 months'],
  'Lemon Pickle': ['Lemons, sugar, salt, red chilli, cumin, carom seeds', '12 months'],
  'Garam Masala': ['Coriander, cumin, black pepper, cinnamon, cloves, cardamom, bay leaf, nutmeg', '9 months'],
  'Mixed Vegetable Pickle': ['Carrot, cauliflower, green chilli, mustard oil, salt, mustard seeds, turmeric', '6 months'],
  'Organic Brown Rice': ['Organic unpolished brown rice', '9 months'],
  'Cold-pressed Mustard Oil': ['Cold-pressed (kachi ghani) mustard oil', '9 months'],
  'Organic Moong Dal': ['Organic split green gram', '9 months'],
  'A2 Cow Ghee': ['Clarified butter from the curd of A2 cow milk', '9 months'],
  'Organic Wheat Atta': ['Organic whole wheat, stone-ground', '3 months'],
  'Ragi Flour': ['Finger millet (ragi)', '3 months'],
  'Moringa Leaf Powder': ['Shade-dried moringa leaves', '12 months'],
  'Chia and Flax Seed Mix': ['Roasted flax seeds, chia seeds', '6 months'],
  'Kashmiri Red Chilli Powder': ['Kashmiri red chillies', '12 months'],
  'Coriander Powder': ['Coriander seeds', '9 months'],
  'Black Pepper Whole': ['Whole black pepper', '18 months'],
  'Green Cardamom': ['Green cardamom pods', '12 months'],
  'Panch Phoron': ['Fenugreek, nigella, cumin, black mustard and fennel seeds', '12 months'],
  'Hing Powder': ['Asafoetida, wheat flour, gum arabic', '12 months'],
  'Hot Red Chilli Sauce': ['Fresh red chillies, vinegar, garlic, salt, sugar', '9 months'],
  'Crispy Chilli Oil': ['Groundnut oil, chilli flakes, fried garlic, fried onion, sesame, salt', '6 months'],
  'Spicy Banana Chips': ['Raw banana, coconut oil, salt, red chilli', '3 months'],
  'Jaggery Peanut Chikki': ['Peanuts, jaggery, ghee', '3 months'],
  'Desi Ghee Thekua': ['Whole wheat flour, jaggery, desi ghee, fennel, cardamom, coconut', '45 days'],
  'Coconut Ghee Thekua': ['Whole wheat flour, jaggery, grated coconut, desi ghee, fennel', '45 days'],
  'Salted Nimki': ['Refined wheat flour, carom seeds (ajwain), nigella, salt, groundnut oil', '2 months'],
  'Khaja Layered Sweet': ['Refined wheat flour, desi ghee, sugar, cardamom', '30 days'],
  'Sesame Tilkut': ['White sesame seeds, jaggery', '2 months'],
  'Makhana Roasted Peri Peri': ['Fox nuts (makhana), rice bran oil, peri peri seasoning (chilli, garlic, salt, oregano)', '6 months'],
  'Litti Chokha Ready Mix': ['Roasted gram flour (sattu), carom seeds, nigella, dried garlic, dry mango, salt, spices', '6 months'],
  'Kaju Katli and Laddoo Box': ['Cashews, sugar, gram flour, desi ghee, milk solids, cardamom, edible silver leaf', '15 days'],
  'Masala Chai Blend': ['Assam CTC tea, dried ginger, green cardamom, black pepper, cinnamon', '12 months'],
  'Filter Coffee Powder': ['Coffee (80%), chicory (20%)', '9 months'],
  'Tulsi Ginger Tea': ['Holy basil (tulsi) leaves, dried ginger', '12 months'],
  'Kadha Immunity Mix': ['Tulsi, dried ginger, black pepper, cinnamon, cloves, liquorice', '12 months'],
  'Darjeeling Leaf Tea': ['First-flush Darjeeling black tea leaves', '18 months'],
  'Assam CTC Tea': ['Assam CTC black tea', '18 months'],
  'Kashmiri Kahwa': ['Green tea, saffron, green cardamom, cinnamon, almond flakes', '12 months'],
  'Coorg Coffee Beans': ['Medium-roast arabica coffee beans', '6 months'],
  'Lemongrass Herbal Tea': ['Lemongrass, dried ginger, mint', '12 months'],
  'Christmas Plum Cake': ['Wheat flour, butter, brown sugar, rum-soaked raisins, dates, cashews, walnuts, spices (eggless)', '30 days'],
  'Christmas Gingerbread Cookies': ['Wheat flour, jaggery, butter, ginger, cinnamon, cloves, icing sugar (eggless)', '2 months'],
  'Christmas Hot Chocolate Mix': ['Cocoa powder, sugar, milk powder, cinnamon, nutmeg', '9 months'],
  'Festive Sweets Hamper': ['Thekua, khaja and tilkut (see each pack); in a reusable cane basket', '30 days'],
  'Ashwagandha Powder': ['Ashwagandha root', '18 months'],
  'Triphala Churna': ['Amla, haritaki and bibhitaki fruit', '18 months'],
};

// Things for the skin, hair or home: their ingredients (no FSSAI line, no veg mark).
const NOT_FOOD_INGREDIENTS = {
  'Neem and Tulsi Soap': 'Coconut oil, olive oil, castor oil, neem leaf, tulsi, lye (saponified)',
  'Rose and Sandalwood Soap': 'Coconut oil, olive oil, shea butter, rose petals, sandalwood oil, lye (saponified)',
  'Orange and Clove Soap Gift Box': 'Coconut oil, olive oil, shea butter, orange peel, clove oil, lye (saponified)',
  'Bhringraj Hair Oil': 'Coconut oil, bhringraj, amla, curry leaves, fenugreek',
  'Haldi Chandan Ubtan': 'Gram flour, turmeric, sandalwood powder, rose petal powder',
  'Rose Attar Roll-on': 'Rose petals distilled into sandalwood oil',
  'Beeswax Lip Balm': 'Beeswax, shea butter, coconut oil, vitamin E',
  'Aloe Vera Gel': 'Aloe vera leaf gel, xanthan gum, a mild preservative',
  'Baby Massage Oil': 'Cold-pressed sesame oil, sweet almond oil',
  'Pain Relief Herbal Oil': 'Mustard oil, camphor, carom seeds (ajwain), garlic',
  'Neem Pet Shampoo': 'Soapnut extract, neem oil, aloe vera, coconut-based cleanser',
  'Soapnut Dish Wash Liquid': 'Soapnut (reetha) extract, lemon peel, salt',
  'Cow Dung Dhoop Cones': 'Dried cow dung, camphor, guggal, cow ghee, herbs',
};

// Materials, matched against the name (the first rule that fits wins).
const MATERIALS = [
  [/chooda/i, 'Velvet-wrapped metal bangles with stone work'],
  [/kundan/i, 'Kundan stones on a gold-tone brass base'],
  [/oxidised/i, 'Oxidised brass (silver tone) with small ghungroos'],
  [/rakhi/i, 'Silk thread, beads and small mirrors'],
  [/karwa chauth/i, 'Steel thali decorated with lace, beads and paint'],
  [/crochet/i, 'Cotton yarn, crocheted by hand'],
  [/candle/i, 'Soy wax in a clay cup, cotton wick'],
  [/madhubani.*(card|postcard|bookmark|painting)|handmade paper|paper cards/i, 'Handmade cotton rag paper, natural colours'],
  [/madhubani.*clutch/i, 'Silk, painted by hand'],
  [/madhubani|wooden|lattu|pallanguzhi|plant stand|spoons/i, 'Mango wood, painted by hand with non-toxic colours'],
  [/snakes and ladders/i, 'Cotton cloth painted by hand, wooden counters'],
  [/brass-finish/i, 'Terracotta with a brass-coloured finish'],
  [/clay|terracotta|kulhad|handi|tawa|diya|kalash|masala dabba|dhoop stick/i, 'Terracotta (natural clay), fired in a kiln'],
  [/saree|dupatta/i, 'Mulmul cotton, hand-block printed with natural dyes'],
  [/block-printed|bagru|coin pouches|pencil pouch|apron|nappies/i, 'Cotton, hand-block printed'],
  [/notebook|diary/i, 'Kraft card cover, plain paper pages'],
  [/khadi/i, 'Hand-spun khadi cotton'],
  [/jute/i, 'Jute with cotton handles'],
  [/muslin/i, 'Cotton muslin'],
  [/woollen/i, 'Wool'],
  [/coir|coconut fibre/i, 'Coconut coir'],
  [/loofah/i, 'Dried loofah gourd'],
  [/microfibre/i, 'Microfibre (polyester and nylon)'],
  [/garden tool/i, 'Carbon steel with sheesham wood handles'],
  [/laptop sleeve/i, 'Hand-block printed cotton with foam padding'],
  [/.*/, 'Hand-woven cotton'],
];

// How to look after it, by material.
function careFor(material, name) {
  if (/terracotta|clay/i.test(material)) {
    return /pot|handi|tawa|dahi|cooking/i.test(name)
      ? 'Soak in water for 2 hours before first use. Heat slowly on a low flame. Wash with warm water and a coir brush, no soap.'
      : 'Wipe with a soft dry cloth. Unglazed clay: keep away from soap and the dishwasher.';
  }
  if (/crochet/i.test(material)) return 'Hand wash cold with a mild soap and dry flat in shade.';
  if (/wood|paper|silk|cloth painted/i.test(material)) return 'Wipe with a dry cloth. Keep away from water and strong sun.';
  if (/bangles|kundan|brass|thread|thali/i.test(material)) return 'Keep away from water and perfume. Store in its box.';
  if (/wax/i.test(material)) return 'Burn for 2 to 3 hours at a time. Never leave a lit candle alone.';
  if (/coir|loofah/i.test(material)) return 'Rinse and dry in the air after use. Replace every 2 to 3 months.';
  if (/steel/i.test(material)) return 'Wipe clean and dry after use.';
  return 'Hand wash cold, separately for the first wash. Dry in shade.';
}

// Roughly how much it weighs (for the courier and the customer).
const WEIGHTS = [
  [/saree/i, 'About 450 g'], [/chooda set/i, 'About 600 g'], [/chooda/i, 'About 400 g'], [/thali/i, 'About 700 g'],
  [/cooking pot|handi set|tawa|plant stand/i, 'About 2.5 kg'], [/water bottle|dahi handi|masala dabba|kulhad|cooking handi/i, 'About 1.2 kg'],
  [/lamp|lantern|wall plate|wind chime|planter|herb pots|bird feeder|kalash|ganesha|tealight/i, 'About 800 g'],
  [/shawl|blanket|bath towel|bed cover|kurta|night suit|shirt/i, 'About 400 g'],
  [/earring|jhumka|stud|tikka|pendant|keychain|rakhi|bookmark|postcard|cards/i, 'About 50 g'],
  [/garden tool|pallanguzhi|snakes and ladders|tray|organiser/i, 'About 900 g'],
];

// What comes in the parcel, from the size label: "Set of 4" -> "4 pieces"; otherwise one of it.
function inTheBox(name, size) {
  const count = /(?:set|pack|box) of (\d+)/i.exec(size || '');
  return count ? `${count[1]} pieces` : `1 x ${name}`;
}

// A made-up but well-formed 14-digit licence number for a shop (the same shop always gets the same one).
function sampleFssaiNumber(shopName) {
  let total = 0;
  for (const char of shopName) total = (total * 31 + char.charCodeAt(0)) % 100000000;
  return '1002' + String(total).padStart(8, '0') + '00';
}

// The details of one sample product: { label: value }. product: { name, size_label, shop_name, city, category_name }.
function sampleDetails(product) {
  const { name, size_label: size, shop_name: shop, city, category_name: category } = product;
  const madeIn = city ? `${city}, India` : 'India';
  if (FOOD[name]) {
    const [ingredients, shelfLife] = FOOD[name];
    return {
      Ingredients: ingredients,
      'Net quantity': size || '1 pack',
      'Shelf life': `${shelfLife} from packing`,
      Storage: /ghee|honey|oil/i.test(name) ? 'Keep closed in a cool, dry place. Use a dry spoon.' : 'Keep in a cool, dry place away from sunlight. Close well after opening.',
      Diet: 'Vegetarian',
      'FSSAI licence': `${sampleFssaiNumber(shop)} (sample)`,
      'Made in': madeIn,
    };
  }
  if (category === 'Plants and garden' && /plant|seeds|vermicompost/i.test(name) && !/stand/i.test(name)) return plantDetails(name, size, madeIn);
  if (NOT_FOOD_INGREDIENTS[name]) {
    return { Ingredients: NOT_FOOD_INGREDIENTS[name], 'Net quantity': size || '1 piece', 'Shelf life': '18 months from making',
      'How to use': /soap|ubtan|shampoo/i.test(name) ? 'For outside use only. Test on a small patch of skin first.' : 'For outside use only.', 'Made in': madeIn };
  }
  const material = MATERIALS.find(([rule]) => rule.test(name))[1];
  const weight = (WEIGHTS.find(([rule]) => rule.test(name)) || [null, 'About 250 g'])[1];
  return { Material: material, Size: size || 'One size', Weight: weight, Care: careFor(material, name), 'In the box': inTheBox(name, size), 'Made in': madeIn };
}

// Plants, seeds and compost: what it is, the pot, light and water.
function plantDetails(name, size, madeIn) {
  if (/seeds/i.test(name)) return { 'In the box': '10 seed packets: tomato, chilli, spinach, coriander, okra, brinjal, radish, fenugreek, beans, marigold', 'Best sown': 'June to February', Light: 'At least 4 hours of sun', 'Made in': madeIn };
  if (/vermicompost/i.test(name)) return { Material: 'Earthworm compost from cow dung and garden waste', 'Net quantity': size, 'How to use': 'Mix one handful into each pot every month', 'Made in': madeIn };
  return { Plant: name.replace(/ in .*$/i, ''), Pot: size, Light: /tulsi/i.test(name) ? 'Bright sun, 4 hours or more' : 'Bright indirect light; copes with low light', Water: 'When the top 2 cm of soil is dry', 'In the box': '1 plant in its pot, with care notes', 'Made in': madeIn };
}

module.exports = { sampleDetails, sampleFssaiNumber };
