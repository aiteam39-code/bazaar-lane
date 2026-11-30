// admin/audit.js - the Audit log page: every admin action, newest first, with filters (action, who, words, dates).
// The filters stay in the address, so a filtered view can be shared with another admin. Refreshes every 5 seconds.

const auditMessage = document.getElementById('message');
const auditForm = document.getElementById('audit-filters');
const AUDIT_FIELDS = { action: 'audit-action', who: 'audit-who', search: 'audit-search', from: 'audit-from', to: 'audit-to' };

// The filters from the address, put into the form (when the page opens).
function fillAuditFormFromAddress() {
  const params = new URLSearchParams(location.search);
  for (const [key, id] of Object.entries(AUDIT_FIELDS)) {
    const box = document.getElementById(id);
    box.value = params.get(key) || '';
    if (box.tagName === 'SELECT') box.dataset.wanted = params.get(key) || ''; // its choices arrive with the first load
  }
}

// The filters in the form, as address text like "action=shop.approve&from=2026-11-01".
function auditQuery() {
  const params = new URLSearchParams();
  for (const [key, id] of Object.entries(AUDIT_FIELDS)) {
    const box = document.getElementById(id);
    const value = (box.value || box.dataset.wanted || '').trim();
    if (value) params.set(key, value);
  }
  return params.toString();
}

// Keeps a select's choices up to date without losing what is chosen.
function fillSelect(select, firstWords, choices) {
  const chosen = select.value || select.dataset.wanted || '';
  delete select.dataset.wanted;
  const options = [new Option(firstWords, '')];
  for (const [value, words] of choices) options.push(new Option(words, value));
  select.replaceChildren(...options);
  select.value = choices.some(([value]) => value === chosen) ? chosen : '';
}

// Loads the log for the current filters and draws it.
async function loadAudit() {
  const query = auditQuery();
  try {
    const data = await api('GET', '/api/admin/audit?' + query);
    clearLoadProblem(auditMessage);
    if (!dataChanged('audit', data)) return;
    fillSelect(document.getElementById('audit-action'), 'All actions', Object.entries(data.actions).sort((a, b) => a[1].localeCompare(b[1])));
    fillSelect(document.getElementById('audit-who'), 'Everyone', data.people.map((email) => [email, email]));
    document.getElementById('audit-rows').replaceChildren(...data.entries.map(auditRow));
    document.getElementById('audit-empty').classList.toggle('hidden', data.entries.length > 0);
    const n = data.entries.length;
    document.getElementById('audit-count').textContent = data.more ? `Showing the newest ${n} lines.` : `${n} line${n === 1 ? '' : 's'}.`;
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    forgetDrawnData('audit');
    showLoadProblem(auditMessage, error);
  }
}

// One line of the log.
function auditRow(entry) {
  const row = make('tr');
  row.append(
    make('td', '', formatDateTime(entry.at)),
    make('td', '', entry.user_email || 'unknown'),
    make('td', '', entry.action_words),
    make('td', '', entry.target),
    make('td', 'audit-details', detailsWords(entry.details)),
  );
  return row;
}

// The details saved as JSON, as plain "key: value" words.
function detailsWords(text) {
  if (!text) return '';
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object') return Object.entries(value).map(([key, item]) => `${key.replace(/_/g, ' ')}: ${item}`).join(' · ');
  } catch (e) { /* plain text */ }
  return text;
}

// Show: keeps the filters in the address and loads again.
auditForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const query = auditQuery();
  history.replaceState(null, '', location.pathname + (query ? '?' + query : ''));
  forgetDrawnData('audit');
  loadAudit();
});

// Clear filters: everything back to all lines.
document.getElementById('audit-clear').addEventListener('click', () => {
  for (const id of Object.values(AUDIT_FIELDS)) document.getElementById(id).value = '';
  history.replaceState(null, '', location.pathname);
  forgetDrawnData('audit');
  loadAudit();
});

fillAuditFormFromAddress();
refreshEvery5Seconds(loadAudit);
