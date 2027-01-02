// The front door. Until someone signs in — or chooses to walk alone — the
// county is not generated at all: the title of the main menu is the prompt.
import { login, logout, me, register } from '../net/api.js';

// The last name is remembered so switching accounts is one edit away. It is a
// name, not a secret: nothing else about the account is kept in the browser.
const LAST_NAME_KEY = 'wheatfield.lastName';

function readLastName() {
  try {
    return localStorage.getItem(LAST_NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeLastName(name) {
  try {
    localStorage.setItem(LAST_NAME_KEY, name);
  } catch {
    // Private browsing: the form simply opens empty next time.
  }
}

export class AuthScreen {
  constructor({ onEnter, onOffline, seed = null }) {
    this.onEnter = onEnter;
    this.onOffline = onOffline;
    // Sent with every credential call so the server can hand back the position
    // this account last left this county at.
    this.seed = seed === null ? null : String(seed);
    this.screen = document.getElementById('authScreen');
    this.title = document.getElementById('authTitle');
    this.subtitle = document.getElementById('authSubtitle');
    this.form = document.getElementById('authForm');
    this.nameInput = document.getElementById('authName');
    this.passwordInput = document.getElementById('authPassword');
    this.error = document.getElementById('authError');
    this.submit = document.getElementById('authSubmit');
    this.tabs = [...document.querySelectorAll('[data-auth-mode]')];
    this.mode = 'login';
    this.busy = false;
    this.user = null;
    this.bind();
  }

  bind() {
    for (const tab of this.tabs) {
      tab.addEventListener('click', () => this.setMode(tab.dataset.authMode));
    }
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.submitForm();
    });
    document.getElementById('authOffline').addEventListener('click', () => {
      this.hide();
      this.onOffline?.();
    });
    const lastName = readLastName();
    if (lastName) {
      this.nameInput.value = lastName;
      const hint = document.getElementById('authLast');
      if (hint) {
        hint.textContent = `上次登录：${lastName}`;
        hint.classList.add('is-visible');
      }
    }
    // A session cookie from an earlier visit skips the form entirely.
    me(this.seed).then((user) => {
      if (!user) return;
      this.user = user;
      this.enter(user);
    });
  }

  setMode(mode) {
    this.mode = mode;
    const registering = mode === 'register';
    // The menu's title is the state of the door: "login_" while signing in,
    // "register_" while the county is being claimed.
    this.title.textContent = registering ? 'register_' : 'login_';
    this.subtitle.textContent = registering ? 'C L A I M  A  N A M E' : 'W H E A T F I E L D';
    this.submit.textContent = registering ? '注册并进入' : '登录';
    for (const tab of this.tabs) {
      const active = tab.dataset.authMode === mode;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    this.passwordInput.autocomplete = registering ? 'new-password' : 'current-password';
    this.setError('');
    this.nameInput.focus({ preventScroll: true });
  }

  setError(text) {
    this.error.textContent = text;
    this.error.classList.toggle('is-visible', Boolean(text));
  }

  async submitForm() {
    if (this.busy) return;
    const username = this.nameInput.value.trim();
    const password = this.passwordInput.value;
    if (!username || !password) {
      this.setError('名字和密码都要填');
      return;
    }
    this.busy = true;
    this.submit.disabled = true;
    this.submit.classList.add('is-busy');
    this.setError('');
    const result = this.mode === 'register'
      ? await register(username, password, this.seed)
      : await login(username, password, this.seed);
    this.busy = false;
    this.submit.disabled = false;
    this.submit.classList.remove('is-busy');
    if (!result.ok) {
      this.setError(result.offline ? '连接不到服务器 · 可以选择离线漫游' : result.error);
      if (result.offline) document.getElementById('authOffline').classList.add('is-urgent');
      return;
    }
    this.user = result.user;
    this.passwordInput.value = '';
    writeLastName(result.user.name);
    this.enter(result.user);
  }

  enter(user) {
    this.hide();
    this.onEnter?.(user);
  }

  hide() {
    this.screen.classList.add('is-hidden');
    document.getElementById('authOffline')?.classList.remove('is-urgent');
  }

  /**
   * Leaving for the door. `switching` keeps the name in the form so the next
   * person only has to type a password; a plain sign-out clears it too.
   */
  async signOut({ switching = false } = {}) {
    await logout();
    this.user = null;
    if (!switching) {
      this.nameInput.value = '';
      writeLastName('');
    }
    this.passwordInput.value = '';
    this.onShow?.();
    this.screen.classList.remove('is-hidden');
    this.setMode('login');
    // The hint has to be refreshed here: bind() only fills it on page load.
    const hint = document.getElementById('authLast');
    if (hint) {
      const kept = this.nameInput.value.trim();
      hint.textContent = switching && kept ? `上次登录：${kept}` : '';
      hint.classList.toggle('is-visible', switching && Boolean(kept));
    }
    this.passwordInput.focus({ preventScroll: true });
  }
}
