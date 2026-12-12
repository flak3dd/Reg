const form = document.getElementById('login-form');
const errorEl = document.getElementById('error');
const passwordInput = document.getElementById('password');

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errorEl.classList.remove('visible');

  const password = passwordInput.value;
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const data = await res.json();
    if (data.success) {
      window.location.href = '/';
    } else {
      errorEl.textContent = data.error || 'Invalid password';
      errorEl.classList.add('visible');
      passwordInput.value = '';
      passwordInput.focus();
    }
  } catch {
    errorEl.textContent = 'Network error. Please try again.';
    errorEl.classList.add('visible');
  }
});
