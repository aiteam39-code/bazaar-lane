// static-files.js - the files from outside the public folder that the app serves, and at which address. app.js serves
// them; scripts/build-static.js copies the same files for Netlify's CDN, so both always agree.

// The Interaction Kit's look (kit/), and React 18 from node_modules: address -> file (from the project folder).
const KIT_FILES = {
  '/kit/tokens.css': 'kit/tokens.css',
  '/kit/components/bundle.css': 'kit/components/bundle.css',
  '/kit/components/bundle.js': 'kit/components/bundle.js',
  '/vendor/react.js': 'node_modules/react/umd/react.production.min.js',
  '/vendor/react-dom.js': 'node_modules/react-dom/umd/react-dom.production.min.js',
};

// The Instrument Sans font: its four weights (400, 500, 600, 700) and their font files. The address is
// /fonts/instrument-sans/<name>, the file node_modules/@fontsource/instrument-sans/<name>.
const FONT_FOLDER = 'node_modules/@fontsource/instrument-sans';
const FONT_ADDRESS = /^\/fonts\/instrument-sans\/([4-7]00\.css|files\/instrument-sans-[a-z-]+-[4-7]00-normal\.woff2?)$/;

module.exports = { KIT_FILES, FONT_FOLDER, FONT_ADDRESS };
