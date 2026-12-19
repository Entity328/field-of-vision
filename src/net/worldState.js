// Calls for the world file: the county's own state (moved cars, emptied
// drum rows), shared by every walker on the same seed. It is not an account
// and needs no login — offline walks change the same county as signed-in ones.
//
// Both calls fail soft: with the server out of reach the walk just goes on
// against the seed's generated county, and changes wait in memory to be sent
// again with the next flush.

/** The stored state of this county, or null when it cannot be read. */
export async function loadWorldState(seed) {
  try {
    const response = await fetch(`/api/world?seed=${encodeURIComponent(seed)}`, {
      credentials: 'same-origin',
    });
    if (!response.ok) return null;
    const payload = await response.json();
    return payload && typeof payload === 'object' ? payload : null;
  } catch {
    return null;
  }
}

/**
 * Sends a patch: `{ vehicles: { [worldKey]: record }, stations: { [worldKey]:
 * { barrels } } }`. Returns whether the server took it, so the caller can
 * keep the patch and try again — `keepalive` lets a page being reloaded or
 * closed finish the request it just started.
 */
export async function saveWorldState(seed, patch) {
  try {
    const response = await fetch('/api/world', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      keepalive: true,
      body: JSON.stringify({ seed, ...patch }),
    });
    return response.ok;
  } catch {
    return false;
  }
}
