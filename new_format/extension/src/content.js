/*
 * content.js - runs on an HLTV match page and drives the whole thing.
 *
 * What gets fetched, per thread:
 *   - the HLTV event page      venue for the Setting line, and a name -> flag
 *                              directory used for the next opponent
 *   - a map stats page         only for maps that went to overtime; the match
 *                              page reports OT as a single aggregate, the
 *                              per-half split is in the round history. Fetched
 *                              same-origin from this page; a Cloudflare 403
 *                              ("Just a moment...") drops to the background
 *                              tab, the same fallback Liquipedia already uses.
 *   - HLTV team pages          only when the match page has no role pills;
 *                              HLTV hides `#lineups` the moment a series ends
 *   - the Liquipedia event and team pages
 *
 * Liquipedia has no lookup by HLTV name, so those three pages are located by
 * search (Google, then Brave). Those lookups are the one thing that IS cached -
 * keyed by HLTV URL. Failed lookups have a short cooldown. Clearing a box in
 * the panel and regenerating starts a fresh search. Page contents are always
 * re-read for current rosters and rankings.
 *
 * Two threads from the same page:
 *   Post-Match Thread              finished match, VRS, highlights, "advances to"
 *   Live Match Discussion Thread   upcoming or in progress: streams, veto if it
 *                                  exists, completed maps only, no VRS
 *
 * Two schedule buttons use one match workflow in scheduler.js: PMT alone, or
 * an LMT that updates at veto, start and map completion, followed by a PMT and a closing link.
 * The same watch tab runs both generation pipelines.
 */

function getSettings() { return PMTSettings.read(); }

/* ---------------------------------------------------------- optional reads */

var MISS_TTL_MS = PMTSettings.defaults.missMinutes * 60000;
var lookupSequence = 0;

// One request covers every fallback for that resource, including response
// body reads. A search and the resulting article have separate budgets.
// Keep a local timer even for messages in case the worker never replies.
function optionalReads(opts, settings) {
  var budget = settings.lookupSeconds * 1000;
  var pending = new Map(), timedOut = [], progressTimer;
  function progress() {
    if (!opts.requestId || progressTimer) return;
    progressTimer = setTimeout(function () {
      progressTimer = null;
      chrome.runtime.sendMessage({ type: 'scheduledBuildProgress', jobId: opts.scheduled,
        requestId: opts.requestId, pending: Array.from(pending.values()), timedOut: timedOut.slice() },
      function () { void chrome.runtime.lastError; });
    }, 500);
  }
  async function read(label, work) {
    var controller = new AbortController();
    var op = { lookupId: Date.now().toString(36) + '-' + (++lookupSequence),
      buildId: opts.requestId, deadline: Date.now() + budget };
    var timer;
    pending.set(op.lookupId, label);
    progress();
    var timeout = new Promise(function (_, reject) {
      // Allow the worker to return its more precise timeout stage first.
      timer = setTimeout(function () {
        var err = new Error('timed out waiting for ' + label);
        err.timedOut = true;
        reject(err);
        controller.abort(err);
        chrome.runtime.sendMessage({ type: 'cancelLookup', lookupId: op.lookupId },
          function () { void chrome.runtime.lastError; });
      }, budget + 500);
    });
    try {
      return await Promise.race([work(op, controller.signal), timeout]);
    } catch (e) {
      if (e && e.timedOut) {
        timedOut.push(label + (e.stage ? ' (' + e.stage + ')' : ''));
        PMTLog.warn('optional lookup timed out', { label: label, stage: e.stage, budgetMs: budget });
      }
      throw e;
    } finally {
      clearTimeout(timer);
      pending.delete(op.lookupId);
      progress();
    }
  }
  return { read: read, retry: !!opts.retry, timedOut: timedOut, finish: function () { clearTimeout(progressTimer); } };
}

function askWorker(op, signal, message) {
  signal.throwIfAborted();
  return new Promise(function (resolve, reject) {
    chrome.runtime.sendMessage(Object.assign({}, message, op), function (res) {
      var err = chrome.runtime.lastError;
      if (signal.aborted) return reject(signal.reason);
      if (err || !res) return reject(new Error(err ? err.message : 'no reply from service worker'));
      if (res.timedOut || res.cancelled) {
        return reject(Object.assign(new Error(res.error), { timedOut: res.timedOut, stage: res.stage }));
      }
      resolve(res);
    });
  });
}

// Read HLTV directly first. A challenge or network error gets the remaining
// time in the shared tab. Liquipedia goes through the worker from the start.
function fetchDoc(url, label, reads) {
  return reads.read(label, async function (op, signal) {
    var t0 = Date.now(), tag = label + ' <- ' + url;
    var pageFailed = null;
    if (url.indexOf('https://www.hltv.org/') === 0) {
      try {
        var r = await fetch(url, { credentials: 'include', signal: signal });
        var text = await r.text();
        signal.throwIfAborted();
        var info = { via: 'page', status: r.status, bytes: text.length, ms: Date.now() - t0 };
        var challenge = /just a moment|verify you are human|checking your browser/i.test(text);
        if (r.ok && !challenge) {
          PMTLog.info('fetch ' + tag, info);
          return { doc: parseHtml(text), url: r.url };
        }
        pageFailed = Object.assign(info, { challenge: challenge, intercepted: r.ok,
          excerpt: text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400) });
      } catch (e) {
        signal.throwIfAborted();
        pageFailed = { via: 'page', status: 0, ms: Date.now() - t0, networkError: true, error: String(e.message || e) };
      }
    }
    var res = await askWorker(op, signal, { type: 'fetchText', url: url, viaTab: !!pageFailed });
    var details = {
      via: res.via || 'worker', status: res.status, statusText: res.statusText,
      bytes: res.bytes, ms: res.ms, contentType: res.contentType,
      redirectedTo: res.url !== url ? res.url : undefined,
      error: res.error, headers: res.headers, excerpt: res.excerpt,
      challenge: res.challenge, intercepted: res.intercepted,
      retriedAfter: res.retriedAfter || pageFailed, afterTabFetch: res.afterTabFetch
    };
    if (!res.ok) {
      PMTLog.fail('fetch ' + tag + ' rejected', details);
      throw new Error(res.error || ('HTTP ' + res.status));
    }
    PMTLog.info('fetch ' + tag, details);
    return { doc: parseHtml(res.text), url: res.url };
  });
}

function parseHtml(text) {
  return new DOMParser().parseFromString(text, 'text/html');
}

/* --------------------------------------------------- liquipedia link cache */

function liquipediaCacheKey(kind, hltvUrl, name) {
  return 'lp:' + kind + ':' + (hltvUrl || 'name:' + String(name || '').toLowerCase());
}

function cacheGet(key) {
  return new Promise(function (resolve) {
    chrome.storage.local.get([key], function (v) {
      resolve(chrome.runtime.lastError || !v ? '' : v[key] || '');
    });
  });
}

function cacheSet(key, value) {
  var patch = {};
  patch[key] = value;
  chrome.storage.local.set(patch, function () {
    if (chrome.runtime.lastError) PMTLog.warn('Liquipedia cache write failed', { key: key });
  });
}

function cacheForget(key) {
  return new Promise(function (resolve) {
    chrome.storage.local.remove(key, function () { void chrome.runtime.lastError; resolve(); });
  });
}

// Existing positive entries are URL strings. A rejected page or empty result
// temporarily replaces the entry. Never accept a similarly named roster.
function cacheMiss(kind, hltvUrl, name, reason) {
  if (!MISS_TTL_MS) { cacheForget(liquipediaCacheKey(kind, hltvUrl, name)); return null; }
  cacheSet(liquipediaCacheKey(kind, hltvUrl, name),
    { name: name, retryAt: Date.now() + MISS_TTL_MS, reason: reason });
  return null;
}

function liquipediaUrlFor(kind, hltvUrl, searchName, override, forget, reads, onCooldown) {
  var key = liquipediaCacheKey(kind, hltvUrl, searchName);
  var label = 'liquipedia ' + kind;
  if (override) {
    PMTLog.info(label + ' from panel override', { name: searchName, url: override });
    cacheSet(key, override);
    return Promise.resolve(override);
  }
  var searched = false;
  return reads.read(label + ' search ' + searchName, async function (op, signal) {
    if (forget) await cacheForget(key);
    var hit = forget ? '' : await cacheGet(key);
    signal.throwIfAborted();
    if (typeof hit === 'string' && hit) {
      PMTLog.info(label + ' cache hit', { name: searchName, key: key, url: hit });
      return hit;
    }
    if (!reads.retry && hit && hit.name === searchName && hit.retryAt > Date.now()) {
      PMTLog.info(label + ' search on cooldown', hit);
      if (onCooldown) onCooldown(hit.reason);
      return '';
    }
    if (!searchName) return '';
    PMTLog.info(label + ' cache miss, searching', { name: searchName });
    searched = true;
    var res = await askWorker(op, signal, { type: 'search', kind: kind, name: searchName });
    if (res.url) {
      PMTLog.info(label + ' search hit', { name: searchName, url: res.url, via: res.via, trace: res.trace });
      cacheSet(key, res.url);
    } else {
      PMTLog.warn(label + ' search found nothing',
        { name: searchName, via: res.via, error: res.error, trace: res.trace });
      cacheMiss(kind, hltvUrl, searchName, 'no search result');
    }
    return res.url || '';
  }).catch(function (e) {
    if (searched && e.timedOut) cacheMiss(kind, hltvUrl, searchName, 'search timed out');
    throw e;
  });
}

/* -------------------------------------------------------- hltv extra pages */

// td.location holds "Paris, France" or "Europe (Online)" plus the country flag.
// The same page lists every attending team with its flag, which is how the next
// opponent from the Liquipedia bracket gets one.
function readEventPage(doc) {
  var locTd = doc.querySelector('td.location');
  var setting = null;
  if (locTd) {
    var img = locTd.querySelector('img');
    setting = {
      place: locTd.textContent.replace(/\s+/g, ' ').trim()
        .replace(/\s*\((?:Online|LAN)\)\s*$/i, '').split(',')[0].trim(),
      flag: ((img && img.getAttribute('src') || '').match(/\/flags\/[^/]*\/([A-Za-z_-]+)\./) || [])[1] || ''
    };
    setting.flag = setting.flag.toUpperCase();
  }

  return { setting: setting, directory: readTeamDirectory(doc) };
}

// A flag sitting next to a /team/ link. The old event-page markup had the img
// as the previous sibling; current pages wrap the name, so we also look a few
// ancestors up. The match page itself lists other event teams (related results)
// and is merged in so a 3-team event-page directory is not the only source.
function flagImgNear(el) {
  var prev = el.previousElementSibling;
  if (prev && prev.tagName === 'IMG' && /\/flags\//.test(prev.getAttribute('src') || '')) {
    return prev;
  }
  var n = el.parentElement;
  for (var up = 0; up < 3 && n; up++) {
    var img = n.querySelector('img.flag, img[src*="/flags/"]');
    if (img && /\/flags\//.test(img.getAttribute('src') || '')) return img;
    n = n.parentElement;
  }
  return null;
}

function addDirectoryEntry(directory, name, img, url) {
  name = String(name || '').replace(/\s+/g, ' ').trim();
  if (!name || directory[name] || !img) return;
  var src = img.getAttribute('src') || '';
  var flag = ((src.match(/\/flags\/[^/]*\/([A-Za-z_-]+)\./) || [])[1] || '').toUpperCase();
  if (!flag) return;
  directory[name] = { flag: flag, url: url || '' };
}

function readTeamDirectory(doc) {
  var directory = {};
  Array.prototype.forEach.call(doc.querySelectorAll('a[href*="/team/"]'), function (a) {
    addDirectoryEntry(directory, a.textContent, flagImgNear(a), a.getAttribute('href'));
  });
  // Upcoming/related match boxes list teams as a flag + span.team, with no
  // /team/ link. That is how Falcons (and most of the rest of the event) show
  // up on this match page at all.
  Array.prototype.forEach.call(doc.querySelectorAll('.teamrow'), function (row) {
    var span = row.querySelector('.team');
    var img = row.querySelector('img.flag, img[src*="/flags/"]');
    addDirectoryEntry(directory, span && span.textContent, img, '');
  });
  return directory;
}

function mergeDirectory(a, b) {
  var out = {};
  [a, b].forEach(function (dir) {
    Object.keys(dir || {}).forEach(function (k) {
      if (!out[k]) out[k] = dir[k];
    });
  });
  return out;
}

// Find a team in the HLTV event directory by a name that may carry a different
// org suffix. Returns { name, flag, url } using HLTV's own spelling.
function lookupTeam(directory, name) {
  if (!directory) return null;
  if (Object.hasOwn(directory, name)) return Object.assign({ name: name }, directory[name]);
  var want = normalizeTeamName(name);
  if (!want) return null;
  var names = Object.keys(directory);
  for (var i = 0; i < names.length; i++) {
    if (normalizeTeamName(names[i]) === want) return Object.assign({ name: names[i] }, directory[names[i]]);
  }
  return null;
}

/* ------------------------------------------------------------------- panel */

var panel = null;

function el(tag, cls, text) {
  var n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).catch(function () { return legacyCopy(text); });
  }
  return legacyCopy(text);
}

function legacyCopy(text) {
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;top:-1000px;left:-1000px;';
  document.body.appendChild(ta);
  ta.select();
  var ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  ta.remove();
  return ok ? Promise.resolve() : Promise.reject(new Error('copy failed'));
}

// selftext=true opens old.reddit's text-post tab; the flair rides in the hash so
// it never reaches the server or the posted URL.
function submitUrl(title, subreddit, flair) {
  return 'https://old.reddit.com/r/' + encodeURIComponent(subreddit) +
    '/submit?selftext=true&title=' + encodeURIComponent(title) +
    '#pmt-manual=1&pmt-flair=' + encodeURIComponent(flair || '');
}

function field(parent, id, label, placeholder) {
  parent.appendChild(el('label', 'pmt-label', label));
  var i = el('input', 'pmt-input');
  i.id = id;
  if (placeholder) i.placeholder = placeholder;
  parent.appendChild(i);
  return i;
}

function buildPanel() {
  panel = el('div', 'pmt-panel');

  var head = el('div', 'pmt-head');
  head.appendChild(el('span', 'pmt-title-label', 'Post-Match Thread'));
  var close = el('button', 'pmt-x', '×');
  close.addEventListener('click', function () { panel.classList.remove('pmt-open'); });
  head.appendChild(close);
  panel.appendChild(head);

  field(panel, 'pmt-title', 'Thread title');

  panel.appendChild(el('div', 'pmt-label',
    'Liquipedia pages (found by search, remembered per team - clear one and Regenerate to search for it again)'));
  var lp = el('div', 'pmt-lp');
  ['pmt-lp-event', 'pmt-lp-t1', 'pmt-lp-t2'].forEach(function (id, i) {
    var input = el('input', 'pmt-input');
    input.id = id;
    input.placeholder = ['event', 'team 1', 'team 2'][i] + ' - https://liquipedia.net/counterstrike/…';
    lp.appendChild(input);
  });
  panel.appendChild(lp);
  var manage = el('button', 'pmt-btn', 'Manage team aliases');
  manage.addEventListener('click', function () { chrome.runtime.sendMessage({ type: 'openTeamSettings' }); });
  lp.appendChild(manage);

  panel.appendChild(el('label', 'pmt-label', 'Highlights (one per line: Title | url)'));
  var hl = el('textarea', 'pmt-hl');
  hl.id = 'pmt-hl';
  hl.rows = 3;
  panel.appendChild(hl);

  panel.appendChild(el('label', 'pmt-label', 'Body (markdown)'));
  var body = el('textarea', 'pmt-body');
  body.id = 'pmt-body';
  panel.appendChild(body);

  var row = el('div', 'pmt-row');
  var regen = el('button', 'pmt-btn', 'Regenerate');
  regen.addEventListener('click', function () { generate({ noOpen: true, fromPanel: true }); });
  var copy = el('button', 'pmt-btn pmt-primary', 'Copy body');
  copy.addEventListener('click', function () {
    copyText(document.getElementById('pmt-body').value)
      .then(function () { status('Copied to clipboard.'); })
      .catch(function () { status('Copy failed - select the text and press Ctrl+C.', true); });
  });
  var diag = el('button', 'pmt-btn', 'Copy diagnostics');
  diag.id = 'pmt-diag';
  diag.title = 'Copy this run\'s log - paste it when reporting a problem';
  diag.addEventListener('click', function () {
    copyText(PMTLog.text())
      .then(function () { status('Diagnostics copied - paste them into the bug report.'); })
      .catch(function () { status('Could not copy; the log is also in the devtools console.', true); });
  });
  var open = el('button', 'pmt-btn', 'Open reddit submit');
  open.addEventListener('click', function () {
    getSettings().then(function (s) {
      chrome.runtime.sendMessage({
        type: 'openTab',
        url: submitUrl(document.getElementById('pmt-title').value, s.subreddit, s.flair)
      });
    });
  });
  row.appendChild(regen);
  row.appendChild(copy);
  row.appendChild(open);
  row.appendChild(diag);
  panel.appendChild(row);

  panel.appendChild(el('div', 'pmt-status', ''));
  document.body.appendChild(panel);
  return panel;
}

function status(msg, isError) {
  if (!panel) return;
  var s = panel.querySelector('.pmt-status');
  s.textContent = msg;
  s.className = 'pmt-status' + (isError ? ' pmt-error' : '');
}

// Make the Copy diagnostics button shout when the run logged anything bad, so a
// partial thread is noticed before it is posted rather than after.
function refreshDiagnostics() {
  var btn = document.getElementById('pmt-diag');
  if (!btn) return;
  var c = PMTLog.counts();
  var bad = c.error + c.warn;
  btn.textContent = bad ? 'Copy diagnostics (' + bad + ')' : 'Copy diagnostics';
  btn.className = 'pmt-btn' + (c.error ? ' pmt-alert' : bad ? ' pmt-warn' : '');
}

function parseHighlights(raw) {
  return String(raw || '').split('\n').map(function (line) {
    var i = line.lastIndexOf('|');
    if (i < 0) return null;
    var title = line.slice(0, i).trim();
    var url = line.slice(i + 1).trim();
    return title && /^https?:/.test(url) ? { title: title, url: url } : null;
  }).filter(Boolean);
}

// Liquipedia's event streams are preferred (same as the post-match thread).
// When that table is empty - typical of a small online qualifier - fall back
// to the match page, WORLD feeds first, capped so a 70-caster BLAST list does
// not become the body of the thread.
function pickHltvStreams(list) {
  var src = list || [];
  var world = src.filter(function (s) { return s.flag === 'WORLD'; });
  var rest = src.filter(function (s) { return s.flag !== 'WORLD'; });
  return world.concat(rest).slice(0, 4).map(function (s) {
    return { label: s.label, url: s.url };
  });
}

/*
 * The thread's copy of what it is built from, with gambling brands rewritten
 * or dropped (censor.js): names through the replacement rules, HLTV slugs
 * rewritten, branded Liquipedia links swapped for the page id, branded stream
 * links dropped. A copy, because the originals are still wanted as they are -
 * the panel's Liquipedia boxes and the link cache hold the real addresses.
 * `changed` lists every rewrite, for the run log.
 */
function censorForThread(d, extra) {
  var changed = [];
  var name = function (s) {
    var c = censorName(s);
    if (s && c !== s) changed.push(s + ' -> ' + c);
    return c;
  };
  var url = function (u, id) {
    var c = censorUrl(u, id);
    if (u && c !== u) changed.push(u + ' -> ' + c);
    return c;
  };
  var opponents = function (list) {
    return (list || []).map(function (o) { return Object.assign({}, o, { name: name(o.name) }); });
  };
  var titled = function (list) {
    return list && list.map(function (h) { return Object.assign({}, h, { title: name(h.title) }); });
  };

  var copy = Object.assign({}, d, {
    matchUrl: url(d.matchUrl),
    event: Object.assign({}, d.event, { name: name(d.event.name), url: url(d.event.url) }),
    teams: d.teams.map(function (t) {
      return Object.assign({}, t, { name: name(t.name), url: url(t.url), urlPlain: url(t.urlPlain) });
    }),
    maps: d.maps.map(function (m) { return Object.assign({}, m, { statsUrl: url(m.statsUrl) }); }),
    highlights: titled(d.highlights || []),
    format: Object.assign({}, d.format, {
      stage: name(d.format.stage),
      outcomeSentences: (d.format.outcomeSentences || []).map(name)
    })
  });
  var next = extra.next && Object.assign({}, extra.next, {
    advance: extra.next.advance && Object.assign({}, extra.next.advance, {
      round: name(extra.next.advance.round), opponents: opponents(extra.next.advance.opponents)
    }),
    drop: extra.next.drop && Object.assign({}, extra.next.drop, {
      opponents: opponents(extra.next.drop.opponents)
    })
  });
  return {
    d: copy,
    lp: extra.lp.map(function (t) {
      return t && Object.assign({}, t, { name: name(t.name), url: url(t.url, t.articleId) });
    }),
    lpEventUrl: extra.lpe ? url(extra.lpe.url, liquipediaArticleId(extra.lpe.doc)) : '',
    streams: (extra.streams || []).filter(function (s) {
      if (!isGamblingLink(s.url)) return true;
      changed.push('stream dropped: ' + s.url);
      return false;
    }).map(function (s) { return Object.assign({}, s, { label: name(s.label) }); }),
    next: next,
    highlights: titled(extra.highlights),
    changed: changed
  };
}

/* ---------------------------------------------------------------- generate */

var busy = false;
var lastKind = 'post';

// opts.scheduled: the scheduler's job id. The run is the same, but nothing is
// copied (this is a background tab, the clipboard is not ours to use) and the
// result goes to opts.onDone instead of to a reddit tab opened from here.
async function generate(opts) {
  opts = opts || {};
  var kind = opts.kind || lastKind;
  var done = opts.onDone || function () {};
  lastKind = kind;
  if (busy) return done({ ok: false, error: 'a thread is already being generated in this tab' });
  busy = true;
  if (!panel) buildPanel();
  panel.classList.add('pmt-open');
  var titleLabel = panel.querySelector('.pmt-title-label');
  if (titleLabel) {
    titleLabel.textContent = kind === 'live' ? 'Live Match Discussion Thread'
      : opts.scheduled ? 'Post-Match Thread (scheduled)' : 'Post-Match Thread';
  }
  PMTLog.start(location.href);
  if (opts.scheduled) PMTLog.info('scheduled run', { job: opts.scheduled });
  status('Reading match page…');
  var settings;
  try {
    settings = await getSettings();
    teamRules = PMTTeams.create(settings.teams);
  } catch (e) {
    busy = false;
    status('Could not read settings. ' + e.message, true);
    return done({ ok: false, error: 'Could not read settings. ' + e.message });
  }
  var show = PMTSettings.content(settings, kind);
  var needTeams = show.teams || show.next;
  var needEvent = show.event || show.next || show.streams;
  var needRoles = show.roles && (show.teams || show.lineups || show.stats || show.maps);
  var includeMaps = show.maps && (kind === 'post' || opts.matchOver || settings.liveMaps);
  MISS_TTL_MS = settings.missMinutes * 60000;
  var logos = Object.assign(Object.create(null), settings.logoOverrides);
  teamRules.rows.forEach(function (item) {
    if (!item.logo) return;
    [item.name].concat(item.aliases).forEach(function (name) { logos[name.toLowerCase()] = item.logo; });
  });

  var d;
  try {
    d = scrapeMatch(document, location.href, opts.liveInfo);
  } catch (e) {
    PMTLog.error('scrapeMatch threw', e);
    busy = false;
    PMTLog.save(settings.runLogs);
    status('Could not read the match page: ' + e.message, true);
    return done({ ok: false, error: 'could not read the match page: ' + e.message });
  }
  PMTLog.info('match page parsed', {
    kind: kind,
    live: d.live,
    teams: d.teams.map(function (t) { return t.name + ' (' + t.flag + ') ' + t.score; }),
    event: d.event.name, eventUrl: d.event.url, prize: d.prize, venue: d.format.venue,
    stage: d.format.stage, veto: d.veto.length,
    maps: d.maps.map(function (m) {
      return m.name + ' [' + m.status + ']' +
        (m.status === 'finished' ? ' ' + m.score.join('-') + (m.hasOt ? ' OT' : '') : '');
    }),
    statsAll: !!d.statsAll, vrs: !!d.vrs, hltvStreams: (d.hltvStreams || []).length,
    roles: d.roles, highlights: d.highlights.length,
    lineups: (d.lineups || []).map(function (g) {
      return (g || []).map(function (p) { return p.nick + (p.rating ? ' ' + p.rating : ''); });
    })
  });
  if (!d.teams[0] || !d.teams[0].name) {
    busy = false;
    PMTLog.save(settings.runLogs);
    status('This does not look like a match page.', true);
    return done({ ok: false, error: 'this does not look like a match page' });
  }

  var hlBox = document.getElementById('pmt-hl');
  var highlights = null;
  hlBox.hidden = !show.highlights;
  hlBox.previousElementSibling.hidden = !show.highlights;
  if (show.highlights) {
    if (!hlBox.value && d.highlights.length) {
      hlBox.value = d.highlights.map(function (h) { return h.title + ' | ' + h.url; }).join('\n');
      hlBox.dataset.pristine = hlBox.value;
    }
    // While the box is untouched HLTV's own text is used verbatim; a round-trip
    // through the textarea would normalise away its double and trailing spaces.
    highlights = hlBox.value === hlBox.dataset.pristine ? null : parseHighlights(hlBox.value);
  }

  var overrides = {
    event: document.getElementById('pmt-lp-event').value.trim(),
    t1: document.getElementById('pmt-lp-t1').value.trim(),
    t2: document.getElementById('pmt-lp-t2').value.trim()
  };

  // An empty box only means "forget this one" when the panel had already filled
  // it in - on the first run they are all empty because nothing has run yet.
  var forget = {
    event: !!opts.fromPanel && !overrides.event,
    t1: !!opts.fromPanel && !overrides.t1,
    t2: !!opts.fromPanel && !overrides.t2
  };

  var reads = optionalReads(opts, settings);
  var notes = [], issues = [];
  function issue(type, message) {
    notes.push(message);
    issues.push({ type: type, message: message });
  }
  var result = null;   // what opts.onDone is handed at the end
  var soft = function (label, type) {
    return function (e) {
      PMTLog.error(label, e);
      issue(type || 'onExtra', label + ' (' + (e.message || e) + ')');
      return null;
    };
  };

  status('Fetching event, Liquipedia and overtime details…');

  var eventPage = (show.event || show.next) && d.event.url
    ? fetchDoc(d.event.url, 'hltv event', reads).then(function (r) {
        var ev = readEventPage(r.doc);
        PMTLog.info('hltv event parsed', {
          setting: ev.setting, teamsInDirectory: Object.keys(ev.directory).length
        });
        if (!ev.setting) PMTLog.warn('hltv event page had no td.location - Setting line will be omitted');
        return ev;
      }).catch(soft('HLTV event page'))
    : Promise.resolve(null);

  var lpEvent = !needEvent ? Promise.resolve(null) : liquipediaUrlFor('event', d.event.url, d.event.name, overrides.event, forget.event, reads)
    .then(function (url) {
      if (!url) { issue('onEvent', 'no Liquipedia event page found'); return null; }
      return fetchDoc(url, 'liquipedia event', reads).then(function (r) {
        var kind = liquipediaPageKind(r.doc);
        // an event that resolved to a team page would put that team's streams
        // and a bracket that is not this one into the thread; as with teams,
        // the page has to prove what it is rather than just fail to look wrong
        if (kind !== 'tournament') {
          PMTLog.warn('liquipedia event page is not a tournament page', {
            url: url, kind: kind, title: lpPageTitle(r.doc), categories: pageCategories(r.doc).slice(0, 6)
          });
          issue('onEvent', 'Liquipedia event link was ' + describeKind(kind) +
                     ' (' + (lpPageTitle(r.doc) || url) + '), ignored');
          return cacheMiss('event', d.event.url, d.event.name, 'wrong page type');
        }
        return { url: url, doc: r.doc };
      });
    }).catch(soft('Liquipedia event', 'onEvent'));

  // A pinned URL and a manual correction still have to pass both checks.
  // Cache each spelling independently, and prefer a previous verified hit.
  async function resolveTeam(i) {
    var team = d.teams[i], name = team.name, rule = teamRules.find(name);
    if (!needTeams || (rule && rule.skip)) {
      PMTLog.info('skipped Liquipedia team lookup', { name: name });
      return null;
    }
    var field = i ? 't2' : 't1', panelField = document.getElementById('pmt-lp-' + field);
    var pinned = rule && rule.url;
    var manual = opts.fromPanel && overrides[field] && overrides[field] !== panelField.dataset.lastUrl;
    var forced = manual ? overrides[field] : pinned;
    var names = forced ? [name] : teamRules.names(name);
    var cacheId = team.urlPlain || 'name:' + name.toLowerCase();
    // Editing aliases must immediately bypass any stale failed lookup.
    var custom = rule && teamRules.custom.includes(rule);
    if (custom) cacheId += ':aliases:' + JSON.stringify([rule.name, rule.aliases]);
    var mismatch = '', error = '', rejected = new Map();
    function onCooldown(reason) {
      // A cached mismatch is still a mismatch for intervention rules.
      if (reason === 'team name mismatch') mismatch = 'Previous Liquipedia result did not match ' + name;
    }
    for (var n = 0; n < names.length; n++) {
      var search = names[n], slot = cacheId + (n ? ':alt:' + search : '');
      var url, r;
      try {
        url = pinned && !manual ? pinned :
          await liquipediaUrlFor('team', slot, search, forced, forget[field], reads, onCooldown);
        if (!url) continue;
        if (rejected.has(url)) {
          cacheMiss('team', slot, search, rejected.get(url));
          continue;
        }
        r = await fetchDoc(url, 'liquipedia team ' + name, reads);
      } catch (e) {
        error = 'Liquipedia lookup for ' + search + ' failed (' + (e.message || e) + ')';
        PMTLog.warn(error);
        if (e.timedOut || e.name === 'AbortError') break;
        continue;
      }
      var pageType = liquipediaPageKind(r.doc);
      if (pageType !== 'team') {
        error = 'Liquipedia link for ' + name + ' was ' + describeKind(pageType);
        PMTLog.warn(error, { url: url, page: lpPageTitle(r.doc) });
        rejected.set(url, 'wrong page type');
        if (!pinned || manual) cacheMiss('team', slot, search, 'wrong page type');
        continue;
      }
      var parsed = parseTeamPage(r.doc, url);
      if (!isMatchingTeam(name, parsed.name)) {
        mismatch = 'Liquipedia team mismatch for ' + name + ' (' + parsed.name + '), using HLTV data';
        PMTLog.warn('Liquipedia team name mismatch', { expected: name, found: parsed.name, url: url });
        rejected.set(url, 'team name mismatch');
        if (!pinned || manual) cacheMiss('team', slot, search, 'team name mismatch');
        continue;
      }
      if (!pinned && n) cacheSet(liquipediaCacheKey('team', cacheId, name), url);
      PMTLog.info('liquipedia team parsed ' + name, teamSummary(parsed));
      if (parsed.links.blocked.length) PMTLog.info('filtered team links', { dropped: parsed.links.blocked });
      if (show.teams && !parsed.roster.length) notes.push(name + ' roster empty');
      return parsed;
    }
    issue(mismatch ? 'onMismatch' : 'onTeam', mismatch || error || 'no Liquipedia page for ' + name);
    return null;
  }
  var lpTeams = [0, 1].map(function (i) {
    return resolveTeam(i).catch(soft('Liquipedia ' + d.teams[i].name, 'onTeam'));
  });

  var hltvTeamRoles = Promise.resolve(null);
  if (needRoles && rolesMissing(d.roles)) {
    PMTLog.info('match page has no role pills - fetching HLTV team pages');
    hltvTeamRoles = Promise.all([0, 1].map(function (i) {
      var url = d.teams[i] && d.teams[i].urlPlain;
      if (!url) return Promise.resolve(null);
      return fetchDoc(url, 'hltv team ' + d.teams[i].name, reads).then(function (r) {
        var roles = scrapeRoles(r.doc);
        PMTLog.info('hltv team roles ' + d.teams[i].name, {
          byId: roles.byId, byNick: roles.byNick,
          bodyshots: r.doc.querySelectorAll('.bodyshot-team a[href*="/player/"]').length
        });
        return roles;
      }).catch(soft('HLTV team page ' + d.teams[i].name));
    })).then(function (pair) {
      return mergeRoles(pair[0], pair[1]);
    });
  }

  // Only overtime maps need their stats page read. On a live page, only maps
  // that have actually finished can have overtime.
  var otMaps = d.maps.filter(function (m) {
    return includeMaps && m.hasOt && m.statsUrl && (kind === 'live' ? m.status === 'finished' : m.played);
  });
  PMTLog.info('overtime maps to fetch', otMaps.map(function (m) { return m.name; }));
  var overtimePages = Promise.all(otMaps.map(function (m) {
    return fetchDoc(m.statsUrl, 'mapstats ' + m.name, reads)
      .then(function (r) {
        var ot = scrapeOvertimes(r.doc);
        PMTLog.info('overtime parsed ' + m.name, {
          periods: ot.length,
          rows: r.doc.querySelectorAll('.round-history-team-row').length,
          detail: ot.map(function (pair) {
            return pair.map(function (x) {
              return x.team + ' ' + x.halves.map(function (h) { return h.side + ':' + h.rounds; }).join('/');
            });
          })
        });
        if (!ot.length) issue('onOvertime', 'no overtime rows for ' + m.name);
        return { id: m.mapstatsId, ot: ot };
      })
      .catch(soft('overtime for ' + m.name, 'onOvertime'));
  }));

  Promise.all([eventPage, lpEvent, lpTeams[0], lpTeams[1], overtimePages, hltvTeamRoles])
    .then(function (r) {
      var ev = r[0], lpe = r[1], lp1 = r[2], lp2 = r[3], ots = r[4];
      if (r[5]) {
        d.roles = mergeRoles(d.roles, r[5]);
        PMTLog.info('roles after HLTV team pages', d.roles);
        if (rolesMissing(d.roles)) notes.push('no IGL/AWP pills on HLTV team pages');
      }

      var overtimes = {};
      (ots || []).forEach(function (o) {
        if (!o || !o.ot.length) return;
        // put the rows in page order: row 0 must be team 1
        overtimes[o.id] = o.ot.map(function (pair) {
          return pair[0].team && isMatchingTeam(pair[0].team, d.teams[1].name)
            ? [pair[1], pair[0]] : pair;
        });
      });

      var next = null;
      if (show.next && lpe) {
        var names = [[d.teams[0].name, lp1 && lp1.name], [d.teams[1].name, lp2 && lp2.name]];
        var scores = [String(d.teams[0].score), String(d.teams[1].score)];
        next = nextRound(lpe.doc, names, scores, {
          matchId: d.matchId, matchTime: d.matchTime, stage: d.format.stage
        });
        PMTLog.info('bracket lookup', {
          searchedFor: names, scores: scores, matchId: d.matchId, matchTime: d.matchTime, stage: d.format.stage,
          brackets: lpe.doc.querySelectorAll('.brkts-bracket').length,
          matches: lpe.doc.querySelectorAll('.brkts-match').length, result: next
        });
      }

      var directory = mergeDirectory(ev && ev.directory, readTeamDirectory(document));
      PMTLog.info('team directory', {
        eventPage: ev ? Object.keys(ev.directory).length : 0,
        withMatchPage: Object.keys(directory).length
      });

      var tagOpponents = function (list) {
        return (list || []).map(function (name) {
          var opp = lookupTeam(directory, name);
          var namesForTag = teamRules.names(name);
          var rule = teamRules.find(name);
          if (opp) namesForTag.push(opp.name);
          // logo from the flair table (any spelling), flag from HLTV when we have it
          if (rule && rule.logo) namesForTag.unshift(rule.name);
          var tag = teamTag(namesForTag, opp && opp.flag, logos);
          if (tag) {
            if (opp && opp.name !== name) {
              PMTLog.info('next opponent matched under a different name',
                { liquipedia: name, hltv: opp.name });
            }
          } else {
            PMTLog.warn('next opponent has no flag or logo flair', { opponent: name });
          }
          return { name: rule && rule.display || name, tag: tag };
        });
      };
      if (next && next.advance) next.advance.opponents = tagOpponents(next.advance.opponents);
      if (next && next.drop) next.drop.opponents = tagOpponents(next.drop.opponents);

      var streams = show.streams && lpe ? parseStreams(lpe.doc) : [];
      if (show.streams && kind === 'live' && !streams.length) {
        streams = pickHltvStreams(d.hltvStreams);
        if (streams.length) {
          PMTLog.info('using HLTV match streams - Liquipedia had none', {
            n: streams.length, labels: streams.map(function (s) { return s.label; })
          });
        }
      }

      PMTLog.info('liquipedia summary', {
        event: lpe && lpe.url,
        streams: streams.length,
        team1: teamSummary(lp1), team2: teamSummary(lp2)
      });
      if (show.teams && (!lp1 || !lp2)) {
        PMTLog.warn('team information will be incomplete', { team1: !!lp1, team2: !!lp2 });
      }

      document.getElementById('pmt-lp-event').value = (lpe && lpe.url) || '';
      document.getElementById('pmt-lp-t1').value = (lp1 && lp1.url) || '';
      document.getElementById('pmt-lp-t2').value = (lp2 && lp2.url) || '';

      var lp = [lp1, lp2];
      d.teams = d.teams.map(function (team, i) {
        var input = document.getElementById('pmt-lp-t' + (i + 1));
        input.dataset.lastUrl = input.value;
        var rule = teamRules.find(team.name), display = rule && rule.display;
        if (display && lp[i]) lp[i] = Object.assign({}, lp[i], { name: display });
        // Keep the original logo identity even if a different short name is printed.
        var candidates = teamRules.names(team.name).map(censorName);
        if (rule && rule.logo) candidates.unshift(rule.name);
        return Object.assign({}, team, { name: display || team.name, flairNames: candidates });
      });

      // Gambling brands out, as late as possible: everything above (the
      // bracket, the overtime rows, the flag directory) matches on the real
      // names. The thread gets a censored copy; see censor.js.
      var clean = censorForThread(d, { lp: lp, lpe: lpe, streams: streams, next: next,
                                       highlights: highlights });
      if (clean.changed.length) {
        PMTLog.info('gambling brands kept out of the thread', { changed: clean.changed });
      }

      var out = buildThread(clean.d, {
        kind: kind,
        matchOver: !!opts.matchOver,
        postMatchUrl: opts.postMatchUrl || '',
        lp: clean.lp,
        lpEventUrl: clean.lpEventUrl,
        streams: clean.streams,
        next: clean.next,
        setting: ev && ev.setting,
        overtimes: overtimes,
        highlights: clean.highlights,
        logoOverrides: logos, sections: show,
        liveStatus: settings.liveStatus, liveMaps: settings.liveMaps
      });

      // whatever the rules missed: say so, rather than let the filter find it
      var gamblingLeft = gamblingTermsIn(out.title + '\n' + out.body);
      if (gamblingLeft.length) {
        PMTLog.warn('the thread still names a gambling brand', { terms: gamblingLeft });
        notes.push('still names a gambling brand (' + gamblingLeft.join(', ') + ') - edit it out before posting');
      }

      document.getElementById('pmt-title').value = out.title;
      document.getElementById('pmt-body').value = out.body;
      if (show.next && !next) notes.push('no bracket entry - "advances to" line omitted');
      PMTLog.info('rendered', { titleLength: out.title.length, bodyLength: out.body.length, notes: notes });
      result = { ok: true, title: out.title, body: out.body, notes: notes, issues: issues, gamblingLeft: gamblingLeft };

      if (opts.scheduled) {
        status('Built for the scheduled post - handing it to reddit.' +
               (notes.length ? ' Missing: ' + notes.join('; ') + '.' : ''));
        return;
      }
      return copyText(out.body)
        .then(function () { return 'Body copied.'; })
        .catch(function () { return 'Copy blocked - use the Copy body button.'; })
        .then(function (msg) {
          status(msg + (notes.length ? ' Missing: ' + notes.join('; ') + '.' : ''),
                 /blocked/.test(msg));
          if (settings.autoOpen && !opts.noOpen) {
            chrome.runtime.sendMessage({
              type: 'openTab',
              url: submitUrl(out.title, settings.subreddit, settings.flair)
            });
          }
        });
    })
    .catch(function (e) {
      PMTLog.error('generate failed', e);
      status('Failed: ' + (e.message || e), true);
      result = { ok: false, error: String(e.message || e) };
    })
    .then(function () {
      busy = false;
      reads.finish();
      if (result) result.timedOut = reads.timedOut;
      PMTLog.info('run finished', PMTLog.counts());
      PMTLog.save(settings.runLogs);
      refreshDiagnostics();
      done(result || { ok: false, error: 'the run ended without a thread' });
    });
}

/* ---------------------------------------------------------------- schedule */

// Both schedule buttons refer to the same persisted match workflow.
var JOBS_KEY = 'pmt:jobs';
var scheduleButtons = { live: null, post: null };
var scheduledJobs = { live: null, post: null };
var scheduledSubreddit = PMTSettings.defaults.subreddit;
var schedulePrefs = PMTSettings.defaults;

function matchIdHere() {
  return (location.pathname.match(/^\/matches\/(\d+)(?:\/|$)/) || [])[1] || '';
}
function latestJobHere(jobs, kind) {
  var id = matchIdHere();
  var best = null;
  Object.keys(jobs || {}).forEach(function (k) {
    var j = jobs[k];
    if (j.matchId === id && j.threads && j.threads[kind] &&
        String(j.subreddit).toLowerCase() === scheduledSubreddit.toLowerCase() &&
        (!best || j.createdAt > best.createdAt)) best = j;
  });
  return best;
}
function clockTime(ms) {
  return ms ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
}
function paintScheduleButton(kind) {
  var button = scheduleButtons[kind];
  if (!button) return;
  var j = scheduledJobs[kind];
  var thread = j && j.threads[kind];
  var state = j && !j.cancelled && thread ? thread.state : '';
  var label = kind === 'live' ? 'Schedule Live Match Discussion' : 'Schedule Post-Match Thread';
  if (state === 'watching') label = kind === 'live' ? (j.threads.post ? 'Scheduled - LMT + PMT' : 'Scheduled - LMT only') : 'Scheduled - PMT at match end';
  if (state === 'generating') label = 'Scheduled - building the thread…';
  if (state === 'submitting') label = 'Scheduled - posting to Reddit…';
  if (state === 'posted') label = kind === 'live'
    ? thread.finalState === 'done' ? 'LMT finalized ✓ - open the thread'
      : thread.finalState === 'stopped' ? 'LMT final edit needs attention'
      : j.liveUpdatesStopped ? 'LMT posted ✓ - updates stopped'
      : j.overSince ? 'LMT posted ✓ - preparing final update'
      : thread.waitingForVeto ? 'LMT posted ✓ - waiting for veto' : 'LMT posted ✓ - monitoring maps'
    : 'PMT posted ✓ - open the thread';
  if (state === 'skipped') label = 'LMT skipped - match already over';
  if (state === 'attention') label = 'Scheduled thread needs you';
  if (state === 'failed') label = 'Scheduled thread failed - manage in Options';
  button.textContent = label;
  button.className = 'pmt-launch pmt-launch-schedule' + (state ? ' pmt-sched-' + state : '');
  var tip = kind === 'live' ? 'Prepare an LMT ' + schedulePrefs.liveLead + ' minutes before start' +
    (schedulePrefs.pairPost ? ' and schedule the PMT' : ' without a PMT')
    : 'Post when the match ends';
  if (state === 'watching') {
    tip = (j.lastCheckAt ? 'Last checked ' + clockTime(j.lastCheckAt) + '. ' : '') +
      (j.nextCheckAt ? 'Next check around ' + clockTime(j.nextCheckAt) + '. ' : '') + 'Click to cancel the entire match workflow.';
  } else if (state === 'generating' || state === 'submitting') {
    tip = 'Click to cancel the entire match workflow.';
  } else if (state === 'posted') {
    tip = thread.threadUrl || '';
  } else if (state === 'attention' || state === 'failed') {
    tip = thread.error || '';
  }
  button.title = tip;
}
function onScheduleClick(kind) {
  var j = scheduledJobs[kind];
  var thread = j && j.threads[kind];
  var state = j && !j.cancelled && thread && thread.state;
  if (state === 'watching' || state === 'generating' || state === 'submitting') {
    if (!confirm('Cancel this entire match workflow, including any pending LMT and PMT?')) return;
    chrome.runtime.sendMessage({ type: 'scheduleCancel', jobId: j.id });
    return;
  }
  if (['posted', 'attention', 'failed', 'skipped'].indexOf(state) >= 0) {
    chrome.runtime.sendMessage({ type: 'scheduleFocus', jobId: j.id, kind: state === 'skipped' ? 'post' : kind });
    return;
  }
  var label = document.title;
  try {
    var d = scrapeMatch(document, location.href);
    if (d.teams[0].name && d.teams[1].name) {
      label = d.teams[0].name + ' vs ' + d.teams[1].name + (d.event.name ? ' / ' + d.event.name : '');
    }
  } catch (e) { /* scheduler refreshes the label on the next check */ }
  chrome.runtime.sendMessage({ type: 'scheduleAdd', url: location.href, label: label, kind: kind }, function (res) {
    var err = chrome.runtime.lastError;
    if (err || !res || !res.ok) {
      alert('Could not schedule the thread: ' + ((res && res.error) || (err && err.message) || 'no reply'));
    }
  });
}
function updateScheduledJobs(jobs) {
  ['live', 'post'].forEach(function (kind) {
    scheduledJobs[kind] = latestJobHere(jobs, kind);
    paintScheduleButton(kind);
  });
}
function loadScheduledJobs() {
  getSettings().then(function (settings) {
    schedulePrefs = settings;
    scheduledSubreddit = String(settings.subreddit || 'GlobalOffensive').trim();
    chrome.storage.local.get([JOBS_KEY], function (v) { updateScheduledJobs(v && v[JOBS_KEY]); });
  }).catch(function (e) { console.warn('[PMT] could not read scheduled preferences', e); });
}
// A match can start early while its watch tab is idle. Ask the scheduler
// for a fresh check when HLTV changes the countdown to LIVE.
function watchForStart() {
  var countdown = document.querySelector('.timeAndEvent .countdown');
  if (!countdown || !new URL(location.href).searchParams.has('pmt-check') || scrapeLive(document).isLive) return;
  var observer = new MutationObserver(function () {
    if (!scrapeLive(document).isLive) return;
    observer.disconnect();
    chrome.runtime.sendMessage({ type: 'scheduledLiveStart' }, function () { void chrome.runtime.lastError; });
  });
  observer.observe(countdown.parentElement, {
    childList: true, characterData: true, subtree: true, attributeFilter: ['class']
  });
}
chrome.storage.onChanged.addListener(function (changes, area) {
  if (area === 'local' && changes[JOBS_KEY]) updateScheduledJobs(changes[JOBS_KEY].newValue);
  if (area === 'sync' && (changes.subreddit || changes.pairPost || changes.liveLead)) loadScheduledJobs();
});

/* -------------------------------------------------------------- entrypoint */

if (document.querySelector('.teamsBox') && !document.querySelector('.pmt-launch-stack')) {
  var stack = el('div', 'pmt-launch-stack');
  var liveBtn = el('button', 'pmt-launch pmt-launch-live', 'Live Match Discussion Thread');
  liveBtn.title = 'Generate the r/GlobalOffensive live match discussion thread';
  liveBtn.addEventListener('click', function () { generate({ kind: 'live' }); });
  scheduleButtons.live = el('button', 'pmt-launch pmt-launch-schedule', 'Schedule Live Match Discussion');
  scheduleButtons.live.addEventListener('click', function () { onScheduleClick('live'); });
  scheduleButtons.post = el('button', 'pmt-launch pmt-launch-schedule', 'Schedule Post-Match Thread');
  scheduleButtons.post.addEventListener('click', function () { onScheduleClick('post'); });
  var btn = el('button', 'pmt-launch', 'Post-Match Thread');
  btn.title = 'Generate the r/GlobalOffensive post-match thread';
  btn.addEventListener('click', function () { generate({ kind: 'post' }); });
  stack.appendChild(liveBtn);
  stack.appendChild(scheduleButtons.live);
  stack.appendChild(scheduleButtons.post);
  stack.appendChild(btn);
  document.body.appendChild(stack);
  loadScheduledJobs();
  watchForStart();
}

// The watch tab is hidden, and Chrome freezes hidden tabs - it froze one
// mid-build even outside the tab group, and a frozen tab runs nothing. Chrome
// leaves a page alone while it holds a Web Lock, so the scheduled build holds
// one, and lets go when it is done so an idle watch tab is frozen as usual.
// The scheduler's build timeout and retry stay as the backstop.
function holdAwake(name) {
  var done = false;
  var release = function () { done = true; };
  if (navigator.locks && navigator.locks.request) {
    navigator.locks.request(name, function () {
      if (done) return null;
      return new Promise(function (resolve) { release = resolve; });
    }).catch(function () {});
  }
  return { release: function () { done = true; release(); } };
}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg) return false;
  if (msg.type === 'generate') generate();
  if (msg.type === 'scheduledGenerate' || msg.type === 'scheduledRegenerate') {
    // answered straight away - the build takes a while, and its result comes
    // back as a message of its own, which keeps the worker awake for it
    if (busy) {
      sendResponse({ accepted: false, error: 'a thread is already being generated in this tab' });
      return false;
    }
    sendResponse({ accepted: true });
    var awake = holdAwake('pmt-build-' + msg.jobId);
    var isUpdate = msg.type === 'scheduledRegenerate';
    generate({
      kind: msg.kind === 'live' ? 'live' : 'post',
      liveInfo: msg.liveInfo, retry: !!msg.retry,
      matchOver: !!msg.matchOver,
      postMatchUrl: msg.postMatchUrl || '',
      noOpen: true,
      scheduled: msg.jobId,
      requestId: msg.requestId,
      onDone: function (res) {
        awake.release();
        chrome.runtime.sendMessage(Object.assign({ type: isUpdate ? 'scheduledRegenerated' : 'scheduledThread',
                                                   jobId: msg.jobId, requestId: msg.requestId }, res),
          function () { void chrome.runtime.lastError; });
      }
    });
  }
  return false;
});
