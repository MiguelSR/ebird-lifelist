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
  var TARGETS_KEY = 'ebird-lifelist:targets';
  var TAXO_KEY = 'ebird-lifelist:taxo';
  var WIKI_KEY = 'ebird-lifelist:wiki';
  var LIFELIST_PATH = '/lifelist?r=world&time=life&fmt=csv';
  var RECENT_KEY = 'ebird-lifelist:grid';
  var ORIGIN_KEY = 'ebird-lifelist:origin';
  var SEASON_KEY = 'ebird-lifelist:season';
  // Derived daily "recently seen" files built by .github/workflows/recent.yml
  // (data branch). Locally, test/fake_ebird.py serves the test output.
  var RECENT_BASE = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)
    ? 'http://localhost:8001/recent/'
    : 'https://raw.githubusercontent.com/MiguelSR/ebird-lifelist/data/recent/';
  var EBIRD_ORIGIN = 'https://ebird.org';
  // Public, keyless, CORS-enabled at the time of writing (see README).
  var TAXONOMY_URL = 'https://api.ebird.org/v2/ref/taxonomy/ebird?fmt=csv&locale=es';
  // Merlin's intuitive species groups ("Garzas, Ibis y Afines", "Limícolas"…), each a
  // range of eBird taxon order. Public, keyless, CORS-enabled, Spain Spanish names.
  var GROUPS_URL = 'https://api.ebird.org/v2/ref/sppgroup/merlin?groupNameLocale=es_ES';
  var GROUPS_KEY = 'ebird-lifelist:groups';
  var CODES_KEY = 'ebird-lifelist:codes';

  var MONTHS_EN = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  var MONTHS_ES_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  var MONTHS_ES_LONG = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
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
    prefs: Object.assign({ sort: 'newest', region: '', esNames: true, showAll: false, view: 'list', targetRegion: '', travelKm: 50, grouped: false, targetsBy: 'species' }, load(PREFS_KEY) || {}),
    targets: load(TARGETS_KEY), // see importTargets()
    taxo: load(TAXO_KEY) || {}, // speciesCode -> [sci, spanish, english, familySci]
    wiki: load(WIKI_KEY) || {}, // sci -> {title, extract, img, url} | 0 (not found)
    groups: (load(GROUPS_KEY) || {}).groups || null, // Merlin species groups
    codes: load(CODES_KEY) || {}, // scientific name -> eBird species code (life list links)
    all: load(RECENT_KEY), // grid.json from the daily job (see scripts/fetch_grid.py) + fetchedAt
    origin: load(ORIGIN_KEY), // {lat, lng} from geolocation (rounded), only in this browser
    season: load(SEASON_KEY), // seasonal-MM.json of the current month (scripts/fetch_seasonal.py) + fetchedAt
    targetsShown: 24,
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
    ensureTaxonomy();
  }

  // ---------------------------------------------------------------- taxonomy
  // The life list CSV only has English names and the Targets page only species
  // codes + names, so the public eBird taxonomy (Spanish locale) fills in
  // Spanish names, scientific names and families. It is ~2.7 MB, so only the
  // entries we need are cached in localStorage.
  var taxoLoading = null;
  function displayName(s) {
    return (state.prefs.esNames && state.es[s.sci]) || s.common;
  }
  function taxoMissing() {
    var miss = false;
    if (state.data) miss = state.data.species.some(function (s) { return !(s.sci in state.es) || !(s.sci in state.codes); });
    if (state.targets) miss = miss || state.targets.species.some(function (t) { return !(t.code in state.taxo); });
    if (state.all) miss = miss || Object.keys(state.all.species).some(function (c) { return !(c in state.taxo); });
    if (state.season) miss = miss || Object.keys(state.season.species).some(function (c) { return !(c in state.taxo); });
    return miss;
  }
  var taxoIndex = null; // in-memory {bySci, byCode, col} once downloaded
  function applyTaxonomy() {
    var t = taxoIndex;
    if (state.data) state.data.species.forEach(function (s) {
      state.es[s.sci] = t.bySci[s.sci] || '';
      state.codes[s.sci] = t.codeBySci[s.sci] || '';
    });
    if (state.targets) state.targets.species.forEach(function (x) {
      var r = t.byCode[x.code];
      state.taxo[x.code] = r ? [r[t.sci], r[t.com], x.en, r[t.fam]] : ['', '', x.en, ''];
    });
    var extra = [];
    if (state.all) extra = extra.concat(Object.keys(state.all.species));
    if (state.season) extra = extra.concat(Object.keys(state.season.species));
    extra.forEach(function (c) {
      if (c in state.taxo) return;
      var r = t.byCode[c];
      state.taxo[c] = r ? [r[t.sci], r[t.com], '', r[t.fam]] : ['', '', '', ''];
    });
    save(ES_KEY, state.es);
    save(CODES_KEY, state.codes);
    save(TAXO_KEY, state.taxo);
    render();
  }
  function ensureTaxonomy() {
    if (!taxoMissing()) return;
    if (taxoIndex) { applyTaxonomy(); return; }
    if (taxoLoading) return; // applyTaxonomy() runs when it finishes and covers new data too
    showStatus('Descargando la taxonomía de eBird en español (unos 2,7 MB)…', 'info');
    taxoLoading = fetch(TAXONOMY_URL)
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(function (text) {
        var rows = parseCSV(text);
        var col = headerIndex(rows[0]);
        var t = { sci: col('SCIENTIFIC_NAME'), com: col('COMMON_NAME'), fam: col('FAMILY_SCI_NAME'), bySci: {}, byCode: {}, codeBySci: {} };
        var iCode = col('SPECIES_CODE');
        for (var i = 1; i < rows.length; i++) {
          t.bySci[rows[i][t.sci]] = rows[i][t.com];
          t.byCode[rows[i][iCode]] = rows[i];
          t.codeBySci[rows[i][t.sci]] = rows[i][iCode];
        }
        taxoIndex = t;
        if (/taxonomía/.test($('status').textContent)) showStatus('');
        applyTaxonomy();
      })
      .catch(function (err) {
        showStatus('No se pudo cargar la taxonomía en español (' + err.message + '). Se muestran los nombres en inglés.', 'warn');
      })
      .then(function () { taxoLoading = null; });
  }

  // ---------------------------------------------------------------- targets (recommendations)
  /** Months used for "now": this month and the next (eBird wraps Dec→Jan). */
  function seasonWindow() {
    var m = new Date().getMonth() + 1;
    return [m, m % 12 + 1];
  }
  function targetsPaths(region) {
    var w = seasonWindow(), r = encodeURIComponent(region);
    return [
      '/targets?r1=' + r + '&bmo=' + w[0] + '&emo=' + w[1] + '&r2=world&t2=life',
      '/targets?r1=' + r + '&bmo=1&emo=12&r2=world&t2=life'
    ];
  }
  /** Accept a region code (ES, ES-AN, ES-AN-GD, L123) or a pasted Targets URL. */
  function normalizeRegion(v) {
    v = (v || '').trim();
    var m = /[?&]r1=([^&#\s]+)/.exec(v);
    if (m) v = decodeURIComponent(m[1]);
    if (/^L\d+$/i.test(v)) return 'L' + v.slice(1);
    v = v.toUpperCase();
    return /^[A-Z]{2}(-[A-Z0-9]{1,4}){0,2}$/.test(v) ? v : '';
  }
  /** Default region: the state/province where most life list species were first seen. */
  function defaultRegion() {
    if (!state.data) return '';
    var c = {};
    state.data.species.forEach(function (s) { if (s.region) c[s.region] = (c[s.region] || 0) + 1; });
    return Object.keys(c).sort(function (a, b) { return c[b] - c[a]; })[0] || '';
  }
  function targetRegion() {
    return state.prefs.targetRegion || (state.targets && state.targets.region) || defaultRegion();
  }

  function parsePercent(s) {
    var m = /(\d+(?:[.,]\d+)?)\s*%/.exec(s || '');
    return m ? parseFloat(m[1].replace(',', '.')) : 0;
  }
  /**
   * Parse an ebird.org/targets HTML page (fetched with the user's session).
   * Only "native-and-naturalized" species are kept (no exotics, hybrids).
   */
  function parseTargetsHTML(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var res = doc.getElementById('targets-results');
    if (!res) throw new Error('No se pudo leer la página «Especies en la mira» de eBird (¿ha cambiado su formato?).');
    var text = res.textContent.replace(/\s+/g, ' ');
    var m = /(?:Basado en|Based on)\s+([\d.,  ]+)\s/i.exec(doc.body.textContent.replace(/\s+/g, ' '));
    var checklists = m ? parseInt(m[1].replace(/\D/g, ''), 10) : null;
    var name = /(?:observadas en|observed in)\s+(.+?)\s+(?:entre|en|between|in|durante|during)\s/i.exec(text);
    var species = [];
    var heading = res.querySelector('h3#native-and-naturalized');
    var section = heading && heading.closest('section');
    if (section) {
      section.querySelectorAll('li').forEach(function (li) {
        var a = li.querySelector('[data-species-code]');
        if (!a) return;
        var stats = li.querySelector('.ResultsStats-stats');
        species.push({
          code: a.getAttribute('data-species-code'),
          en: a.textContent.trim(),
          freq: parsePercent((stats && stats.getAttribute('title')) || li.textContent)
        });
      });
    }
    return { checklists: checklists, regionName: name ? name[1] : '', species: species };
  }

  /**
   * Score (0–100): frequency now (share of complete checklists in this and next
   * month, all years) boosted up to +60% for species that are much more frequent
   * now than over the whole year (passage migrants, seasonal visitors).
   */
  function scoreTargets(now, year) {
    var yearFreq = {};
    year.species.forEach(function (s) { yearFreq[s.code] = s.freq; });
    var list = now.species.filter(function (s) { return s.freq > 0; }).map(function (s) {
      var fy = yearFreq[s.code] || 0;
      var seasonal = fy > 0 ? s.freq / fy : 4;
      var bonus = Math.min(2, Math.max(0, Math.log2(seasonal))) * 0.3;
      return { code: s.code, en: s.en, fNow: s.freq, fYear: fy, seasonal: seasonal, raw: s.freq * (1 + bonus) };
    });
    var max = list.reduce(function (a, s) { return Math.max(a, s.raw); }, 0) || 1;
    list.forEach(function (s) { s.score = Math.max(1, Math.round(100 * s.raw / max)); delete s.raw; });
    list.sort(function (a, b) { return b.score - a.score || b.fNow - a.fNow; });
    return list;
  }

  function importTargets(region, nowRes, yearRes) {
    [nowRes, yearRes].forEach(function (r) {
      if (!r || r.status === 'login') throw new Error('Tu sesión de eBird ha caducado. Inicia sesión en ebird.org y vuelve a pulsar el marcador.');
      if (r.status !== 'ok') throw new Error('eBird no devolvió la página de especies en la mira (' + (r.http || r.error || r.status) + ').');
    });
    var now = parseTargetsHTML(nowRes.text), year = parseTargetsHTML(yearRes.text);
    var w = seasonWindow();
    state.targets = {
      region: region,
      regionName: now.regionName,
      months: w,
      checklists: now.checklists,
      fetchedAt: new Date().toISOString(),
      species: scoreTargets(now, year)
    };
    state.targetsShown = 24;
    if (!save(TARGETS_KEY, state.targets)) showStatus('No se pudieron guardar las recomendaciones en este navegador.', 'warn');
    render();
    ensureTaxonomy();
  }

  // Wikipedia summaries (photo + short text), Spanish first, English fallback.
  // Photos come from Wikimedia (mostly Commons) under various licences, so each
  // one also gets its author and licence from the Commons API for attribution.
  var wikiQueue = [], wikiActive = 0;
  var TEXT_LICENSE = 'https://creativecommons.org/licenses/by-sa/4.0/deed.es';
  /** ".../wikipedia/commons/thumb/9/9d/Name.jpg/330px-Name.jpg" → {project: 'commons', name: 'Name.jpg'} */
  function fileFromUrl(u) {
    var m = /\/wikipedia\/([a-z-]+)\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/.exec(u || '');
    return m ? { project: m[1], name: decodeURIComponent(m[2]) } : null;
  }
  function wikiFetch(lang, sci) {
    return fetch('https://' + lang + '.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(sci.replace(/ /g, '_')))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || d.type === 'disambiguation' || !d.extract) return null;
        var img = d.thumbnail && d.thumbnail.source;
        return {
          title: d.title, extract: d.extract, lang: lang, img: img,
          file: fileFromUrl((d.originalimage && d.originalimage.source) || img),
          url: d.content_urls && d.content_urls.desktop && d.content_urls.desktop.page
        };
      });
  }
  function stripTags(html) {
    var div = document.createElement('div');
    div.innerHTML = html || '';
    return div.textContent.replace(/\s+/g, ' ').trim();
  }
  /** Author and licence of a Wikimedia file: {author, license, licenseUrl, page}. */
  function creditFetch(file) {
    var host = file.project === 'commons' ? 'commons.wikimedia.org' : file.project + '.wikipedia.org';
    var title = 'File:' + file.name;
    var page = 'https://' + host + '/wiki/' + encodeURIComponent(title.replace(/ /g, '_')).replace('%3A', ':');
    return fetch('https://' + host + '/w/api.php?action=query&format=json&origin=*&prop=imageinfo&iiprop=extmetadata' +
        '&iiextmetadatafilter=Artist|Credit|LicenseShortName|LicenseUrl&titles=' + encodeURIComponent(title))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        var pages = d && d.query && d.query.pages, info = null;
        for (var k in pages) info = pages[k].imageinfo && pages[k].imageinfo[0];
        var m = (info && info.extmetadata) || {};
        var val = function (k) { return m[k] ? stripTags(m[k].value) : ''; };
        return { author: val('Artist') || val('Credit'), license: val('LicenseShortName'), licenseUrl: m.LicenseUrl ? m.LicenseUrl.value : '', page: page };
      })
      .catch(function () { return { author: '', license: '', licenseUrl: '', page: page }; });
  }
  function needsWiki(sci) {
    var w = state.wiki[sci];
    // Entries cached before credits existed have no `file`: fetch them again.
    return !(sci in state.wiki) || !!(w && w.img && (w.file === undefined || (w.file && w.credit === undefined)));
  }
  function queueWiki(sci) {
    if (!sci || !needsWiki(sci) || wikiQueue.indexOf(sci) !== -1) return;
    wikiQueue.push(sci);
    pumpWiki();
  }
  function pumpWiki() {
    while (wikiActive < 4 && wikiQueue.length) {
      var sci = wikiQueue.shift();
      wikiActive++;
      (function (sci) {
        var cached = state.wiki[sci];
        var summary = cached && cached.file !== undefined ? Promise.resolve(cached)
          : wikiFetch('es', sci).then(function (d) { return d || wikiFetch('en', sci); });
        summary
          .then(function (d) {
            if (!d || !d.img || !d.file || d.credit !== undefined) return d;
            return creditFetch(d.file).then(function (c) { d.credit = c; return d; });
          })
          .catch(function () { return null; })
          .then(function (d) {
            wikiActive--;
            state.wiki[sci] = d || 0;
            save(WIKI_KEY, state.wiki);
            fillWiki(sci);
            pumpWiki();
          });
      })(sci);
    }
  }
  /** "Foto: Adrian198cm · Public domain" (plain text, for tooltips). */
  function creditText(w) {
    var c = w && w.credit;
    if (!c) return 'Foto: Wikimedia';
    return 'Foto: ' + (c.author || 'autor en Wikimedia') + (c.license ? ' · ' + c.license : '') + ' (Wikimedia)';
  }
  /** Photo linked to its Wikimedia file page, with the credit as tooltip. */
  function photoHtml(w) {
    var href = (w.credit && w.credit.page) || w.url || '#';
    return '<a class="photo-link" href="' + esc(href) + '" target="_blank" rel="noopener" title="' + esc(creditText(w)) + '">' +
      '<img loading="lazy" alt="" src="' + esc(w.img) + '"></a>';
  }
  /** Full credit line for the "Más" section: photo author + licence, and Wikipedia text licence. */
  function creditHtml(w) {
    if (!w) return '';
    var parts = [];
    if (w.img) {
      var c = w.credit || {};
      parts.push('Foto: ' + esc(c.author || 'autor en Wikimedia') +
        (c.license ? ' · ' + (c.licenseUrl ? '<a href="' + esc(c.licenseUrl) + '" target="_blank" rel="noopener">' + esc(c.license) + '</a>' : esc(c.license)) : '') +
        ' · <a href="' + esc(c.page || w.url || '#') + '" target="_blank" rel="noopener">Wikimedia</a>');
    }
    if (w.extract) {
      parts.push('Texto: <a href="' + esc(w.url || '#') + '" target="_blank" rel="noopener">Wikipedia</a> · ' +
        '<a href="' + TEXT_LICENSE + '" target="_blank" rel="noopener">CC BY-SA 4.0</a>');
    }
    return parts.join('<br>');
  }
  function fillWiki(sci) {
    var d = state.wiki[sci];
    if (d && d.img) document.querySelectorAll('[data-thumb="' + CSS.escape(sci) + '"]').forEach(function (th) {
      th.innerHTML = photoHtml(d);
      th.classList.remove('empty');
    });
    if (d && d.img) document.querySelectorAll('.sp[data-sci="' + CSS.escape(sci) + '"] .thumb').forEach(function (th) {
      th.innerHTML = photoHtml(d);
      th.classList.remove('empty');
    });
    document.querySelectorAll('.bird[data-sci="' + CSS.escape(sci) + '"]').forEach(function (card) {
      var photo = card.querySelector('.bird-photo');
      if (d && d.img) {
        photo.innerHTML = photoHtml(d);
        photo.classList.remove('empty');
      }
      var ex = card.querySelector('.bird-extract');
      ex.textContent = d ? d.extract : '';
      var cr = card.querySelector('.photo-credit');
      if (cr) cr.innerHTML = creditHtml(d);
      var wl = card.querySelector('.wiki-link');
      if (d && d.url) { wl.href = d.url; wl.hidden = false; }
    });
  }

  function fmtPct(n) {
    return n.toLocaleString('es-ES', { maximumFractionDigits: n < 10 ? 1 : 0 }) + ' %';
  }
  function monthsLabel(w) {
    return w[0] === w[1] ? MONTHS_ES_SHORT[w[0] - 1] : MONTHS_ES_SHORT[w[0] - 1] + '–' + MONTHS_ES_SHORT[w[1] - 1];
  }

  // ---------------------------------------------------------------- recent sightings (all provinces)
  /**
   * Load grid.json from the daily job. A cached copy is reused only if it is
   * today's (UTC) data; otherwise it is re-checked every 15 minutes, so a new
   * daily file shows up soon after the job publishes it.
   */
  function loadAll(force) {
    var c = state.all, age = c ? Date.now() - new Date(c.fetchedAt) : Infinity;
    var today = new Date().toISOString().slice(0, 10);
    if (!force && c && (age < 15 * 60e3 || (c.updated === today && age < 6 * 3600e3))) return Promise.resolve();
    return fetch(RECENT_BASE + 'grid.json')
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        d.fetchedAt = new Date().toISOString();
        state.all = d;
        save(RECENT_KEY, d);
        render();
        ensureTaxonomy();
      })
      .catch(function () { /* recommendations still work from Targets alone */ });
  }
  /** Monthly frequency per province for the current month (cached for 12 h). */
  function loadSeason(force) {
    var month = new Date().getMonth() + 1, c = state.season;
    if (!force && c && c.month === month && Date.now() - new Date(c.fetchedAt) < 12 * 3600e3) return Promise.resolve();
    return fetch(RECENT_BASE + 'seasonal-' + (month < 10 ? '0' : '') + month + '.json')
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        d.fetchedAt = new Date().toISOString();
        state.season = d;
        save(SEASON_KEY, d);
        render();
        ensureTaxonomy();
      })
      .catch(function () { /* not published yet: the score uses the grid only */ });
  }
  function boxContains(b, lat, lng) {
    return b && lat >= b.minY && lat <= b.maxY && lng >= b.minX && lng <= b.maxX;
  }
  function km(dLat, dLng, lat) {
    return Math.sqrt(Math.pow(dLat * 111.2, 2) + Math.pow(dLng * 111.2 * Math.cos(lat * Math.PI / 180), 2));
  }
  /** Province whose bounding box contains the point (smallest box if several). */
  function regionForPoint(regions, lat, lng) {
    var best = null, bestArea = Infinity;
    regions.forEach(function (r) {
      var b = r.bounds;
      if (!boxContains(b, lat, lng)) return;
      var area = (b.maxX - b.minX) * (b.maxY - b.minY);
      if (area < bestArea) { best = r; bestArea = area; }
    });
    return best;
  }
  /**
   * Where distances are measured from: the user's location if they shared it,
   * otherwise the centre of the chosen zone (a province, or all provinces whose
   * code starts with it, e.g. ES-AN).
   */
  function originPoint() {
    if (state.origin) return { lat: state.origin.lat, lng: state.origin.lng, label: 'tu ubicación' };
    if (!state.all) return null;
    var zone = targetRegion(), box = null;
    state.all.regions.forEach(function (r) {
      if (!r.bounds || (r.code !== zone && r.code.indexOf(zone + '-') !== 0)) return;
      box = box ? {
        minX: Math.min(box.minX, r.bounds.minX), maxX: Math.max(box.maxX, r.bounds.maxX),
        minY: Math.min(box.minY, r.bounds.minY), maxY: Math.max(box.maxY, r.bounds.maxY)
      } : Object.assign({}, r.bounds);
    });
    if (!box) return null;
    return { lat: (box.minY + box.maxY) / 2, lng: (box.minX + box.maxX) / 2, label: 'el centro de ' + zone };
  }
  function locate() {
    if (!navigator.geolocation) { showStatus('Tu navegador no permite obtener la ubicación.', 'error'); return; }
    showStatus('Buscando tu ubicación…', 'info');
    navigator.geolocation.getCurrentPosition(function (pos) {
      // Rounded (~1 km) and kept only in this browser.
      state.origin = { lat: Math.round(pos.coords.latitude * 100) / 100, lng: Math.round(pos.coords.longitude * 100) / 100 };
      save(ORIGIN_KEY, state.origin);
      loadAll(false).then(function () {
        var reg = state.all && regionForPoint(state.all.regions, state.origin.lat, state.origin.lng);
        if (reg) {
          $('target-region').value = reg.code;
          setPref('targetRegion', reg.code);
          showStatus('Ubicación guardada en este navegador (' + reg.name + ').', 'ok');
          if (bridgeOpen()) fetchTargetsViaBridge(reg.code);
        } else {
          showStatus('Ubicación guardada. De momento solo hay datos recientes de España.', 'warn');
          render();
        }
      });
    }, function (err) {
      showStatus(err.code === 1 ? 'Has denegado el acceso a la ubicación.' : 'No se pudo obtener tu ubicación.', 'error');
    }, { maximumAge: 3600e3, timeout: 15000 });
  }

  /** Scientific names already in the life list (countable species). */
  function lifeSciSet() {
    var set = {};
    if (state.data) state.data.species.forEach(function (s) { if (s.countable) set[s.sci] = 1; });
    return set;
  }
  /**
   * Rank the species you still need by the best place to go for each. Two signals:
   *
   * Recent grid (grid.json, last 30 days, ~10 km cells):
   *   ease(cell)  = locations / (locations + 20) × recency(days since latest), counting the
   *                 cell and its 8 neighbours (~30 × 30 km) to smooth out small cells
   *   grid        = max over cells of ease × e^(−km to cell / travel radius)
   * Season (seasonal-MM.json, this calendar month over the last 2 years, per province):
   *   f(province) = share of the month's days with reports in the province
   *   season      = max over provinces of f × e^(−km to province centre / travel radius)
   *
   *   score = 0.6 × grid + 0.4 × season (or whichever is available), scaled to 0–100
   *
   * Targets (eBird "Target species", via the bookmarklet) only adds its historical
   * frequency to the card and breaks ties. With neither dataset it falls back to
   * the Targets score.
   */
  /** No penalty for reports up to two weeks old; older ones fade (20 d ≈ 0.55, 30 d ≈ 0.2). */
  function recency(days) {
    return days <= 14 ? 1 : Math.exp(-(days - 14) / 10);
  }
  function recommendations() {
    var G = state.all && state.all.cell ? state.all : null;
    var S = state.season && state.season.month === new Date().getMonth() + 1 ? state.season : null;
    var O = G && originPoint();
    var targets = {};
    if (state.targets) state.targets.species.forEach(function (t) { targets[t.code] = t; });
    if (!O) return { list: state.targets ? state.targets.species.slice() : [], mode: 'targets' };

    // travelKm 0 = "Toda España": distance does not count, only how easy each place is.
    var travel = state.prefs.travelKm == null ? 50 : state.prefs.travelKm, seen = lifeSciSet(), list = [], cell = G.cell;
    var close = function (d) { return travel ? Math.exp(-d / travel) : 1; };
    // Province centres and names, for the seasonal signal.
    var provinces = {};
    G.regions.forEach(function (r) {
      if (!r.bounds) return;
      var lat = (r.bounds.minY + r.bounds.maxY) / 2, lng = (r.bounds.minX + r.bounds.maxX) / 2;
      provinces[r.code] = {
        code: r.code, name: r.name, lat: lat, lng: lng, km: km(lat - O.lat, lng - O.lng, O.lat),
        inside: boxContains(r.bounds, O.lat, O.lng)
      };
    });

    function gridPlaces(code) {
      var entries = G.species[code];
      if (!entries || !entries.length) return null;
      var byKey = {};
      entries.forEach(function (e) { byKey[e[0] + ',' + e[1]] = e; });
      var places = entries.map(function (e) {
        var locs = 0, age = Infinity;
        for (var di = -1; di <= 1; di++) for (var dj = -1; dj <= 1; dj++) {
          var n = byKey[(e[0] + di) + ',' + (e[1] + dj)];
          if (n) { locs += n[2]; age = Math.min(age, n[3]); }
        }
        var lat = (e[0] + 0.5) * cell, lng = (e[1] + 0.5) * cell;
        var d = km(lat - O.lat, lng - O.lng, O.lat);
        var ease = locs / (locs + 20) * recency(age);
        // age: most recent report in the cell or its neighbours (what the ease uses).
        return { key: e[0] + ',' + e[1], lat: lat, lng: lng, km: d, locs: e[2], areaLocs: locs, age: age, ease: ease, value: ease * close(d) };
      });
      // The radius is a hard limit: only places within it count ("Toda España" = no limit).
      if (travel) places = places.filter(function (p) { return p.km <= travel; });
      if (!places.length) return null;
      places.sort(function (a, b) { return b.value - a.value; });
      // Place shown: the nearest one with a report in the last two weeks; failing that,
      // the nearest one at least half as good as the best. The radius decides which
      // species rank high, not a longer trip for a busier or slightly fresher spot.
      var top = places[0];
      var byKm = function (a, b) { return a.km - b.km; };
      var nearer = places.filter(function (p) { return p.age <= 14; }).sort(byKm)[0] ||
        places.filter(function (p) { return p.value >= 0.5 * top.value; }).sort(byKm)[0];
      if (nearer && nearer.km >= top.km) nearer = null;
      if (nearer) places = [nearer].concat(places.filter(function (p) { return p !== nearer; }));
      // Alternatives: the best places at least 20 km away from the ones already chosen.
      var chosen = [places[0]];
      for (var k = 1; k < places.length && chosen.length < 3; k++) {
        var p = places[k];
        if (chosen.every(function (c) { return km(p.lat - c.lat, p.lng - c.lng, p.lat) >= 20; })) chosen.push(p);
      }
      chosen.topValue = top.value; // the species' score uses the best place, whichever is shown
      return chosen;
    }
    function seasonBest(code) {
      var entries = S && S.species[code], best = null;
      if (!entries) return null;
      entries.forEach(function (e) {
        var prov = provinces[S.regions[e[0]]], cov = S.covered[e[0]];
        if (!prov || !cov[0]) return;
        if (travel && !prov.inside && prov.km > travel) return; // province outside the radius
        var f = e[1] / cov[0], fYear = cov[1] ? e[2] / cov[1] : 0;
        var v = f * close(prov.km);
        if (!best || v > best.value) best = { province: prov, f: f, fYear: fYear, ratio: fYear ? f / fYear : 0, value: v };
      });
      return best;
    }

    var codes = {};
    Object.keys(G.species).forEach(function (c) { codes[c] = 1; });
    if (S) Object.keys(S.species).forEach(function (c) { codes[c] = 1; });
    Object.keys(codes).forEach(function (code) {
      var tx = state.taxo[code];
      if (!tx || !tx[0] || seen[tx[0]]) return; // name unknown yet, or already in the life list
      var places = gridPlaces(code), season = seasonBest(code);
      var g = places ? places.topValue : 0, sv = season ? season.value : 0;
      var raw = S ? 0.6 * g + 0.4 * sv : g;
      if (raw <= 0) return;
      var t = targets[code] || {};
      list.push({ code: code, en: t.en || tx[2] || '', fNow: t.fNow, seasonal: t.seasonal, raw: raw, places: places, season: season });
    });
    var max = list.reduce(function (a, it) { return Math.max(a, it.raw); }, 0) || 1;
    list.forEach(function (it) { it.score = Math.max(1, Math.round(100 * it.raw / max)); });
    list.sort(function (a, b) { return b.score - a.score || (b.fNow || 0) - (a.fNow || 0) || b.raw - a.raw; });
    return { list: list, mode: 'places', origin: O, season: S };
  }

  /**
   * Rank places (grid cells, ~10 km) by how many species you still need you could see there.
   *
   *   chance(species) = locations / (locations + 2) × recency(days since latest)
   *                     (1 location → 0.33, 2 → 0.5, 6 → 0.75; reports older than two weeks fade)
   *   expected        = Σ chance over the species you need reported in the cell in the last 30 days
   *   score           = expected × (1 − 0.5 × km / travel radius)   (no distance term for "Toda España")
   *
   * The radius is a hard limit, as for species. Places are picked greedily at least 15 km
   * apart so neighbouring cells don't fill the list with the same trip.
   */
  function placeRecommendations() {
    var G = state.all && state.all.cell ? state.all : null;
    var O = G && originPoint();
    if (!O) return null;
    var travel = state.prefs.travelKm == null ? 50 : state.prefs.travelKm, seen = lifeSciSet(), cell = G.cell;
    var cells = {};
    Object.keys(G.species).forEach(function (code) {
      var tx = state.taxo[code];
      if (!tx || !tx[0] || seen[tx[0]]) return;
      G.species[code].forEach(function (e) {
        var key = e[0] + ',' + e[1], c = cells[key];
        if (!c) {
          var lat = (e[0] + 0.5) * cell, lng = (e[1] + 0.5) * cell;
          c = cells[key] = { key: key, lat: lat, lng: lng, km: km(lat - O.lat, lng - O.lng, O.lat), species: [], expected: 0 };
          if (travel && c.km > travel) c.out = true;
        }
        if (c.out) return;
        var chance = e[2] / (e[2] + 2) * recency(e[3]);
        c.species.push({ code: code, locs: e[2], age: e[3], chance: chance });
        c.expected += chance;
      });
    });
    var list = Object.keys(cells).map(function (k) { return cells[k]; }).filter(function (c) { return !c.out && c.species.length; });
    list.forEach(function (c) {
      c.value = c.expected * (travel ? 1 - 0.5 * Math.min(1, c.km / travel) : 1);
      c.species.sort(function (a, b) { return b.chance - a.chance || a.age - b.age; });
    });
    list.sort(function (a, b) { return b.value - a.value; });
    var chosen = [];
    list.forEach(function (p) {
      if (chosen.every(function (c) { return km(p.lat - c.lat, p.lng - c.lng, p.lat) >= 15; })) chosen.push(p);
    });
    var max = chosen.length ? chosen[0].value : 1;
    chosen.forEach(function (p) { p.score = Math.max(1, Math.round(100 * p.value / max)); });
    return { list: chosen, origin: O };
  }

  function fmtKm(d) {
    return d < 3 ? 'muy cerca' : 'a ' + (d < 10 ? d.toFixed(0) : Math.round(d / 5) * 5) + ' km';
  }
  /**
   * eBird hotspot names nest with "--": "Caleta de Velez--Puerto" → "Caleta de Velez – Puerto".
   * Keep the last two levels: the last one alone ("Puerto", "Pueblo", "Embalse") is often meaningless.
   */
  function shortSpot(name) {
    var parts = String(name).split(/\s*(?:--|—)\s*/).filter(Boolean);
    return parts.slice(-2).join(' – ') || String(name);
  }
  function spotLink(spot) {
    return '<a href="https://ebird.org/hotspot/' + encodeURIComponent(spot[1]) + '" target="_blank" rel="noopener" title="' +
      esc(spot[0]) + '">' + esc(shortSpot(spot[0])) + '</a>';
  }
  function fmtAge(days) {
    return days <= 0 ? 'hoy' : days === 1 ? 'ayer' : 'hace ' + days + ' días';
  }
  /** "a 15 km, cerca de <hotspot>" — the label is the cell's most-reported public hotspot. */
  function placeName(p, link) {
    var label = state.all.cells && state.all.cells[p.key];
    var where = fmtKm(p.km);
    if (!label) return where;
    return where + ', ' + (link ? spotLink(label) : esc(shortSpot(label[0])));
  }
  /** Plain-language label for the 0–100 score (shown instead of the number). */
  function easeLabel(score) {
    return score >= 70 ? ['Muy fácil', 'easy'] : score >= 40 ? ['Fácil', 'medium'] : ['Posible', 'hard'];
  }

  /**
   * Species card: only what is needed to decide (photo, name, how easy, where
   * to go). Everything else lives in the "Más" disclosure.
   */
  function birdCard(t) {
    var tx = state.taxo[t.code] || [];
    var sci = tx[0] || '', es = tx[1] || '', en = t.en || tx[2] || '';
    var name = (state.prefs.esNames && es) || en || es || t.code;
    var month = MONTHS_ES_LONG[new Date().getMonth()];
    var bestReg = t.places && state.all.regions && regionForPoint(state.all.regions, t.places[0].lat, t.places[0].lng);
    var region = bestReg ? bestReg.code : t.season ? t.season.province.code : targetRegion();
    var seasonal = (t.season && t.season.ratio >= 1.5 && t.season.f >= 0.05) || t.seasonal >= 1.5;
    var label = easeLabel(t.score);
    var w = state.wiki[sci];
    var photo = w && w.img
      ? '<div class="bird-photo">' + photoHtml(w) + '</div>'
      : '<div class="bird-photo empty"><span>🐦</span></div>';

    // The one line that matters: where to go.
    var where;
    if (t.places) {
      var best = t.places[0], spot = state.all.cells && state.all.cells[best.key];
      where = '📍 ' + (spot ? spotLink(spot) + ' · ' : '') + fmtKm(best.km) + ' · vista ' + fmtAge(best.age);
    } else if (t.season) {
      where = '📅 Suele verse en ' + esc(t.season.province.name) + ' en ' + month;
    } else if (t.fNow != null) {
      where = '📅 En el ' + fmtPct(t.fNow) + ' de las listas de tu zona en esta época';
    } else {
      where = '';
    }

    // Details, hidden until asked for.
    var more = [];
    if (sci) more.push('<i>' + esc(sci) + '</i>' + (en && name !== en ? ' · ' + esc(en) : '') + (tx[3] ? ' · ' + esc(tx[3]) : ''));
    if (t.places) {
      var b0 = t.places[0];
      more.push('Zona recomendada: ' + b0.locs + (b0.locs === 1 ? ' lugar' : ' lugares') + ' con citas en los últimos 30 días' +
        (b0.areaLocs > b0.locs ? ' (' + b0.areaLocs + ' contando los alrededores)' : '') + '.');
      var others = t.places.slice(1, 3).filter(function (p) { return p.value > b0.value * 0.25; });
      if (others.length) more.push('Otras opciones: ' + others.map(function (p) { return placeName(p, true); }).join(' · ') + '.');
    }
    if (t.season) {
      more.push('En ' + esc(t.season.province.name) + ' se cita el ' + fmtPct(100 * t.season.f) + ' de los días de ' + month +
        ' (últimos ' + state.season.years + ' años).');
    }
    if (t.fNow != null && state.targets) {
      more.push('«Especies en la mira» de eBird: en el ' + fmtPct(t.fNow) + ' de las listas de tu zona en ' + monthsLabel(state.targets.months) + '.');
    }

    return '<article class="bird card" data-sci="' + esc(sci) + '">' + photo +
      '<div class="bird-body">' +
        '<div class="bird-top"><h3>' + esc(name) + '</h3>' +
          '<span class="chip ' + label[1] + '" title="Puntuación ' + t.score + ' de 100">' + label[0] + '</span></div>' +
        (seasonal ? '<div><span class="badge season">De temporada</span></div>' : '') +
        (where ? '<div class="bird-where">' + where + '</div>' : '') +
        '<div class="bird-foot">' +
        '<a class="ebird-link" href="https://ebird.org/species/' + encodeURIComponent(t.code) + '/' + encodeURIComponent(region) +
          '" target="_blank" rel="noopener">Ficha en eBird ↗</a>' +
        '<details class="bird-more"><summary>Más</summary>' +
          more.map(function (m) { return '<p>' + m + '</p>'; }).join('') +
          '<p class="bird-extract">' + (w ? esc(w.extract) : '') + '</p>' +
          '<p class="photo-credit">' + creditHtml(w) + '</p>' +
          '<p class="bird-links">' +
            '<a href="https://ebird.org/map/' + encodeURIComponent(t.code) + '" target="_blank" rel="noopener">Mapa</a>' +
            '<a class="wiki-link" href="' + (w && w.url ? esc(w.url) : '#') + '" target="_blank" rel="noopener"' + (w && w.url ? '' : ' hidden') + '>Wikipedia</a>' +
          '</p>' +
        '</details></div>' +
      '</div></article>';
  }

  function renderTargets() {
    var input = $('target-region');
    if (document.activeElement !== input) input.value = targetRegion();
    var codes = {};
    if (state.data) state.data.species.forEach(function (s) { if (s.region) { codes[s.region] = 1; codes[s.country] = 1; } });
    $('region-codes').innerHTML = Object.keys(codes).sort().map(function (c) { return '<option value="' + esc(c) + '">'; }).join('');

    $('travel').value = String(state.prefs.travelKm == null ? 50 : state.prefs.travelKm);
    var byPlace = state.prefs.targetsBy === 'place';
    document.querySelectorAll('[data-by]').forEach(function (b) { b.setAttribute('aria-pressed', String((b.dataset.by === 'place') === byPlace)); });
    $('how-species').hidden = byPlace;
    $('how-places').hidden = !byPlace;
    if (byPlace) { renderPlaces(); return; }
    var t = state.targets, rec = recommendations();
    if (!rec.list.length) {
      var why = !state.all
        ? 'Los avistamientos recientes todavía no están disponibles (se actualizan una vez al día). Mientras tanto, pulsa el marcador en ebird.org para traer las especies en la mira de tu zona.'
        : taxoLoading
          ? 'Preparando la lista (descargando los nombres de las especies)…'
          : rec.mode !== 'places'
            ? 'Usa tu ubicación o escribe una zona de España (p. ej. ES-AN-GD) para ver qué especies te faltan cerca.'
            : 'No hay especies que te falten con estos datos. ¡Enhorabuena!';
      $('targets-meta').textContent = '';
      $('targets').innerHTML = '<p class="muted">' + esc(why) + '</p>';
      $('targets-more').hidden = true;
      return;
    }
    var meta = nf(rec.list.length) + ' especies que te faltan ' +
      (rec.mode === 'places' ? (state.origin ? 'cerca de ti' : 'cerca de ' + targetRegion()) : 'en tu zona');
    var updated = rec.mode === 'places' ? state.all.updated : t && t.fetchedAt && t.fetchedAt.slice(0, 10);
    if (updated) meta += ' · datos de eBird del ' + fmtDate(updated);
    $('targets-meta').textContent = meta;
    var shown = rec.list.slice(0, state.targetsShown);
    $('targets').innerHTML = shown.length
      ? shown.map(birdCard).join('')
      : '<p class="muted">No hay especies que te falten con estos datos. ¡Enhorabuena!</p>';
    $('targets-more').hidden = rec.list.length <= state.targetsShown;
    shown.forEach(function (s) { var tx = state.taxo[s.code]; if (tx && tx[0]) queueWiki(tx[0]); });
  }

  function speciesName(code) {
    var tx = state.taxo[code] || [];
    return (state.prefs.esNames && tx[1]) || tx[2] || tx[1] || code;
  }
  function placeLabel(score) {
    return score >= 70 ? ['Muy buena', 'easy'] : score >= 40 ? ['Buena', 'medium'] : ['Posible', 'hard'];
  }
  /** Nearest labelled cell (public hotspot) within 20 km of a place, or null. */
  function nearestSpot(p) {
    var best = null, bestKm = 20, cell = state.all.cell;
    Object.keys(state.all.cells || {}).forEach(function (k) {
      var ij = k.split(','), lat = (+ij[0] + 0.5) * cell, lng = (+ij[1] + 0.5) * cell;
      var d = km(lat - p.lat, lng - p.lng, p.lat);
      if (d < bestKm) { bestKm = d; best = state.all.cells[k]; }
    });
    return best;
  }
  /** Place card: photos of the easiest species, how many you need, distance; the full list on click. */
  function placeCard(p) {
    var spot = state.all.cells && state.all.cells[p.key];
    // Title: the cell's most-reported public hotspot, linked to its eBird page.
    // Cells with only personal locations have no hotspot: name them after the nearest one.
    var near = !spot && nearestSpot(p);
    var title = spot ? spotLink(spot) + ' <span class="ext">↗</span>'
      : near ? 'Cerca de ' + spotLink(near) + ' <span class="ext">↗</span>'
        : (function (r) { return r ? 'Zona de ' + esc(r.name) : 'Zona sin hotspots'; })(regionForPoint(state.all.regions || [], p.lat, p.lng));
    var label = placeLabel(p.score), n = p.species.length;
    var thumb = function (code) {
      var sci = (state.taxo[code] || [])[0] || '', w = state.wiki[sci];
      return '<div class="thumb' + (w && w.img ? '' : ' empty') + '" data-thumb="' + esc(sci) + '">' +
        (w && w.img ? photoHtml(w) : '<span>🐦</span>') + '</div>';
    };
    var mosaic = p.species.slice(0, 4).map(function (s) { return thumb(s.code); }).join('');
    var easiest = p.species.slice(0, 3).map(function (s) { return esc(speciesName(s.code)); }).join(', ');
    var items = p.species.map(function (s) {
      var sci = (state.taxo[s.code] || [])[0] || '';
      return '<li class="pl-sp" data-sci="' + esc(sci) + '">' + thumb(s.code) +
        '<div><div class="pl-name">' + esc(speciesName(s.code)) + '</div>' +
        '<div class="muted small">vista ' + fmtAge(s.age) + ' · ' + s.locs + (s.locs === 1 ? ' lugar' : ' lugares') + '</div></div>' +
        '<a href="https://ebird.org/species/' + encodeURIComponent(s.code) + '" target="_blank" rel="noopener">eBird ↗</a></li>';
    }).join('');
    var map = 'https://www.openstreetmap.org/?mlat=' + p.lat.toFixed(2) + '&mlon=' + p.lng.toFixed(2) + '#map=12/' +
      p.lat.toFixed(2) + '/' + p.lng.toFixed(2);
    return '<article class="place card" data-key="' + esc(p.key) + '">' +
      '<div class="place-mosaic n' + Math.min(4, n) + '">' + mosaic + '</div>' +
      '<div class="bird-body">' +
        '<div class="bird-top"><h3>' + title + '</h3>' +
          '<span class="chip ' + label[1] + '" title="Puntuación ' + p.score + ' de 100">' + label[0] + '</span></div>' +
        '<div class="place-count"><strong>' + n + '</strong> ' + (n === 1 ? 'especie que te falta' : 'especies que te faltan') +
          ' · ' + fmtKm(p.km) + '</div>' +
        '<div class="muted small">Las más fáciles: ' + easiest + '.</div>' +
        '<div class="bird-foot">' +
          '<details class="bird-more place-species"><summary>Ver ' + (n === 1 ? 'la especie' : 'las ' + n + ' especies') + '</summary>' +
            '<ol class="pl-list">' + items + '</ol>' +
            '<p class="bird-links"><a href="' + map + '" target="_blank" rel="noopener">Ver la zona en el mapa</a></p>' +
          '</details></div>' +
      '</div></article>';
  }
  function renderPlaces() {
    var rec = placeRecommendations();
    if (!rec || !rec.list.length) {
      var why = !state.all
        ? 'Los avistamientos recientes todavía no están disponibles (se actualizan una vez al día).'
        : taxoLoading
          ? 'Preparando la lista (descargando los nombres de las especies)…'
          : !rec
            ? 'Usa tu ubicación o escribe una zona de España (p. ej. ES-AN-GD) para ver los mejores sitios cerca.'
            : 'No hay sitios con especies que te falten a esta distancia. Prueba a ampliarla.';
      $('targets-meta').textContent = '';
      $('targets').innerHTML = '<p class="muted">' + esc(why) + '</p>';
      $('targets-more').hidden = true;
      return;
    }
    $('targets-meta').textContent = nf(rec.list.length) + (rec.list.length === 1 ? ' sitio' : ' sitios') + ' con especies que te faltan ' +
      (state.origin ? 'cerca de ti' : 'cerca de ' + targetRegion()) + ' · datos de eBird del ' + fmtDate(state.all.updated);
    var shown = rec.list.slice(0, state.targetsShown);
    $('targets').innerHTML = shown.map(placeCard).join('');
    $('targets-more').hidden = rec.list.length <= state.targetsShown;
    shown.forEach(function (p) {
      p.species.slice(0, 4).forEach(function (s) { var tx = state.taxo[s.code]; if (tx && tx[0]) queueWiki(tx[0]); });
    });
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

  // ---------------------------------------------------------------- species groups
  var groupsLoading = false;
  /** Merlin species groups, cached for 30 days. */
  function loadGroups() {
    var c = load(GROUPS_KEY);
    if (c && Date.now() - new Date(c.fetchedAt) < 30 * 86400e3) { state.groups = c.groups; return; }
    if (groupsLoading) return;
    groupsLoading = true;
    fetch(GROUPS_URL)
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (groups) {
        state.groups = groups;
        save(GROUPS_KEY, { fetchedAt: new Date().toISOString(), groups: groups });
        render();
      })
      .catch(function () { showStatus('No se pudieron cargar los grupos de especies de eBird.', 'warn'); })
      .then(function () { groupsLoading = false; });
  }
  /** The Merlin group whose taxon-order range contains this species. */
  function groupOf(s) {
    var gs = state.groups || [];
    for (var i = 0; i < gs.length; i++) {
      var b = gs[i].taxonOrderBounds || [];
      for (var j = 0; j < b.length; j++) {
        if (s.taxonOrder >= b[j][0] && s.taxonOrder <= b[j][1]) return gs[i];
      }
    }
    return null;
  }
  /** Species list grouped by kind of bird (Merlin groups, in Merlin's order). */
  function groupedList(items) {
    var byName = {}, order = [];
    items.forEach(function (s) {
      var g = groupOf(s), key = g ? g.groupName : 'Otras';
      if (!byName[key]) { byName[key] = { name: key, order: g ? g.groupOrder : 1e9, items: [] }; order.push(byName[key]); }
      byName[key].items.push(s);
    });
    order.sort(function (a, b) { return a.order - b.order; });
    return order.map(function (g) {
      return '<li class="group"><details open><summary><span class="group-name">' + esc(g.name) + '</span>' +
        '<span class="group-count">' + g.items.length + '</span></summary>' +
        '<ol class="species">' + g.items.map(speciesItem).join('') + '</ol></details></li>';
    }).join('');
  }

  // Life-list photos are fetched from Wikipedia only when the row scrolls into view.
  var thumbObserver = null;
  function observeThumbs() {
    var rows = [].filter.call(document.querySelectorAll('#species .sp[data-sci] .thumb'), function (th) {
      return needsWiki(th.parentNode.getAttribute('data-sci'));
    });
    if (!('IntersectionObserver' in window)) {
      rows.forEach(function (th) { queueWiki(th.parentNode.getAttribute('data-sci')); });
      return;
    }
    if (thumbObserver) thumbObserver.disconnect();
    thumbObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        thumbObserver.unobserve(e.target);
        queueWiki(e.target.parentNode.getAttribute('data-sci'));
      });
    }, { rootMargin: '300px' });
    rows.forEach(function (th) { thumbObserver.observe(th); });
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
    var w = state.wiki[s.sci], code = state.codes[s.sci];
    var thumb = w && w.img
      ? '<div class="thumb">' + photoHtml(w) + '</div>'
      : '<div class="thumb empty"><span>🐦</span></div>';
    var ebird = code
      ? ' · <a class="sp-ebird" href="https://ebird.org/species/' + encodeURIComponent(code) + '" target="_blank" rel="noopener">eBird ↗</a>'
      : '';
    return '<li class="sp" data-sci="' + esc(s.sci) + '">' +
      '<span class="no" title="Especie nº ' + (s.lifeNo || '') + ' de tu lista">' + (s.lifeNo ? s.lifeNo : '–') + '</span>' +
      thumb +
      '<div class="sp-main">' +
        '<div class="sp-name">' + esc(name) + ' ' + badges + '</div>' +
        '<div class="sp-sci"><i>' + esc(s.sci) + '</i>' + (name !== s.common ? ' · ' + esc(s.common) : '') + ebird + '</div>' +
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
    $('grouped').checked = state.prefs.grouped;
    renderRegions();

    var list = baseList();
    var tabs = document.querySelectorAll('[role=tab]');
    tabs.forEach(function (t) { t.setAttribute('aria-selected', String(t.dataset.view === state.prefs.view)); });
    $('view-list').hidden = state.prefs.view !== 'list';
    $('view-timeline').hidden = state.prefs.view !== 'timeline';
    $('view-targets').hidden = state.prefs.view !== 'targets';
    $('list-controls').hidden = state.prefs.view === 'targets';

    if (state.prefs.view === 'targets') {
      renderTargets();
    } else if (state.prefs.view === 'list') {
      var items = sorted(list);
      $('count-line').textContent = nf(items.length) + (items.length === 1 ? ' especie' : ' especies') +
        (state.prefs.region || state.query.trim() ? ' con este filtro' : '');
      var grouped = state.prefs.grouped && state.groups;
      if (state.prefs.grouped && !state.groups) loadGroups();
      $('species').classList.toggle('grouped', !!grouped);
      $('species').innerHTML = !items.length ? '<li class="muted">Ninguna especie coincide.</li>'
        : grouped ? groupedList(items) : items.map(speciesItem).join('');
      observeThumbs();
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

  // ---------------------------------------------------------------- bookmarklet bridge
  // The bookmarklet (running on ebird.org) fetches allow-listed ebird.org paths
  // with the user's session and posts the responses back. See bookmarklet.js.
  var bridge = { opener: window.opener, batch: 0, pending: {} };
  function bridgeOpen() {
    try { return !!bridge.opener && !bridge.opener.closed; } catch (_) { return false; }
  }
  /** Ask the eBird tab for `paths`. `ping` repeats the message until answered. */
  function bridgeRequest(paths, ping) {
    var batch = Date.now() + '-' + (++bridge.batch);
    return new Promise(function (resolve, reject) {
      var msg = { type: ping ? 'ebird-lifelist:ready' : 'ebird-lifelist:request', batch: batch, paths: paths };
      var tries = 0, timer;
      // The request holds no data, so any target origin is fine; the
      // bookmarklet checks that it comes from this app's origin and window.
      function send() {
        tries++;
        try { bridge.opener.postMessage(msg, '*'); } catch (_) { /* opener gone */ }
        if (tries > 120 || !ping) { clearInterval(timer); }
      }
      bridge.pending[batch] = { paths: paths, resolve: function (r) { clearInterval(timer); clearTimeout(to); resolve(r); } };
      var to = setTimeout(function () {
        clearInterval(timer);
        delete bridge.pending[batch];
        reject(new Error('La pestaña de eBird no responde. Vuelve a pulsar el marcador en ebird.org.'));
      }, 90000);
      timer = setInterval(send, 500);
      send();
    });
  }
  function onBridgeMessage(e) {
    if (e.source !== bridge.opener || !trustedOrigin(e.origin) || !e.data) return;
    var d = e.data, p;
    if (d.type === 'ebird-lifelist:response' && (p = bridge.pending[d.batch]) && Array.isArray(d.results)) {
      delete bridge.pending[d.batch];
      p.resolve(d.results);
    } else if (d.type === 'ebird-lifelist:csv' && typeof d.csv === 'string') {
      // Bookmarklet from the first version: it only sends the life list.
      Object.keys(bridge.pending).forEach(function (b) {
        p = bridge.pending[b];
        delete bridge.pending[b];
        p.resolve(p.paths.map(function (path) {
          return path === LIFELIST_PATH ? { path: path, status: 'ok', text: d.csv } : { path: path, status: 'old-bookmarklet' };
        }));
      });
    }
  }
  function resultFor(results, path) {
    return results.filter(function (r) { return r.path === path; })[0];
  }
  function fetchTargetsViaBridge(region) {
    var paths = targetsPaths(region);
    showStatus('Buscando en eBird las especies que te faltan en ' + region + '…', 'info');
    return bridgeRequest(paths, false).then(function (results) {
      handleTargetResults(region, results, paths);
    }, function (err) { showStatus(err.message, 'error'); });
  }
  function handleTargetResults(region, results, paths) {
    var now = resultFor(results, paths[0]), year = resultFor(results, paths[1]);
    if (now && now.status === 'old-bookmarklet') {
      showStatus('Tu marcador es de una versión anterior: vuelve a arrastrarlo desde «Instalar» para ver las recomendaciones.', 'warn');
      return;
    }
    try {
      importTargets(region, now, year);
      showStatus('Recomendaciones actualizadas para ' + (state.targets.regionName || region) + '.', 'ok');
    } catch (err) { showStatus(err.message, 'error'); }
  }

  function connectToBookmarklet() {
    if (!bridge.opener) return;
    window.addEventListener('message', onBridgeMessage);
    // Only talk to the opener when the bookmarklet opened us.
    if (location.hash !== '#from-ebird') return;
    var region = targetRegion();
    var tPaths = region ? targetsPaths(region) : [];
    if (location.hash === '#from-ebird') showStatus('Recibiendo tus datos desde eBird…', 'info');
    bridgeRequest([LIFELIST_PATH].concat(tPaths), true).then(function (results) {
      if (location.hash === '#from-ebird') history.replaceState(null, '', location.pathname + location.search);
      var life = resultFor(results, LIFELIST_PATH);
      try {
        if (!life || life.status !== 'ok') throw new Error(life && life.status === 'login'
          ? 'No has iniciado sesión en eBird.' : 'eBird no devolvió tu lista de vida.');
        importCSV(life.text, 'eBird', 'Lista actualizada desde eBird.');
      } catch (err) { showStatus(err.message, 'error'); return; }
      if (tPaths.length) handleTargetResults(region, results, tPaths);
      else if (targetRegion() && bridgeOpen()) fetchTargetsViaBridge(targetRegion());
    }, function (err) { showStatus(err.message, 'error'); });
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
    $('grouped').addEventListener('change', function () { setPref('grouped', this.checked); });
    $('es-names').addEventListener('change', function () { setPref('esNames', this.checked); ensureTaxonomy(); });
    $('targets-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var region = normalizeRegion($('target-region').value);
      if (!region) { showStatus('Escribe un código de región de eBird (p. ej. ES-AN-GD) o pega el enlace de una búsqueda de ebird.org/targets.', 'error'); return; }
      $('target-region').value = region;
      // A zone typed by hand replaces the shared location as the starting point.
      state.origin = null; remove(ORIGIN_KEY);
      setPref('targetRegion', region);
      if (bridgeOpen()) fetchTargetsViaBridge(region);
      else if (!state.targets || state.targets.region !== region) {
        showStatus('Zona guardada (' + region + '). Para añadir las especies en la mira de eBird, abre ebird.org y pulsa el marcador.', 'info');
      }
    });
    $('locate').addEventListener('click', locate);
    $('travel').addEventListener('change', function () { setPref('travelKm', +this.value); });
    $('targets-more').addEventListener('click', function () { state.targetsShown += 24; render(); });
    document.querySelectorAll('[data-by]').forEach(function (b) {
      b.addEventListener('click', function () { state.targetsShown = 24; setPref('targetsBy', b.dataset.by); });
    });
    // Clicking a place card (outside its links) opens or closes its species list.
    $('targets').addEventListener('click', function (e) {
      var card = e.target.closest('.place');
      if (!card || e.target.closest('a, summary, .pl-list')) return;
      var d = card.querySelector('.place-species');
      d.open = !d.open;
    });
    // Photos of a place's species are fetched only once its list is opened.
    $('targets').addEventListener('toggle', function (e) {
      if (!e.target.classList.contains('place-species') || !e.target.open) return;
      e.target.querySelectorAll('.pl-sp[data-sci]').forEach(function (li) { if (li.dataset.sci) queueWiki(li.dataset.sci); });
    }, true);
    document.querySelectorAll('[role=tab]').forEach(function (t) {
      t.addEventListener('click', function () { setPref('view', t.dataset.view); });
    });
    $('clear').addEventListener('click', function () {
      if (!confirm('¿Borrar la lista guardada en este navegador? (No afecta a eBird.)')) return;
      [STORE_KEY, ES_KEY, TARGETS_KEY, TAXO_KEY, WIKI_KEY, RECENT_KEY, ORIGIN_KEY, SEASON_KEY, CODES_KEY].forEach(remove);
      state.data = null; state.es = {}; state.targets = null; state.taxo = {}; state.wiki = {}; state.all = null; state.origin = null; state.season = null;
      showStatus('Datos borrados de este navegador.', 'ok');
      render();
    });

    var stored = load(STORE_KEY);
    if (stored && stored.species && stored.species.length) state.data = stored;
    render();
    ensureTaxonomy();
    ['ebird-lifelist:recent', 'ebird-lifelist:recent-all'].forEach(remove); // older data formats
    loadAll(false);
    loadSeason(false);
    if (state.prefs.grouped) loadGroups();
    connectToBookmarklet();
  }

  // Exposed for tests in the console.
  window.EbirdLifelist = {
    parseCSV: parseCSV, parseEbirdCSV: parseEbirdCSV, parseDate: parseDate,
    parseTargetsHTML: parseTargetsHTML, scoreTargets: scoreTargets, normalizeRegion: normalizeRegion
  };

  init();
})();
