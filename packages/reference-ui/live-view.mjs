// SPDX-License-Identifier: Apache-2.0
// Pair into tab memory only. The fragment is removed before the first API request.
export function connectLiveView({ show, clear }) {
  let code = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  let token,
    request,
    validUntil = 0,
    expiry,
    retry,
    revision = 0;
  function reset(message) {
    validUntil = 0;
    clearTimeout(expiry);
    clear(message);
  }
  async function post(path, bearer, signal) {
    return fetch(path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bearer}` },
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal,
    });
  }
  async function refresh() {
    if (document.hidden || request) return;
    clearTimeout(retry);
    const generation = ++revision;
    request = new AbortController();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(20000)]);
    try {
      if (!token && code) {
        const pairing = code;
        code = undefined;
        const response = await post('/session/pair', pairing, signal);
        if (response.ok) {
          const result = await response.json();
          if (generation !== revision) return;
          if (typeof result.token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(result.token))
            token = result.token;
        }
      }
      if (!token) {
        reset('Open a new pairing link from the local operator.');
        return;
      }
      const response = await post('/session/snapshot', token, signal);
      if (generation !== revision) return;
      if (response.status === 401) {
        token = undefined;
        reset('Browser session expired. Open a new pairing link.');
        return;
      }
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (generation !== revision || document.hidden) return;
      if (
        !Number.isSafeInteger(data.validUntil) ||
        data.validUntil <= Date.now() ||
        data.validUntil > Date.now() + 15000
      )
        throw new Error();
      show(data.snapshot, data.sourceOrigin);
      validUntil = data.validUntil;
      clearTimeout(expiry);
      expiry = setTimeout(
        () => reset('Refresh to confirm Paperclip access.'),
        Math.max(0, validUntil - Date.now()),
      );
    } catch {
      if (generation === revision) reset('Paperclip unavailable. Refresh to check access.');
    } finally {
      if (generation === revision) {
        request = undefined;
        if (token && !document.hidden) retry = setTimeout(refresh, 10000);
      }
    }
  }
  function conceal() {
    revision++;
    request?.abort();
    request = undefined;
    clearTimeout(retry);
    reset('Refresh to confirm Paperclip access.');
  }
  function checkAge(event) {
    if (validUntil && Date.now() >= validUntil) {
      event?.preventDefault();
      event?.stopImmediatePropagation();
      conceal();
      void refresh();
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) conceal();
    else void refresh();
  });
  addEventListener('pagehide', conceal);
  addEventListener('pageshow', (event) => {
    if (event.persisted) void refresh();
  });
  for (const event of ['pointerdown', 'keydown', 'click']) document.addEventListener(event, checkAge, true);
  void refresh();
  return refresh;
}
