import { el, createDisposer } from '../util.js';
import { api } from '../api.js';

/**
 * The sign-in screen, shown only when the server reports `authRequired`.
 *
 * It is rendered outside the router: an unauthenticated shell has nothing to
 * route to, and letting the app mount first would fire a dozen API calls that
 * all 401 before the user has a chance to type anything.
 */
export function loginScreen({ onSignedIn }) {
  const disposer = createDisposer();

  const username = el('input', {
    class: 'input', id: 'login-username', name: 'username',
    autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: true,
  });
  const password = el('input', {
    class: 'input', id: 'login-password', name: 'password',
    type: 'password', autocomplete: 'current-password', required: true,
  });
  const error = el('p', { class: 'login-error', role: 'alert', hidden: true });
  const submit = el('button', { class: 'btn btn--primary', type: 'submit' }, ['Sign in']);

  async function signIn(event) {
    event.preventDefault();
    error.hidden = true;
    submit.disabled = true;
    submit.textContent = 'Signing in…';

    try {
      const result = await api.login(username.value.trim(), password.value);
      // Clear it from the DOM as soon as it is no longer needed.
      password.value = '';
      onSignedIn(result.user);
    } catch (err) {
      error.textContent = err.code === 'LOCKED_OUT'
        ? err.message
        : 'Incorrect username or password.';
      error.hidden = false;
      password.value = '';
      password.focus();
    } finally {
      submit.disabled = false;
      submit.textContent = 'Sign in';
    }
  }

  const form = el('form', { class: 'login-card' }, [
    el('h1', { class: 'login-title', text: 'Rillex Bot Vision' }),
    el('p', { class: 'dim micro', text: 'Sign in to run and read audits.' }),

    el('label', { class: 'login-field' }, [
      el('span', { class: 'setting-label', text: 'Username' }),
      username,
    ]),
    el('label', { class: 'login-field' }, [
      el('span', { class: 'setting-label', text: 'Password' }),
      password,
    ]),

    error,
    submit,
  ]);
  disposer.listen(form, 'submit', signIn);

  const root = el('div', { class: 'login-screen' }, [form]);
  return {
    el: root,
    focus: () => username.focus(),
    destroy: () => disposer.dispose(),
  };
}
