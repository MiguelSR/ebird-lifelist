/*
 * Bookmarklet source. Kept readable here; the install section of index.html
 * turns it into a `javascript:` URL with the app URL baked in, so the same
 * code works on GitHub Pages and on localhost without editing.
 *
 * The bookmarklet is a tiny, generic "fetch with my eBird session" proxy, so
 * new features only need app changes, not a new bookmarklet:
 *   1. Open the app in a new window synchronously (still inside the click
 *      gesture, so popup blockers allow it).
 *   2. The app posts {type: 'ebird-lifelist:ready' | 'ebird-lifelist:request',
 *      batch, paths} — the ebird.org paths it needs (life list CSV, Targets
 *      pages...). Only allow-listed paths are fetched.
 *   3. The bookmarklet fetches them on ebird.org (same origin, the user's
 *      cookies) and posts back {type: 'ebird-lifelist:response', batch,
 *      results}, restricted to the app's origin and window.
 * It keeps answering requests for 30 minutes while the eBird tab stays open,
 * so the app can ask for another region without clicking the bookmarklet again.
 * Nothing is sent anywhere else.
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
    var ALLOWED = /^\/(lifelist|targets)\?[\w=&%.,+-]*$/;
    var seen = {}, first = true;
    var stopAt = Date.now() + 30 * 60 * 1000;
    function stop() { window.removeEventListener('message', onMessage); }
    function get(path) {
      if (!ALLOWED.test(path)) return Promise.resolve({ path: path, status: 'forbidden' });
      return fetch(path, { credentials: 'include', redirect: 'manual' }).then(function (r) {
        // Without a session eBird answers 302 to the Cornell login page.
        if (r.type === 'opaqueredirect') return { path: path, status: 'login' };
        return r.text().then(function (t) {
          return { path: path, status: r.ok ? 'ok' : 'error', http: r.status, text: t.replace(/^﻿/, '') };
        });
      }, function (err) { return { path: path, status: 'error', error: String(err) }; });
    }
    function onMessage(e) {
      if (e.origin !== APP_ORIGIN || e.source !== win) return;
      var d = e.data || {};
      if ((d.type !== 'ebird-lifelist:ready' && d.type !== 'ebird-lifelist:request') || seen[d.batch]) return;
      if (win.closed || Date.now() > stopAt) { stop(); return; }
      seen[d.batch] = true;
      var paths = Array.isArray(d.paths) ? d.paths.slice(0, 10) : [];
      Promise.all(paths.map(get)).then(function (results) {
        var login = results.some(function (r) { return r.status === 'login'; });
        if (login && first) {
          stop();
          try { win.close(); } catch (_) { /* ignore */ }
          alert('No has iniciado sesión en eBird.\n\nInicia sesión en ebird.org y vuelve a pulsar el marcador.');
          return;
        }
        first = false;
        win.postMessage({ type: 'ebird-lifelist:response', batch: d.batch, results: results }, APP_ORIGIN);
      });
    }
    window.addEventListener('message', onMessage);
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
