// scripts/build-static.js - Netlify's build step (netlify.toml runs it): copies every NON-page file the app serves
// (scripts, styles, the season files, the kit, React and the font) into netlify/dist, at the exact address the app
// serves it from. Netlify's CDN then answers those files itself, fast, without starting the function.
// Pages (.html) are never copied: the server writes their title, description and season look, so they always go
// through the function. The seller and admin folders are never copied either: those addresses stay behind their login.
// Only Node's own modules are used (the build installs no dev packages). It never deletes anything: it only adds and
// overwrites files in netlify/dist (Netlify builds from a fresh copy every time).
// Try it on a laptop: node scripts/build-static.js
const fs = require('fs');
const path = require('path');
const { KIT_FILES, FONT_FOLDER, FONT_ADDRESS } = require('../static-files');

const PROJECT = path.join(__dirname, '..');
const PUBLIC = path.join(PROJECT, 'public');
const OUT = path.join(PROJECT, 'netlify', 'dist');
const STAFF_FOLDERS = ['admin', 'seller']; // behind a login: only the function may answer them
const COPY_TYPES = /\.(js|css|json|svg|png|jpe?g|webp|gif|ico|woff2?|txt|mp4)$/i;

// How long browsers may keep each kind of file. Scripts and styles have no version in their names, so a browser keeps
// them only 1 minute and then asks again (a quick "not changed" from the CDN); a deploy shows within a minute.
// React, the kit and the font change only with a new package version: kept 7 and 30 days, like on the laptop.
function cacheRuleFor(address) {
  if (address.startsWith('/vendor/') || address.startsWith('/kit/')) return 'public, max-age=604800';
  if (address.startsWith('/fonts/')) return 'public, max-age=2592000';
  return 'public, max-age=60, must-revalidate';
}

// Copies one file to its address in the output folder. Returns the address.
function copyTo(address, source) {
  const target = path.join(OUT, ...address.split('/').filter(Boolean));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
  return address;
}

// Every file in a folder and its subfolders, as paths relative to that folder (with / between parts).
function filesIn(folder, prefix = '') {
  const found = [];
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue; // no hidden files
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...filesIn(path.join(folder, entry.name), relative));
    else if (entry.isFile()) found.push(relative);
  }
  return found;
}

// The public folder: everything except pages and the staff folders, at /<its path>.
function copyPublicFiles() {
  const copied = [];
  for (const relative of filesIn(PUBLIC)) {
    if (STAFF_FOLDERS.includes(relative.split('/')[0]) || !COPY_TYPES.test(relative)) continue;
    copied.push(copyTo('/' + relative, path.join(PUBLIC, relative)));
  }
  return copied;
}

// The kit and React, at the addresses in static-files.js.
function copyKitFiles() {
  return Object.entries(KIT_FILES).map(([address, file]) => copyTo(address, path.join(PROJECT, file)));
}

// The font files the app serves (the same rule as app.js).
function copyFontFiles() {
  const copied = [];
  for (const relative of filesIn(path.join(PROJECT, FONT_FOLDER))) {
    const address = '/fonts/instrument-sans/' + relative;
    if (FONT_ADDRESS.test(address)) copied.push(copyTo(address, path.join(PROJECT, FONT_FOLDER, relative)));
  }
  return copied;
}

// Netlify's _headers file: for each copied file, how long it may be kept, plus the same safety headers as the app.
function writeHeadersFile(addresses) {
  const blocks = addresses.sort().map((address) => [
    address,
    `  Cache-Control: ${cacheRuleFor(address)}`,
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: no-referrer',
  ].join('\n'));
  fs.writeFileSync(path.join(OUT, '_headers'), blocks.join('\n') + '\n');
}

// Copies everything and says how much.
function build() {
  fs.mkdirSync(OUT, { recursive: true });
  const addresses = [...copyPublicFiles(), ...copyKitFiles(), ...copyFontFiles()];
  writeHeadersFile(addresses);
  console.log(`Copied ${addresses.length} files for the CDN into netlify/dist (pages still go through the function).`);
}

build();
