// Account calls. The session lives in an HttpOnly cookie set by the server, so
// nothing here ever touches a token: the browser attaches it to same-origin
// requests and scripts cannot read it back.
const HEADERS = { 'content-type': 'application/json' };

async function call(path, body) {
  let response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: HEADERS,
      credentials: 'same-origin',
      body: JSON.stringify(body ?? {}),
    });
  } catch {
    return { ok: false, offline: true, error: '连接不到服务器' };
  }
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (!response.ok) {
    return { ok: false, error: payload.error ?? `服务器返回 ${response.status}` };
  }
  return { ok: true, user: payload };
}

// The seed travels with the credentials so the server can answer with the spot
// this account left *this* county at. It is not a secret and not a credential:
// it is the name of the world, and the position is only meaningful inside it.
export const register = (username, password, seed) =>
  call('/api/register', { username, password, seed });
export const login = (username, password, seed) =>
  call('/api/login', { username, password, seed });

export async function logout() {
  try {
    await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
  } catch {
    // Logging out is best effort: the local state is dropped either way.
  }
}

export async function me(seed) {
  try {
    const query = seed ? `?seed=${encodeURIComponent(seed)}` : '';
    const response = await fetch(`/api/me${query}`, { credentials: 'same-origin' });
    if (!response.ok) return null;
    const payload = await response.json();
    return payload?.signedIn && payload.name ? payload : null;
  } catch {
    return null;
  }
}

/**
 * Uploads this walker's skin: a 64x64 PNG as a data URL. The server checks the
 * bytes, stores them against the account and tells everyone in the county.
 */
export async function uploadSkin(skin) {
  try {
    const response = await fetch('/api/skin', {
      method: 'POST',
      headers: HEADERS,
      credentials: 'same-origin',
      body: JSON.stringify({ skin }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: payload.error ?? `服务器返回 ${response.status}` };
    return { ok: true, skin: payload.skin ?? null };
  } catch {
    return { ok: false, offline: true, error: '连接不到服务器' };
  }
}

/** Drops the uploaded skin, back to the generated default. */
export async function clearSkin() {
  try {
    const response = await fetch('/api/skin', { method: 'DELETE', credentials: 'same-origin' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: payload.error ?? `服务器返回 ${response.status}` };
    return { ok: true };
  } catch {
    return { ok: false, offline: true, error: '连接不到服务器' };
  }
}
