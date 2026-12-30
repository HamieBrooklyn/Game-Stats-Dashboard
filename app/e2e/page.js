// Runs in the app's own window (run.mjs puts PART before it): does what a person would, and says what came of it
(async () => {
  if (window.driving) return;
  window.driving = true;
  const app = window.STATS_APP, started = performance.timeOrigin;
  const say = (ok, what, more) => app.call('log', { ok, what, more });
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // (a timer only goes off once a second in a window nobody can see; a message always comes)
  const { port1, port2 } = new MessageChannel();
  const turnOver = () => new Promise((resolve) => { port1.onmessage = resolve; port2.postMessage(0); });
  const until = async (test, ms = 15000) => {
    const from = performance.now();
    while (performance.now() - from < ms) { const found = test(); if (found) return found; await turnOver(); }
    return null;
  };
  const $ = (selector) => document.querySelector(selector);
  const page = () => $('#content .masthead, #content .page-bar');
  const status = () => $('#connection').textContent;
  window.addEventListener('error', (event) => say(false, 'an error on the page', `${event.message} ${event.filename}:${event.lineno}`));
  window.addEventListener('unhandledrejection', (event) => say(false, 'a promise nobody caught', String(event.reason?.stack || event.reason)));
  document.addEventListener('securitypolicyviolation', (event) => say(false, 'blocked by the page’s policy', `${event.violatedDirective} ${event.blockedURI}`));
  await say(null, 'the window', { hidden: document.hidden, focus: document.hasFocus() });
  try {
    if (PART === 'first') {
      if (await until(() => $('#sign-in').open, 6000)) {
        await say(true, 'signed out, it asks to sign in', `secret hidden: ${$('#secret-box').hidden}`);
        const { fetch: ask } = window;
        await say((await ask('/v1/me')).status === 401, 'nothing is given out before that');
        $('#roblox-sign-in').click();
        return; // the page loads again once they're back
      }
      await say(Boolean(await until(page)), 'signed in through the browser, and the page is up', $('#who').textContent);
      const { live, upload, fileUrl } = await import(`${[...document.scripts].find((script) => script.src.endsWith('/app.js')).src.replace('app.js', 'live.js')}`);
      await say(Boolean(await until(() => live.up)), 'the live connection is up');
      await say(document.fonts.size > 0 && [...document.fonts].some((font) => font.status === 'loaded'), 'its font loads');
      // (it would replace what somebody copied, so only on GitHub's computers)
      if (CI) await navigator.clipboard.writeText('from the app').then(() => say(true, 'copying works', `secure: ${isSecureContext}`), (error) => say(false, 'copying works', String(error)));
      if (app.os === 'macos') await say(confirm('Sure?') === true, 'a question waits for its answer');
      await say((await fetch('/app/pass', { method: 'POST' })).status === 403, 'the app does nothing for a request without its header');
      await say((await fetch(`${location.origin}/app/none`, { method: 'POST', headers: { 'X-App': '1' }, body: '1' })).status === 404, 'and only what it knows');
      const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
      const made = await live.ask('make', { title: 'Test', games: [] });
      const sent = await upload(new File([png], 'dot.png', { type: 'image/png' }), `b:${made.board.id}`).catch((error) => ({ error: error.message }));
      await say(!sent.error, 'a picture can be uploaded', sent.error ?? sent.kind);
      if (sent.id) {
        const picture = new Image();
        picture.src = fileUrl(sent.id);
        await say(await picture.decode().then(() => picture.width === 1, () => false), 'and shows');
      }
      // Every page, once
      for (const link of [...document.querySelectorAll('#pages a')].filter((link) => !link.hidden)) {
        link.click();
        const good = await until(() => page() && !$('#content .error') && $(`#pages a[aria-current="page"]`)?.dataset.page === link.dataset.page, 8000);
        if (!good) await say(false, `the ${link.dataset.page} page opens`, $('#content').textContent.slice(0, 120));
      }
      await say(true, 'every page was opened');
      location.hash = '#/overview';
      await sleep(2500); // the pages around it are fetched
    }
    if (PART === 'again') {
      await until(page);
      await say(true, 'started again: numbers on the page', `${Math.round(Date.now() - started)} ms after the page began, with the collector 150 ms away`);
      await until(() => /Updated/.test(status()));
      const game = await until(() => $('#rail-games a[href*="game="]'));
      const times = [], round = [game.getAttribute('href'), '#/money', '#/feedback', '#/overview'];
      for (const hash of [...round, ...round, ...round]) {
        const before = performance.now(), old = $('#content').firstElementChild;
        location.hash = hash;
        const there = await until(() => $('#content').firstElementChild !== old && page());
        times.push(there ? Math.round(performance.now() - before) : 'never');
      }
      // (GitHub's computers are slow now and then: most have to be quicker than asking the collector could ever be)
      await say(!times.includes('never') && [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)] < 150, 'opening pages, each in ms', times);
      // Newer numbers coming in at the worst moment: the page that was asked for is still the one that's drawn
      const wrong = [];
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      for (let turn = 0; turn < 12; turn++) {
        const [hash, name] = [['#/feedback', 'Feedback'], ['#/money', 'Money'], ['#/ads', 'Ads']][turn % 3];
        const opened = new Promise((resolve) => { window.addEventListener('hashchange', resolve, { once: true }); });
        location.hash = hash;
        await opened;
        document.dispatchEvent(new Event('visibilitychange')); // a refresh, while it's still being opened
        if (!(await until(() => $('#content .page-bar')?.textContent.includes(name), 800))) wrong.push(`${turn}: ${name}`);
      }
      delete document.hidden;
      await say(!wrong.length, 'the page asked for is the page shown, whatever comes in meanwhile', wrong);
      if (CI) { await sleep(1000); await say(null, 'picture'); await sleep(4000); }
      await say(await until(() => /Updated/.test(status())) !== null, 'the newest numbers came in after', status());
      const button = await until(() => $('.app-update:not([hidden])'));
      await say(/99\.0\.0/.test(button?.textContent), 'a new version of the app has a button', button?.textContent);
      button?.click();
      await say(Boolean(await until(() => /didn't work/.test($('.notice')?.textContent))) && !/Download|Restart/.test(button?.textContent), "one that isn't signed by us is not installed, and it says so", $('.notice')?.textContent);
    }
    if (PART === 'offline') {
      await say(Boolean(await until(page)), 'without a connection the last numbers are there');
      await say(Boolean(await until(() => /reach/.test(status()))), 'and it says so', status());
      await say(null, 'back online');
      $('#refresh').click();
      await say(Boolean(await until(() => !/reach/.test(status()))), 'and it recovers', status());
    }
    if (PART === 'out') {
      if (await until(() => page() || $('#sign-in').open) && $('#sign-in').open) await say(true, 'signed out');
      else { $('#sign-out').click(); return; }
    }
  } catch (error) {
    await say(false, 'the test itself', String(error.stack || error));
  }
  await app.call('quit').catch(() => {});
})();
