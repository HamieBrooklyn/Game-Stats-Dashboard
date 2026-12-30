// Served as config.js, before the dashboard's own code: tells the pages they're in the phone app, and carries what they
// ask of it. The dashboard's side is site/assets/native.js. (HOME, VERSION and OS are put before it by the app.)
(() => {
  const heard = [];
  let listener = null;
  const ask = window.fetch.bind(window);
  // Android's webview doesn't let an app read what a request carries, only its headers, so what's said goes in one.
  // (Another site in a frame can't send these headers: it would have to be let first, and never is.)
  const android = OS === 'android';
  const call = async (what, body) => {
    const text = JSON.stringify(body ?? null);
    const response = await ask(`/app/${what}`, android
      ? { cache: 'no-store', headers: { 'X-App': '1', 'X-Body': encodeURIComponent(text) } }
      : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App': '1' }, body: text });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "The app couldn't do that.");
    return response.status === 204 ? null : response.json();
  };
  window.STATS_API = location.origin;
  window.STATS_APP = {
    home: HOME, version: VERSION, os: OS, phone: true, call,
    // What the app has to say. Kept until the page listens.
    tell(type, value) { if (listener) listener(type, value); else heard.push([type, value]); },
    // Android's Back: first what's open over the page. True: there was something.
    back() {
      const box = [...document.querySelectorAll('dialog[open]')].at(-1);
      if (box) {
        if (box.dispatchEvent(new Event('cancel', { cancelable: true }))) box.close();
        return true;
      }
      const chat = document.querySelector('.ct-window:not([hidden])');
      if (!chat) return false;
      if (!chat.contains(document.activeElement)) chat.focus();
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      return true;
    },
    listen(handler) { listener = handler; for (const [type, value] of heard.splice(0)) handler(type, value); },
  };
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text) => call('copy', String(text)) } });

  if (android) {
    // For the same reason a change made on a page goes straight to the collector, with the pages' own short key
    let pass = null;
    window.fetch = async (input, options = {}) => {
      const method = (options.method || 'GET').toUpperCase();
      if (typeof input !== 'string') return ask(input, options);
      const path = input.startsWith(location.origin) ? input.slice(location.origin.length) : input;
      if (method === 'GET' || !path.startsWith('/')) {
        const response = await ask(input, options);
        // (nor can an app answer "the same as you have": it says so in a header)
        return response.headers.has('X-Same') ? new Response(null, { status: 304, headers: response.headers }) : response;
      }
      if (path === '/auth/logout') { await call('sign-out'); return new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } }); }
      const send = () => ask(`${HOME}${path}`, { ...options, headers: { ...options.headers, Authorization: `Bearer ${pass}` } });
      pass ??= await call('pass');
      let response = await send();
      if (response.status === 401) { pass = await call('pass'); response = await send(); }
      await call('changed');
      return response;
    };
  }
})();
