/*
 * eBird life list viewer. Plain JS, no build step.
 * Data sources: postMessage from the bookmarklet (on ebird.org), or a CSV file
 * upload (life list export or "Download My Data" MyEBirdData.csv).
 * All data stays in this browser (localStorage).
 */
(function () {
  'use strict';

  var STORE_KEY = 'ebird-lifelist:data';
  var ES_KEY = 'ebird-lifelist:es-names';
  var PREFS_KEY = 'ebird-lifelist:prefs';
  var THEME_KEY = 'ebird-lifelist:theme';
  var EBIRD_ORIGIN = 'https://ebird.org';
  // Public, keyless, CORS-enabled at the time of writing (see README).
  var TAXONOMY_URL = 'https://api.ebird.org/v2/ref/taxonomy/ebird?fmt=csv&locale=es';

  var MONTHS_EN = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  var MONTHS_ES_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  var EXOTIC = {
    N: ['Naturalizada', 'Especie exótica naturalizada'],
    P: ['Provisional', 'Especie exótica de estatus provisional'],
    X: ['Escapada', 'Ejemplar escapado de cautividad']
  };

  // ---------------------------------------------------------------- storage
  function load(key) {
    try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : null; } catch (_) { return null; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (_) { return false; }
  }
  function remove(key) {
    try { localStorage.removeItem(key); } catch (_) { /* ignore */ }
  }

  // ---------------------------------------------------------------- CSV
  /** RFC 4180 parser: quoted fields, escaped quotes, CRLF/LF, BOM. */
  function parseCSV(text) {
    text = String(text).replace(/^\uFEFF/, '');
    var rows = [], row = [], field = '', i = 0, n = text.length, quoted = false;
    while (i < n) {
      var c = text[i];
      if (quoted) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          quoted = false; i++; continue;
        }
        field += c; i++; continue;
      }
      if (c === '"') { quoted = true; i++; continue; }
      if (c === ',') { row.push(field); field = ''; i++; continue; }
      if (c === '\r') { i++; continue; }
      if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
      field += c; i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter(function (r) { return !(r.length === 1 && r[0].trim() === ''); });
  }

  /** "25 Nov 2026" | "2026-11-25" -> "2026-11-25" (or '' if unknown). */
  function parseDate(s) {
    s = (s || '').trim();
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (m) return m[1] + '-' + m[2] + '-' + m[3];
    m = /^(\d{1,2})[ -]([A-Za-z]{3})[A-Za-z]*\.?[ -](\d{4})$/.exec(s);
    if (m && MONTHS_EN[m[2].toLowerCase()]) return m[3] + '-' + pad(MONTHS_EN[m[2].toLowerCase()]) + '-' + pad(+m[1]);
    var d = new Date(s);
    if (!isNaN(d)) return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    return '';
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function headerIndex(header) {
    var idx = {};
    header.forEach(function (h, i) { idx[h.trim().toLowerCase()] = i; });
    return function (name) { return idx[name.toLowerCase()]; };
  }

  /** Life list export (one row per species, first record). */
  function fromLifeList(rows) {
    var header = rows[0];
    var col = headerIndex(header);
    // Fall back to the known column positions if headers are localised.
    var names = ['Row #', 'Taxon Order', 'Category', 'Common Name', 'Scientific Name', 'Count', 'Location', 'S/P', 'Date', 'LocID', 'SubID', 'Exotic', 'Countable'];
    var pos = {};
    names.forEach(function (n, i) { var c = col(n); pos[n] = c === undefined ? i : c; });
    return rows.slice(1).filter(function (r) { return r.length >= 9; }).map(function (r) {
      var get = function (n) { return (r[pos[n]] || '').trim(); };
      var sp = get('S/P');
      return {
        row: +get('Row #') || 0,
        taxonOrder: parseFloat(get('Taxon Order')) || 0,
        category: get('Category') || 'species',
        common: get('Common Name'),
        sci: get('Scientific Name'),
        count: get('Count'),
        location: get('Location'),
        region: sp,
        country: sp.split('-')[0],
        date: parseDate(get('Date')),
        locId: get('LocID'),
        subId: get('SubID'),
        exotic: get('Exotic'),
        countable: get('Countable') === '1'
      };
    });
  }

  /**
   * "Download My Data" export: one row per observation. Compute the first
   * record per species. Subspecies/forms roll up to the binomial; spuhs,
   * slashes, hybrids and domestics are kept but marked non-countable.
   * Approximation: this export has no category or exotic status.
   */
  function fromMyData(rows) {
    var col = headerIndex(rows[0]);
    var c = {
      sub: col('Submission ID'), common: col('Common Name'), sci: col('Scientific Name'),
      order: col('Taxonomic Order'), count: col('Count'), sp: col('State/Province'),
      locId: col('Location ID'), loc: col('Location'), date: col('Date'), time: col('Time')
    };
    var best = {};
    rows.slice(1).forEach(function (r) {
      var sci = (r[c.sci] || '').trim();
      if (!sci) return;
      var common = (r[c.common] || '').trim();
      var parts = sci.split(/\s+/);
      var countable = parts.length >= 2 && parts[1] !== 'sp.' && !/[\/×]/.test(parts[0] + parts[1]) &&
        !/\sx\s/.test(sci) && !/domestic/i.test(common);
      var key = countable ? parts[0] + ' ' + parts[1] : sci;
      var date = parseDate(r[c.date]);
      var stamp = date + ' ' + (r[c.time] || '');
      var cur = best[key];
      var order = parseFloat(r[c.order]) || 0;
      if (cur && cur._stamp <= stamp) {
        if (order && order < cur.taxonOrder) cur.taxonOrder = order;
        return;
      }
      var sp = (r[c.sp] || '').trim();
      best[key] = {
        _stamp: stamp,
        row: 0,
        taxonOrder: cur && cur.taxonOrder && cur.taxonOrder < order ? cur.taxonOrder : order,
        category: countable ? 'species' : 'other',
        // "Western Yellow Wagtail (flava)" -> keep text before a trailing group.
        common: countable && parts.length > 2 ? common.replace(/\s*\([^)]*\)\s*$/, '') : common,
        sci: key,
        count: (r[c.count] || '').trim() === 'X' ? '' : (r[c.count] || '').trim(),
        location: (r[c.loc] || '').trim(),
        region: sp,
        country: sp.split('-')[0],
        date: date,
        locId: (r[c.locId] || '').trim(),
        subId: (r[c.sub] || '').trim(),
        exotic: '',
        countable: countable
      };
    });
    return Object.keys(best).map(function (k) { var s = best[k]; delete s._stamp; return s; });
  }

  /** Detect the format and return {kind, species}. Throws a Spanish message. */
  function parseEbirdCSV(text) {
    var rows = parseCSV(text);
    if (rows.length < 1) throw new Error('El archivo está vacío.');
    var header = rows[0].map(function (h) { return h.trim().toLowerCase(); });
    if (header.indexOf('submission id') !== -1 && header.indexOf('scientific name') !== -1) {
      return { kind: 'mydata', species: fromMyData(rows) };
    }
    if ((header.indexOf('countable') !== -1 && header.indexOf('scientific name') !== -1) || header.length === 13) {
      return { kind: 'lifelist', species: fromLifeList(rows) };
    }
    throw new Error('No reconozco este CSV. Usa la lista de vida de eBird (ebird_world_life_list.csv) o MyEBirdData.csv.');
  }

  /** Assign life numbers (1 = first ever) to countable species, by date. */
  function numberSpecies(species) {
    var list = species.filter(function (s) { return s.countable; }).slice();
    list.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return (b.row || 0) - (a.row || 0); // life list rows are newest first
    });
    list.forEach(function (s, i) { s.lifeNo = i + 1; });
  }

  // ---------------------------------------------------------------- state
  var state = {
    data: null, // {kind, source, importedAt, species}
    es: load(ES_KEY) || {},
    prefs: Object.assign({ sort: 'newest', region: '', esNames: true, showAll: false, view: 'list' }, load(PREFS_KEY) || {}),
    query: ''
  };

  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function showStatus(msg, kind) {
    var el = $('status');
    if (!msg) { el.hidden = true; return; }
    el.hidden = false;
    el.className = 'status ' + (kind || '');
    el.textContent = msg;
  }

  function importCSV(text, source, okMsg) {
    var parsed = parseEbirdCSV(text);
    if (!parsed.species.length) throw new Error('El CSV no contiene ninguna especie.');
    state.data = {
      kind: parsed.kind,
      source: source,
      importedAt: new Date().toISOString(),
      species: parsed.species
    };
    numberSpecies(state.data.species);
    if (save(STORE_KEY, state.data)) showStatus(okMsg, 'ok');
    else showStatus('Lista cargada, pero no se ha podido guardar en este navegador (almacenamiento lleno o bloqueado).', 'warn');
    render();
    maybeLoadSpanish();
  }

  // ---------------------------------------------------------------- Spanish names
  var esLoading = false;
  function displayName(s) {
    return (state.prefs.esNames && state.es[s.sci]) || s.common;
  }
  function maybeLoadSpanish() {
    if (!state.prefs.esNames || !state.data || esLoading) return;
    var missing = state.data.species.some(function (s) { return !(s.sci in state.es); });
    if (!missing) return;
    esLoading = true;
    showStatus('Descargando nombres en español de eBird (unos 2,7 MB, solo la primera vez)…', 'info');
    fetch(TAXONOMY_URL)
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(function (text) {
        var rows = parseCSV(text);
        var col = headerIndex(rows[0]);
        var iSci = col('SCIENTIFIC_NAME'), iCom = col('COMMON_NAME');
        var all = {};
        for (var i = 1; i < rows.length; i++) all[rows[i][iSci]] = rows[i][iCom];
        // Only keep the names we need: the full table is too big for localStorage.
        state.data.species.forEach(function (s) { state.es[s.sci] = all[s.sci] || ''; });
        save(ES_KEY, state.es);
        showStatus('');
        render();
      })
      .catch(function (err) {
        showStatus('No se pudieron cargar los nombres en español (' + err.message + '). Se muestran en inglés.', 'warn');
      })
      .then(function () { esLoading = false; });
  }

  // ---------------------------------------------------------------- render
  var countryNames = null;
  try { countryNames = new Intl.DisplayNames(['es'], { type: 'region' }); } catch (_) { /* old browser */ }
  function countryName(code) {
    try { return (countryNames && countryNames.of(code)) || code; } catch (_) { return code; }
  }
  function fmtDate(iso) {
    if (!iso) return '';
    var p = iso.split('-');
    return (+p[2]) + ' ' + MONTHS_ES_SHORT[+p[1] - 1] + ' ' + p[0];
  }
  function nf(n) { return n.toLocaleString('es-ES'); }

  function baseList() {
    var list = state.data.species;
    if (!state.prefs.showAll) list = list.filter(function (s) { return s.countable; });
    var reg = state.prefs.region;
    if (reg) list = list.filter(function (s) { return reg.indexOf('-') === -1 ? s.country === reg : s.region === reg; });
    var q = state.query.trim().toLowerCase();
    if (q) {
      list = list.filter(function (s) {
        return [s.common, state.es[s.sci] || '', s.sci, s.location, s.region, countryName(s.country)]
          .join(' ').toLowerCase().indexOf(q) !== -1;
      });
    }
    return list;
  }

  function sorted(list) {
    var sort = state.prefs.sort;
    var cmp = {
      newest: function (a, b) { return a.date !== b.date ? (a.date < b.date ? 1 : -1) : (a.row || 0) - (b.row || 0); },
      oldest: function (a, b) { return a.date !== b.date ? (a.date < b.date ? -1 : 1) : (b.row || 0) - (a.row || 0); },
      taxon: function (a, b) { return a.taxonOrder - b.taxonOrder; },
      name: function (a, b) { return displayName(a).localeCompare(displayName(b), 'es'); }
    }[sort] || function () { return 0; };
    return list.slice().sort(cmp);
  }

  function renderRegions() {
    var sel = $('region');
    var countries = {}, regions = {};
    state.data.species.forEach(function (s) {
      if (!s.countable && !state.prefs.showAll) return;
      if (s.country) countries[s.country] = (countries[s.country] || 0) + 1;
      if (s.region && s.region !== s.country) regions[s.region] = (regions[s.region] || 0) + 1;
    });
    var html = '<option value="">Todo el mundo</option>';
    Object.keys(countries).sort(function (a, b) { return countryName(a).localeCompare(countryName(b), 'es'); }).forEach(function (c) {
      html += '<option value="' + esc(c) + '">' + esc(countryName(c)) + ' (' + countries[c] + ')</option>';
      Object.keys(regions).filter(function (r) { return r.split('-')[0] === c; }).sort().forEach(function (r) {
        html += '<option value="' + esc(r) + '">   ' + esc(r) + ' (' + regions[r] + ')</option>';
      });
    });
    sel.innerHTML = html;
    if (state.prefs.region && !countries[state.prefs.region] && !regions[state.prefs.region]) state.prefs.region = '';
    sel.value = state.prefs.region;
  }

  function speciesItem(s) {
    var name = displayName(s);
    var badges = '';
    if (EXOTIC[s.exotic]) badges += '<span class="badge exotic" title="' + esc(EXOTIC[s.exotic][1]) + '">' + esc(EXOTIC[s.exotic][0]) + '</span>';
    if (!s.countable) badges += '<span class="badge" title="No cuenta para el total">' + esc(s.category) + '</span>';
    var loc = s.locId
      ? '<a href="https://ebird.org/hotspot/' + encodeURIComponent(s.locId) + '" target="_blank" rel="noopener">' + esc(s.location) + '</a>'
      : esc(s.location);
    var date = s.subId
      ? '<a href="https://ebird.org/checklist/' + encodeURIComponent(s.subId) + '" target="_blank" rel="noopener" title="Ver lista">' + esc(fmtDate(s.date)) + '</a>'
      : esc(fmtDate(s.date));
    return '<li class="sp">' +
      '<span class="no" title="Especie nº ' + (s.lifeNo || '') + ' de tu lista">' + (s.lifeNo ? s.lifeNo : '–') + '</span>' +
      '<div class="sp-main">' +
        '<div class="sp-name">' + esc(name) + ' ' + badges + '</div>' +
        '<div class="sp-sci"><i>' + esc(s.sci) + '</i>' + (name !== s.common ? ' · ' + esc(s.common) : '') + '</div>' +
      '</div>' +
      '<div class="sp-where">' +
        '<div>' + date + (s.count ? ' · ' + esc(s.count) + ' ind.' : '') + '</div>' +
        '<div class="muted">' + loc + (s.region ? ' · ' + esc(s.region) : '') + '</div>' +
      '</div>' +
    '</li>';
  }

  function renderTimeline(list) {
    var byYear = {};
    list.forEach(function (s) {
      if (!s.date) return;
      var y = s.date.slice(0, 4), m = +s.date.slice(5, 7) - 1;
      (byYear[y] = byYear[y] || { total: 0, months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
      byYear[y].total++; byYear[y].months[m]++;
    });
    var years = Object.keys(byYear).sort().reverse();
    if (!years.length) { $('timeline').innerHTML = '<p class="muted">No hay especies con este filtro.</p>'; return; }
    var max = 1;
    years.forEach(function (y) { byYear[y].months.forEach(function (v) { if (v > max) max = v; }); });
    var cumulative = list.length, html = '';
    years.forEach(function (y) {
      var d = byYear[y];
      html += '<div class="year card"><div class="year-head"><strong>' + esc(y) + '</strong>' +
        '<span>+' + nf(d.total) + ' especies · total al final del año: ' + nf(cumulative) + '</span></div><div class="bars">';
      d.months.forEach(function (v, i) {
        html += '<div class="bar-col" title="' + MONTHS_ES_SHORT[i] + ' ' + y + ': ' + v + '">' +
          '<span class="bar-val">' + (v || '') + '</span>' +
          '<span class="bar" style="height:' + (v ? Math.max(3, Math.round(v / max * 75)) : 0) + '%"></span>' +
          '<span class="bar-lab">' + MONTHS_ES_SHORT[i] + '</span></div>';
      });
      html += '</div></div>';
      cumulative -= d.total;
    });
    $('timeline').innerHTML = html;
  }

  function render() {
    if (!state.data) {
      $('app').hidden = true;
      $('empty').hidden = false;
      return;
    }
    $('empty').hidden = true;
    $('app').hidden = false;

    var countable = state.data.species.filter(function (s) { return s.countable; });
    $('total').textContent = nf(countable.length);
    var last = countable.reduce(function (a, s) { return !a || s.date > a.date ? s : a; }, null);
    $('subtitle').textContent = last ? 'Última especie nueva: ' + displayName(last) + ' (' + fmtDate(last.date) + ')' : '';
    var imported = new Date(state.data.importedAt);
    $('source').textContent = 'Cargada ' + imported.toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' }) +
      ' desde ' + state.data.source + (state.data.kind === 'mydata' ? ' (calculada a partir de MyEBirdData; aproximada)' : '');

    $('sort').value = state.prefs.sort;
    $('es-names').checked = state.prefs.esNames;
    $('show-all').checked = state.prefs.showAll;
    renderRegions();

    var list = baseList();
    var tabs = document.querySelectorAll('[role=tab]');
    tabs.forEach(function (t) { t.setAttribute('aria-selected', String(t.dataset.view === state.prefs.view)); });
    $('view-list').hidden = state.prefs.view !== 'list';
    $('view-timeline').hidden = state.prefs.view !== 'timeline';

    if (state.prefs.view === 'list') {
      var items = sorted(list);
      $('count-line').textContent = nf(items.length) + (items.length === 1 ? ' especie' : ' especies') +
        (state.prefs.region || state.query.trim() ? ' con este filtro' : '');
      $('species').innerHTML = items.length ? items.map(speciesItem).join('') : '<li class="muted">Ninguna especie coincide.</li>';
    } else {
      renderTimeline(list);
    }
  }

  function setPref(k, v) {
    state.prefs[k] = v;
    save(PREFS_KEY, state.prefs);
    render();
  }

  // ---------------------------------------------------------------- inputs
  function readFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        importCSV(reader.result, 'el archivo ' + file.name, 'Lista cargada desde ' + file.name + '.');
        location.hash = 'lista';
      } catch (e) { showStatus(e.message, 'error'); }
    };
    reader.onerror = function () { showStatus('No se pudo leer el archivo.', 'error'); };
    reader.readAsText(file);
  }

  function isLocalDev() {
    return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  }
  /** Only ebird.org may hand us data (plus localhost when developing locally). */
  function trustedOrigin(origin) {
    if (origin === EBIRD_ORIGIN) return true;
    if (!isLocalDev()) return false;
    try { return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(origin).hostname); } catch (_) { return false; }
  }

  function listenToBookmarklet() {
    var opener = window.opener;
    if (!opener) return;
    var received = false;
    window.addEventListener('message', function (e) {
      if (received || e.source !== opener || !trustedOrigin(e.origin)) return;
      if (!e.data || e.data.type !== 'ebird-lifelist:csv' || typeof e.data.csv !== 'string') return;
      received = true;
      clearInterval(timer);
      try {
        importCSV(e.data.csv, 'eBird', 'Lista actualizada desde eBird.');
      } catch (err) { showStatus(err.message, 'error'); }
      if (location.hash === '#from-ebird') history.replaceState(null, '', location.pathname + location.search);
    });
    // The "ready" ping carries no data, so any target origin is fine; the
    // bookmarklet checks that it comes from this app's origin and window.
    var tries = 0;
    function ping() {
      tries++;
      try { opener.postMessage({ type: 'ebird-lifelist:ready' }, '*'); } catch (_) { /* opener gone */ }
      if (tries > 120) clearInterval(timer);
    }
    var timer = setInterval(ping, 500);
    ping();
    if (location.hash === '#from-ebird') showStatus('Recibiendo tu lista desde eBird…', 'info');
  }

  function setupBookmarklet() {
    var appUrl = location.origin + location.pathname;
    var code = window.EbirdBookmarklet.build(appUrl);
    $('bookmarklet').href = code;
    $('bookmarklet').addEventListener('click', function (e) {
      e.preventDefault();
      alert('Arrastra este botón a tu barra de marcadores y púlsalo cuando estés en ebird.org.');
    });
    $('bookmarklet-code').value = code;
    $('copy-bookmarklet').addEventListener('click', function () {
      var input = $('bookmarklet-code');
      input.select();
      var done = function () { $('copy-bookmarklet').textContent = '¡Copiado!'; };
      if (navigator.clipboard) navigator.clipboard.writeText(input.value).then(done, function () { document.execCommand('copy'); done(); });
      else { document.execCommand('copy'); done(); }
    });
  }

  function setupTheme() {
    $('theme-btn').addEventListener('click', function () {
      var root = document.documentElement;
      var dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      root.dataset.theme = dark ? 'light' : 'dark';
      try { localStorage.setItem(THEME_KEY, root.dataset.theme); } catch (_) { /* ignore */ }
    });
  }

  function init() {
    setupTheme();
    setupBookmarklet();
    document.querySelectorAll('.file-input').forEach(function (inp) {
      inp.addEventListener('change', function () { readFile(inp.files[0]); inp.value = ''; });
    });
    document.addEventListener('dragover', function (e) { e.preventDefault(); });
    document.addEventListener('drop', function (e) {
      e.preventDefault();
      if (e.dataTransfer.files[0]) readFile(e.dataTransfer.files[0]);
    });
    $('search').addEventListener('input', function () { state.query = this.value; render(); });
    $('region').addEventListener('change', function () { setPref('region', this.value); });
    $('sort').addEventListener('change', function () { setPref('sort', this.value); });
    $('show-all').addEventListener('change', function () { setPref('showAll', this.checked); });
    $('es-names').addEventListener('change', function () { setPref('esNames', this.checked); maybeLoadSpanish(); });
    document.querySelectorAll('[role=tab]').forEach(function (t) {
      t.addEventListener('click', function () { setPref('view', t.dataset.view); });
    });
    $('clear').addEventListener('click', function () {
      if (!confirm('¿Borrar la lista guardada en este navegador? (No afecta a eBird.)')) return;
      remove(STORE_KEY); remove(ES_KEY);
      state.data = null; state.es = {};
      showStatus('Datos borrados de este navegador.', 'ok');
      render();
    });

    var stored = load(STORE_KEY);
    if (stored && stored.species && stored.species.length) state.data = stored;
    render();
    maybeLoadSpanish();
    listenToBookmarklet();
  }

  // Exposed for tests in the console.
  window.EbirdLifelist = { parseCSV: parseCSV, parseEbirdCSV: parseEbirdCSV, parseDate: parseDate };

  init();
})();
