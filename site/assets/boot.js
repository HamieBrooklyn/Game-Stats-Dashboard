// Gets the page going when its code can't load. The code is some twenty files, and if any one is missing (the collector
// restarted between the page and its files, a dropped connection, a blocker) none of it runs and the page would say
// "Connecting…" for good. So: load the page again, a few times, then say what's wrong. app.js calls statsStarted.
(function () {
  var KEY = 'bootTries', WAITS = [1000, 3000, 8000], LONG = 20000, failed = false, over = false;
  function tries() { try { return Number(sessionStorage.getItem(KEY)) || 0; } catch (error) { return WAITS.length; } } // (no storage: never loops)
  function stuck() {
    if (over) return;
    over = true;
    var tried = tries();
    if (tried < WAITS.length) {
      setTimeout(function () { sessionStorage.setItem(KEY, tried + 1); location.reload(); }, WAITS[tried]);
      return;
    }
    var say = function () {
      // The browser only reports app.js, whichever file it was: look for one that got no answer or an error
      var name = failed && performance.getEntriesByType('resource').filter(function (item) {
        return /\.js$/.test(item.name) && (item.responseStatus === 0 || item.responseStatus >= 400);
      }).map(function (item) { return item.name.split('/').pop(); })[0];
      var text = document.createElement('p'), again = document.createElement('button'), content = document.getElementById('content');
      text.textContent = "The page couldn't load its code" + (name ? ' (' + name + ')' : '') + '. Turn off any ad or script blocker for this site, or try another browser.';
      again.textContent = 'Try again';
      again.className = 'button';
      again.style.justifySelf = 'start';
      again.onclick = function () { sessionStorage.removeItem(KEY); location.reload(); };
      content.replaceChildren(text, again);
      document.getElementById('connection').textContent = "Couldn't load";
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', say);
    else say();
  }
  window.addEventListener('error', function (event) {
    if (event.target && event.target.tagName === 'SCRIPT') { failed = true; stuck(); }
  }, true);
  var timer = setTimeout(stuck, LONG);
  window.statsStarted = function () {
    over = true;
    clearTimeout(timer);
    try { sessionStorage.removeItem(KEY); } catch (error) { /* nothing to forget */ }
  };
})();
