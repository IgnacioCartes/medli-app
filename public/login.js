const form = document.getElementById('login-form');
const button = document.getElementById('login-button');
const errorMessage = document.getElementById('login-error');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  errorMessage.textContent = '';
  button.disabled = true;
  button.textContent = 'Signing in…';

  const data = new FormData(form);
  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: data.get('username'),
        password: data.get('password'),
      }),
    });

    if (!response.ok) {
      errorMessage.textContent =
        response.status === 401
          ? 'The username or password is incorrect.'
          : 'Unable to sign in. Please try again.';
      return;
    }

    window.location.replace('/');
  } catch {
    errorMessage.textContent = 'Cannot reach the server. Please try again.';
  } finally {
    button.disabled = false;
    button.textContent = 'Sign in';
  }
});
