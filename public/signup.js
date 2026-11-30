// signup.js - creates a customer account. Every problem shows under its own box at once; then the account page opens.

const signupForm = document.getElementById('signup-form');
const signupMessage = document.getElementById('message');
const SIGNUP_BOXES = ['name', 'email', 'password'];

signupForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearMessage(signupMessage);
  showBoxProblems({});
  const button = signupForm.querySelector('button[type=submit]');
  button.disabled = true;
  try {
    const result = await api('POST', '/api/customers/signup', {
      name: document.getElementById('name').value,
      email: document.getElementById('email').value,
      password: document.getElementById('password').value,
    });
    try { sessionStorage.removeItem('bazaarWishlistSynced'); } catch (e) { /* ignored */ } // merge this browser's saved products next
    location.href = result.redirect;
  } catch (error) {
    showMessage(signupMessage, error.message, 'error');
    if (error.fields) showBoxProblems(error.fields);
    button.disabled = false;
  }
});

// Writes each box's problem under it (or clears it), marks the box, and moves the focus to the first problem.
function showBoxProblems(fields) {
  let first = null;
  for (const box of SIGNUP_BOXES) {
    const input = document.getElementById(box);
    const problem = fields[box] || '';
    document.getElementById(box + '-error').textContent = problem;
    if (problem) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    if (problem && !first) first = input;
  }
  if (first) first.focus();
}
