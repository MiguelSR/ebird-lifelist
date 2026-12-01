/*
 * Bookmarklet source. Kept readable here; the install section of index.html
 * turns it into a `javascript:` URL with the app URL baked in, so the same
 * code works on GitHub Pages and on localhost without editing.
 *
 * Flow (runs on ebird.org, in the user's logged-in session):
 *   1. Open the app in a new window synchronously (still inside the click
 *      gesture, so popup blockers allow it).
 *   2. fetch the life list CSV from ebird.org (same origin, cookies included).
 *   3. Wait for the app to post {type: 'ebird-lifelist:ready'}, then post the
 *      CSV text to the app window, restricted to the app's origin.
 * Nothing is sent anywhere else; the app only stores it in localStorage.
 */
(function () {
  'use strict';

  // NOTE: this function is serialised with Function.prototype.toString(), so it
  // must be fully self-contained (no references to outer variables).
  function ebirdLifelistBookmarklet(APP_URL, EBIRD_ORIGIN) {
    var APP_ORIGIN = new URL(APP_URL).origin;
    if (location.origin !== EBIRD_ORIGIN) {
      if (confirm('Este marcador solo funciona en eBird.\n\n¿Ir a eBird ahora? Cuando cargue (con tu sesión iniciada), vuelve a pulsar el marcador.')) {
        location.href = EBIRD_ORIGIN + '/home';
      }
      return;
    }
    var win = window.open(APP_URL + '#from-ebird', '_blank');
    if (!win) {
      alert('El navegador ha bloqueado la ventana nueva. Permite ventanas emergentes para ebird.org y vuelve a pulsar el marcador.');
      return;
    }
    var csv = null, ready = false, done = false;
    function cleanup() { window.removeEventListener('message', onMessage); }
    function send() {
      if (done || csv === null || !ready) return;
      done = true;
      cleanup();
      win.postMessage({ type: 'ebird-lifelist:csv', csv: csv }, APP_ORIGIN);
    }
    function onMessage(e) {
      if (e.origin !== APP_ORIGIN || e.source !== win) return;
      if (e.data && e.data.type === 'ebird-lifelist:ready') { ready = true; send(); }
    }
    function fail(msg) {
      done = true;
      cleanup();
      try { win.close(); } catch (_) { /* ignore */ }
      alert(msg);
    }
    window.addEventListener('message', onMessage);
    fetch('/lifelist?r=world&time=life&fmt=csv', { credentials: 'include', redirect: 'manual' })
      .then(function (r) {
        // Without a session eBird answers 302 to the Cornell login page.
        if (r.type === 'opaqueredirect' || !r.ok) throw 'login';
        var ct = r.headers.get('content-type') || '';
        if (ct.indexOf('text/html') !== -1) throw 'login';
        return r.text();
      })
      .then(function (t) {
        t = t.replace(/^\uFEFF/, '');
        if (/^\s*</.test(t) || t.indexOf(',') === -1) throw 'login';
        csv = t;
        send();
      })
      .catch(function (err) {
        fail(err === 'login'
          ? 'No has iniciado sesión en eBird.\n\nInicia sesión en ebird.org y vuelve a pulsar el marcador.'
          : 'No se pudo descargar tu lista de eBird: ' + err);
      });
  }

  /**
   * Build the `javascript:` URL for the bookmarklet.
   * @param {string} appUrl  URL of the app page (no hash/query).
   * @param {string} [ebirdOrigin] Origin where the bookmarklet must run.
   *        Only overridden by the local test harness.
   */
  function build(appUrl, ebirdOrigin) {
    var code = '(' + ebirdLifelistBookmarklet.toString() + ')(' +
      JSON.stringify(appUrl) + ',' + JSON.stringify(ebirdOrigin || 'https://ebird.org') + ');void 0';
    return 'javascript:' + encodeURIComponent(code);
  }

  window.EbirdBookmarklet = { build: build, source: ebirdLifelistBookmarklet };
})();
