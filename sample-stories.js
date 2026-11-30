// sample-stories.js - the sample shops' state (worked out from their city), a short "Meet the maker" story and how
// their things are made (discovery team, 2026-11-30). These are SAMPLE shops: the words are plain and modest on
// purpose (no invented years, awards or numbers). A seller's own words always win: a field is only filled while empty.
// db.js calls fillSampleStories() and markSampleHandmade() during the set-up.

// shop name -> { state, story, how_made }
const SAMPLE_MAKER_STORIES = {
  'Chilli Lane Pantry': {
    state: 'Rajasthan',
    story: 'A small family kitchen in Jaipur that started by making pickles for friends and neighbours, and now packs them for customers too.',
    how_made: 'Chillies, lemons and spices are cut, sun-dried and mixed by hand in small batches, then filled into jars in the same kitchen.',
  },
  'Terracotta Corner': {
    state: 'Uttar Pradesh',
    story: 'A family pottery in Khurja, a town known for its clay work. The family shapes, fires and finishes every piece themselves.',
    how_made: 'Local clay is shaped on a wheel or by hand, dried in the shade, fired in a kiln and painted or polished by hand.',
  },
  'Handloom Nook': {
    state: 'Kerala',
    story: 'A small group of weavers in Kannur who make soft cotton for every day: stoles, towels, shirts and bags.',
    how_made: 'Cotton yarn is woven on hand looms, then washed, cut and stitched by hand. Small differences in the weave are part of hand work.',
  },
  'Brass Bell Crafts': {
    state: 'Uttar Pradesh',
    story: 'A brass workshop in Moradabad, a city known for metal craft, making bells, lamps and small gifts.',
    how_made: 'Brass pieces are cast, filed and polished by hand.',
  },
  'Thekua Ghar': {
    state: 'Bihar',
    story: 'A home kitchen in Aurangabad, Bihar, making the sweets and snacks the family has always made for festivals like Chhath.',
    how_made: 'Dough is kneaded and shaped by hand, pressed in wooden moulds and fried in desi ghee in small batches.',
  },
  'Mithila Rang': {
    state: 'Bihar',
    story: 'Women artists from the Mithila region who paint the Madhubani way on wood, paper and cloth.',
    how_made: 'Every design is drawn and painted by hand with fine brushes and nibs. No two pieces are exactly the same.',
  },
  'Woolly Hook Studio': {
    state: 'Gujarat',
    story: 'A small crochet studio in Veraval making flowers, bags and baby wear.',
    how_made: 'Each piece is hooked by hand, one stitch at a time, from cotton or acrylic yarn.',
  },
  'Chooda Lane': {
    state: 'Bihar',
    story: 'A small workshop in Aurangabad, Bihar, finishing bridal chooda, festive jewellery and puja thalis.',
    how_made: 'Bangles and sets are decorated, painted and finished by hand.',
  },
  'Bagru Block Prints': {
    state: 'Rajasthan',
    story: 'Printers from Bagru, near Jaipur, a village known for block printing.',
    how_made: 'Cotton is printed by hand with carved wooden blocks and natural dyes, then washed and dried in the sun.',
  },
  'Neem Leaf Naturals': {
    state: 'Uttar Pradesh',
    story: 'A small maker of soaps, hair oils and attars in Kannauj, a town known for its perfumes.',
    how_made: 'Soaps are made by the cold process and cured for weeks; oils and attars are mixed and bottled in small batches.',
  },
  'Green Thumb Nursery': {
    state: 'Maharashtra',
    story: 'A plant nursery in Pune that grows indoor plants and packs them with care.',
    how_made: 'Plants are grown in the nursery; seeds and garden tools are bought in and packed here.',
  },
};

// Shops whose sample products are made by hand (as the shop states). Green Thumb Nursery grows plants and sells
// tools, so its products are not marked.
const HANDMADE_SAMPLE_SHOPS = Object.keys(SAMPLE_MAKER_STORIES).filter((name) => name !== 'Green Thumb Nursery');

// Fills each sample shop's state, story and how_made, but only the fields that are still empty.
async function fillSampleStories(db) {
  for (const [shopName, words] of Object.entries(SAMPLE_MAKER_STORIES)) {
    for (const field of ['state', 'story', 'how_made']) {
      await db.run(`UPDATE sellers SET ${field} = ? WHERE shop_name = ? AND ${field} = ''`, words[field], shopName);
    }
  }
}

// Marks the sample shops' products as handmade ONCE (a settings mark), so a seller who later unticks it is never
// overruled.
async function markSampleHandmade(db) {
  const done = await db.get("SELECT 1 FROM settings WHERE key = 'sample_handmade_v1'");
  if (done) return;
  for (const shopName of HANDMADE_SAMPLE_SHOPS) {
    await db.run('UPDATE products SET handmade = 1 WHERE seller_id IN (SELECT id FROM sellers WHERE shop_name = ?)', shopName);
  }
  await db.run("INSERT INTO settings (key, value) VALUES ('sample_handmade_v1', '1') ON CONFLICT (key) DO NOTHING");
}

module.exports = { SAMPLE_MAKER_STORIES, fillSampleStories, markSampleHandmade };
