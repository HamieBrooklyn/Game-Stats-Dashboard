// Served as config.js, before the dashboard's own code: tells the pages they're in the app, and fills in what a Mac's
// webview leaves out. The dashboard's side of it is site/assets/native.js. (HOME, VERSION and OS come from main.rs.)
(() => {
  const heard = [];
  let listener = null;
  const call = async (what, body) => {
    const response = await fetch(`/app/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App': '1' }, body: JSON.stringify(body ?? null) });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "The app couldn't do that.");
    return response.status === 204 ? null : response.json();
  };
  window.STATS_API = location.origin;
  window.STATS_APP = {
    home: HOME, version: VERSION, os: OS, updates: true, call,
    // What the app has to say (see tell in main.rs). Kept until the page listens.
    tell(type, value) { if (listener) listener(type, value); else heard.push([type, value]); },
    listen(handler) { listener = handler; for (const [type, value] of heard.splice(0)) handler(type, value); },
  };

  if (OS === 'macos') {
    // WKWebView shows nothing for these by itself and says no. The page waits for the answer, as it does in a browser.
    const ask = (kind, text) => {
      const request = new XMLHttpRequest();
      request.open('POST', '/app/dialog', false);
      request.setRequestHeader('Content-Type', 'application/json');
      request.setRequestHeader('X-App', '1');
      request.send(JSON.stringify({ kind, text: String(text ?? '') }));
      return request.responseText === 'true';
    };
    window.alert = (text) => { ask('alert', text); };
    window.confirm = (text) => ask('confirm', text);
  }
  // Copying: a Mac's webview only allows it right inside a click (not after waiting for the collector), and Windows' stops
  // to ask for permission
  const writeText = (text) => call('copy', String(text));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
})();
