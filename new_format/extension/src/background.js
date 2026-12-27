/*
 * background.js - all off-site work happens in a real background tab.
 *
 * Sources that refuse a fetch, and why a tab is the answer:
 *   Liquipedia  403 + "Verify you are human" unless its clearance cookie rides
 *               along (same URL, same instant: with cookies 200/380KB, without
 *               403/2059 bytes)
 *   HLTV        Cloudflare's "Just a moment..." on some paths - map stats is
 *               the usual one. A same-origin fetch from the match page still
 *               gets a 403; only a real navigation runs the interstitial.
 *   Search      a captcha a fetch can never solve - Brave answers 429 with
 *               "your browser does not seem to have JavaScript enabled", Google
 *               redirects to /sorry/
 *
 * A tab is a real browser: it has the cookies, it runs the JavaScript, and it
 * looks like the user because it is the user. So searches are performed by
 * navigating a background tab, and page contents are read from inside it. One
 * tab is opened lazily, shared across a run, and closed once the run has been
 * idle for a few seconds. A borrowed Liquipedia tab is never closed. The
 * delay prevents the next read from racing tabs.remove between operations. The
 * dying tab still matches `liquipedia.net/*`, the next read inherits its id,
 * and twenty seconds later extractHtml dies with "No tab with id".
 *
 * Liquipedia is still fetched first from the worker - it is much faster when
 * the cookie happens to travel - and drops to the tab the moment anything at
 * all comes back that is not the article. HLTV is fetched first from the match
 * page (same origin, already in the tab the user is looking at) and takes the
 * same drop when that comes back challenged. A read therefore escalates through
 * three rungs, stopping at the first that returns a real page:
 *
 *   worker / page fetch   fastest; HLTV from the match page, Liquipedia from
 *                         the worker
 *   tab fetch             same-origin, from inside the tab, with its cookies
 *   tab navigation        the tab simply goes to the page, exactly as the user
 *                         would
 *
 * The escalation is deliberately blind to *why* the previous rung failed,
 * because the failure modes do not look alike: a Cloudflare challenge is a 403
 * with a captcha in it, a school or office web filter is often a 200 serving
 * its own "blocked" page, and a DNS blackhole is no response at all - the fetch
 * simply throws. Each of those used to end the read; each of them now drops to
 * the next rung, and the reason it did is recorded in the run log.
 */

var DIAGNOSTIC_HEADERS = ['server', 'retry-after', 'cf-ray', 'cf-mitigated', 'x-cache', 'content-type'];
var SEARCH_SPACING_MS = 1200;    // don't machine-gun the search engine

function looksLikeChallenge(text) {
  return /just a moment|verify you are human|are you a robot|captcha|checking your browser|javascript enabled/i.test(text || '');
}

function isChallenge(status, text) {
  if (status !== 403 && status !== 429 && status !== 503) return false;
  return looksLikeChallenge(text);
}

function isLiquipediaUrl(url) {
  return /^https:\/\/liquipedia\.net\//.test(url || '');
}

function isHltvUrl(url) {
  return /^https:\/\/www\.hltv\.org\//.test(url || '');
}

function pageOrigin(url) {
  try { return new URL(url).origin; } catch (e) { return ''; }
}

/*
 * Did that response actually contain the page that was asked for?
 *
 * A blocked page does not have to arrive with an error status: web filters,
 * captive portals and transparent proxies all answer 200 with their own HTML,
 * and that HTML parses perfectly well - into a thread with an empty roster in
 * it. So the body is checked rather than the status, and checked for what the
 * real page *has* rather than for what a block page says. Liquipedia articles
 * are MediaWiki output; HLTV pages carry the site chrome (navbar, #parent,
 * stats/event sections). A blocklist of filter vendors' wording would both
 * miss the next filter and fire on an article that merely quotes one.
 */
var MEDIAWIKI_MARKERS = /mw-parser-output|firstHeading|mw-body-content|wgPageName/;
var HLTV_MARKERS = /\bnavbar\b|\bstats-section\b|\bround-history\b|\bevent-hub\b|id=["']parent["']/;

function isRealPage(url, text) {
  if (!text) return false;
  if (isLiquipediaUrl(url)) return MEDIAWIKI_MARKERS.test(text);
  if (isHltvUrl(url)) return HLTV_MARKERS.test(text);
  return true;
}

function excerptOf(text) {
  return String(text || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
}

/* ------------------------------------------------------------- the tab */

var tab = null;          // { id, ours }
var closeTimer = null;
var TAB_IDLE_MS = 10000;
var queue = Promise.resolve();
var lastSearchAt = 0;
if (typeof importScripts === 'function') importScripts('team-rules.js', 'settings.js');
var lookups = new Set();
var scheduledOwners = new Map();

function isMissingTabError(e) {
  return /No tab with id|Invalid tab ID/i.test(String((e && e.message) || e || ''));
}

// The scheduler publishes committed build ownership, including after a worker
// restart. A tab ID alone is insufficient because retries can reuse a tab.
function syncLookupOwners(jobs) {
  scheduledOwners.clear();
  Object.keys(jobs).forEach(function (id) {
    var j = jobs[id];
    if (!j.cancelled && j.build && j.watchTabId != null) {
      scheduledOwners.set(j.watchTabId, j.build.requestId);
    }
  });
  lookups.forEach(function (op) {
    if (op.buildId && scheduledOwners.get(op.senderId) !== op.buildId) {
      op.controller.abort(new Error('scheduled build ended'));
    }
  });
}

function cancelLookups(senderId, lookupId) {
  lookups.forEach(function (op) {
    if (op.senderId === senderId && (!lookupId || lookupId === op.id)) {
      op.controller.abort(new Error('lookup cancelled'));
    }
  });
}

// Browser operations such as executeScript cannot be cancelled by the caller.
// Stop waiting immediately and guard every subsequent tab action with the signal.
function untilAborted(signal, work) {
  return new Promise(function (resolve, reject) {
    signal.throwIfAborted();
    function stop() { reject(signal.reason); }
    signal.addEventListener('abort', stop, { once: true });
    Promise.resolve().then(function () {
      signal.throwIfAborted();
      return work();
    }).then(resolve, reject).finally(function () { signal.removeEventListener('abort', stop); });
  });
}

function forgetTab(id) {
  if (tab && (id == null || tab.id === id)) tab = null;
}

chrome.tabs.onRemoved.addListener(function (id) {
  forgetTab(id);
  cancelLookups(id);
});

function tabStillOpen(tabId) {
  return new Promise(function (resolve) {
    chrome.tabs.get(tabId, function (t) {
      resolve(!chrome.runtime.lastError && !!t);
    });
  });
}

/*
 * Chrome refuses every tab edit - create, update, reload, remove, group - while
 * it considers the tab strip busy, with "Tabs cannot be edited right now (user
 * may be dragging a tab)". A drag is one cause; the moment after a tab is
 * clicked is another, so it turns up with nobody dragging anything: it is how
 * a scheduled thread's submit page once failed to open while the user sat on
 * some other tab. It passes within moments, so an edit refused that way is
 * tried again, for up to half a minute, before the error is let through.
 *
 * `call(cb)` makes the chrome.tabs call with `cb` as its callback; `done(err,
 * result)` gets the outcome, with the error passed in explicitly because
 * chrome.runtime.lastError is only readable inside the callback itself.
 */
var TAB_STRIP_BUSY = /cannot be edited right now|dragging a tab/i;
var TAB_EDIT_PATIENCE_MS = 30000;

function tabEdit(call, done, waited, signal) {
  if (signal && signal.aborted) return done(signal.reason);
  waited = waited || 0;
  call(function (result) {
    var err = chrome.runtime.lastError;
    if (err && TAB_STRIP_BUSY.test(err.message) && waited < TAB_EDIT_PATIENCE_MS) {
      return setTimeout(function () { tabEdit(call, done, waited + 250, signal); }, 250);
    }
    done(err ? new Error(err.message) : null, result);
  });
}

function tabEditP(call) {
  return new Promise(function (resolve, reject) {
    tabEdit(call, function (err, result) {
      if (err) reject(err);
      else resolve(result);
    });
  });
}

function removeHelper(id) {
  tabEdit(function (cb) { chrome.tabs.remove(id, cb); }, function () {});
}

async function acquireTab(signal) {
  if (tab) {
    var previous = tab;
    var open = await tabStillOpen(previous.id);
    signal.throwIfAborted();
    if (open && tab === previous) return previous;
    forgetTab(previous.id);
  }
  var tabs = await new Promise(function (resolve) {
    chrome.tabs.query({ url: 'https://liquipedia.net/*' }, function (results) {
      resolve(chrome.runtime.lastError ? [] : results || []);
    });
  });
  signal.throwIfAborted();
  if (tabs.length && await tabStillOpen(tabs[0].id)) {
    signal.throwIfAborted();
    tab = { id: tabs[0].id, ours: false };
    return tab;
  }
  return new Promise(function (resolve, reject) {
    tabEdit(function (cb) {
      chrome.tabs.create({ url: 'about:blank', active: false }, cb);
    }, function (err, created) {
      if (err || !created) return reject(err || new Error('could not open a background tab'));
      if (signal.aborted) {
        removeHelper(created.id);
        return reject(signal.reason);
      }
      tab = { id: created.id, ours: true };
      resolve(tab);
    }, 0, signal);
  });
}

function retireHelper() {
  var old = tab;
  tab = null;
  if (old && old.ours) removeHelper(old.id);
}

// Keep the real queue tail until the *preceding* item finishes, even when a
// waiting item is cancelled. Only the active item may retire the shared tab.
function withLookupTab(op, work) {
  op.stage = 'waiting for shared tab';
  var signal = op.controller.signal;
  var run = queue.then(async function () {
    checkLookup(op);
    clearTimeout(closeTimer);
    try {
      return await untilAborted(signal, async function () {
        for (var attempt = 0; attempt < 2; attempt++) {
          try {
            op.stage = 'opening shared tab';
            var t = await acquireTab(signal);
            checkLookup(op);
            return await work(t);
          } catch (e) {
            signal.throwIfAborted();
            if (attempt || !isMissingTabError(e)) throw e;
            forgetTab();
          }
        }
      });
    } finally {
      if (signal.aborted) retireHelper();
      else if (tab && tab.ours) closeTimer = setTimeout(retireHelper, TAB_IDLE_MS);
    }
  });
  queue = run.catch(function () {});
  return run;
}

// Navigate and wait for the *new* load to finish. The previous helper treated
// the tab's current "complete" as success, which is the page we are leaving
// whenever the shared tab is reused.
function navigate(tabId, url, signal) {
  return loadTab(tabId, function (done) {
    tabEdit(function (cb) { chrome.tabs.update(tabId, { url: url }, cb); }, done, 0, signal);
  }, url, signal);
}

// A load that never reports complete is given up on after this long and the
// page read as it stands; the scheduler checks that what it reads is new.
var LOAD_TIMEOUT_MS = 20000;

// There is deliberately no reload helper: reloading a page that was the answer
// to a POST (as one is after Cloudflare's challenge) stops on Chrome's "Confirm
// Form Resubmission" dialog. The scheduler navigates to a fresh address instead.

// `start` kicks the load off and calls back with (err, tab); `url`, when
// given, is what lets a no-op navigation to the current page finish. The load
// timeout only starts once Chrome has accepted the edit - a busy tab strip can
// hold that up for a while, and the page then still has its whole load ahead.
function loadTab(tabId, start, url, signal) {
  return new Promise(function (resolve, reject) {
    function onAbort() { finish(signal.reason); }
    if (signal) {
      signal.throwIfAborted();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    var settled = false;
    var seenLoading = false;
    function finish(err) {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    }
    function onUpdated(id, info) {
      if (id !== tabId) return;
      if (info.status === 'loading') seenLoading = true;
      if (info.status === 'complete' && seenLoading) finish();
    }
    function onRemoved(id) {
      if (id === tabId) finish(new Error('No tab with id: ' + tabId));
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    var timer = null;
    start(function (err, t) {
      if (err) return finish(err);
      if (!settled) timer = setTimeout(function () { finish(); }, LOAD_TIMEOUT_MS);
      if (t && t.status === 'loading') seenLoading = true;
      // already on this URL (or the update was a no-op): nothing will load
      if (url && t && t.status === 'complete' && samePage(t.url, url)) finish();
    });
  });
}

function samePage(actual, wanted) {
  if (!actual || !wanted) return false;
  try {
    return new URL(actual).href === new URL(wanted).href;
  } catch (e) {
    return actual === wanted;
  }
}

function runInTab(tabId, func, args, signal) {
  if (signal) signal.throwIfAborted();
  return chrome.scripting.executeScript({ target: { tabId: tabId }, func: func, args: args || [] })
    .then(function (frames) {
      if (!frames || !frames[0]) throw new Error('no result from tab');
      return frames[0].result;
    });
}

function tabOrigin(tabId, signal) {
  return runInTab(tabId, function () { return location.origin; }, [], signal).catch(function (e) {
    if (isMissingTabError(e)) throw e;
    return '';
  });
}

/* --------------------------------------------------------------- extractors
 * These run inside the tab, so they see the page after its JavaScript has run.
 */

/*
 * Every link in the results column, in the order the page lists them.
 *
 * Deliberately not a result parser. Picking apart a SERP means naming the
 * classes its results are built from, and Google's are generated - `.PMDqCb`,
 * `.NMq1me`, different next month. But this only ever needs *one* link, so the
 * markup can be ignored entirely: collect every anchor and let the caller keep
 * the first that points at a Counter-Strike article. That rule is identical on
 * both engines, which is why one extractor serves both.
 *
 * Scoped to the results column because a SERP has links elsewhere - ads, "people
 * also ask", and on one saved Google page an invisible zero-text anchor sitting
 * outside #rso. These container ids are the stable part of Google's markup;
 * Brave has none of them and falls through to the body, as it always did.
 */
function extractResultLinks() {
  var root = document.querySelector('#rso') || document.querySelector('#search') ||
             document.querySelector('#center_col') || document.querySelector('#results') ||
             document.body;
  var hrefs = [];
  if (root) {
    Array.prototype.forEach.call(root.querySelectorAll('a[href]'), function (a) {
      if (a.href) hrefs.push(a.href);
    });
  }
  return {
    url: location.href,
    title: document.title,
    hrefs: hrefs,
    bodyExcerpt: (document.body ? document.body.textContent : '').replace(/\s+/g, ' ').trim().slice(0, 400)
  };
}

function extractHtml() {
  return { url: location.href, html: '<!doctype html>' + document.documentElement.outerHTML };
}

// Injected functions have no access to the worker's AbortSignal. Also bound
// the response body read inside the page, including in a borrowed tab.
async function sameOriginFetch(u, deadline) {
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, Math.max(0, deadline - Date.now()));
  try {
    var r = await fetch(u, { credentials: 'include', signal: controller.signal });
    return { ok: r.ok, status: r.status, url: r.url, text: await r.text() };
  } catch (e) {
    return { ok: false, status: 0, url: u, error: String(e.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

/* ----------------------------------------------------------------- actions */

/*
 * Searching is done in the tab, Google first and Brave behind it.
 *
 * Liquipedia's own search is not usable for this: its "go" jump resolves
 * `Vitality` to Team_Vitality but resolves `Spirit` to the *player* page
 * `/counterstrike/Spirit`, and its results ranking put FaZe Clan first for
 * "IEM Beijing 2026 Open Qualifier". Wrong-but-plausible is the worst failure
 * mode here, because the thread still renders - just with another team's roster
 * in it.
 *
 * Brave is right about the teams everyone has heard of and gets steadily worse
 * as they get smaller, which is the wrong way round: an obscure org is exactly
 * the one nobody proofreading the thread will catch. Google answered the
 * obscure cases correctly - `yawara` -> Yawara_E-Sports, `FOKUS` -> FOKUS - so
 * it goes first. Brave stays as the fallback rather than being deleted, because
 * Google is the stricter of the two about automation and a captcha there must
 * not take the whole run down with it.
 */
var SEARCH_ENGINES = [
  { name: 'google', url: function (q) { return 'https://www.google.com/search?q=' + encodeURIComponent(q); } },
  { name: 'brave', url: function (q) { return 'https://search.brave.com/search?q=' + encodeURIComponent(q) + '&source=web'; } }
];

function searchQueryFor(name) {
  return name + ' counterstrike liquipedia';
}

/*
 * Wiki plumbing, which a search will happily return alongside the articles -
 * the saved FOKUS results carry a `Template:Team_Vitality_Roster_Navbox` link.
 * Listed by name rather than excluding anything with a colon in it, because a
 * real article is allowed one: `Counter-Strike:_Global_Offensive`.
 */
var MEDIAWIKI_NAMESPACE =
  /^(Category|Template|File|Image|Help|Special|User|Talk|Portal|Liquipedia|MediaWiki|Module|Property|Form|Concept|Data|Widget)(_talk)?:/i;

function isCounterstrikeArticle(href) {
  var m = /^https:\/\/liquipedia\.net\/counterstrike\/([^?#]+)$/.exec(href || '');
  if (!m) return false;
  return !MEDIAWIKI_NAMESPACE.test(m[1]) &&
    !/\/Main_Page$/.test(href) &&
    !/\/index\.php/.test(href);
}

// Both engines sometimes route a result through their own redirector.
function unwrapRedirect(href) {
  var m = /^https?:\/\/(?:www\.)?(?:google\.[^/]+|search\.brave\.com)\/url\?(.*)$/.exec(href || '');
  if (!m) return href;
  try {
    var p = new URLSearchParams(m[1]);
    return p.get('q') || p.get('url') || href;
  } catch (e) {
    return href;
  }
}

// A team's Matches and Results tabs are separate pages and Google ranks them as
// separate results, so "FOKUS/Results" can outrank "FOKUS". They are the same
// article one level down; the parent is the one with the roster on it. Event
// pages are nested too (Esports_World_Cup/2026), hence naming the tabs rather
// than treating any trailing path segment as a subpage.
var LIQUIPEDIA_SUBPAGE =
  /\/(Matches|Results|Statistics|Achievements|Additional_Content|Played_Matches)(\/[A-Za-z0-9_]+)?$/;

/*
 * A team lives at a single path segment - Team_Spirit, K27, FOKUS,
 * Yawara_E-Sports - while tournaments nest: European_Pro_League/Series_6/Play-In,
 * Fiesta_Series/1, Esports_World_Cup/2026. So when a *team* is being looked for,
 * a nested article is passed over in favour of a flat one further down the
 * results. That is a preference and not a filter: if nothing flat turns up, the
 * best candidate is still returned and the page it lands on gets checked before
 * anything is built from it. This is what stops `Bebop` settling for the first
 * plausible-looking tournament link on the page.
 */
function articleSegments(href) {
  return href.replace(/^https:\/\/liquipedia\.net\/counterstrike\//, '').split('/').length;
}

function pickResult(hrefs, kind) {
  var candidates = [];
  for (var i = 0; i < hrefs.length; i++) {
    var href = unwrapRedirect(hrefs[i]).split('#')[0];
    if (isCounterstrikeArticle(href)) {
      href = href.replace(LIQUIPEDIA_SUBPAGE, '');
      if (candidates.indexOf(href) < 0) candidates.push(href);
    }
  }
  if (kind === 'team') {
    for (var c = 0; c < candidates.length; c++) {
      if (articleSegments(candidates[c]) === 1) return candidates[c];
    }
  }
  return candidates[0] || '';
}

/*
 * Did the engine answer, or did it stop us at the door?
 *
 * Worth telling apart from "no results": a captcha means try the other engine,
 * while a genuine miss means this name is not going to be found by asking the
 * same question twice. Google sends a challenge to /sorry/ and EU consent to
 * consent.google.com, and the tab's own URL gives that away without needing
 * permission to run code on those origins - which is just as well, since it
 * will not grant it.
 */
function looksBlocked(landedUrl, page) {
  if (/\/sorry\/|consent\.google\.|\/challenge/i.test(landedUrl || '')) return true;
  var text = (page && page.bodyExcerpt) || '';
  return /unusual traffic|are you a robot|not a robot|before you continue|enable javascript|captcha/i.test(text);
}

function tabUrl(tabId) {
  return new Promise(function (resolve) {
    chrome.tabs.get(tabId, function (t) {
      resolve((!chrome.runtime.lastError && t && t.url) || '');
    });
  });
}

function spaceOutSearches() {
  var wait = Math.max(0, SEARCH_SPACING_MS - (Date.now() - lastSearchAt));
  lastSearchAt = Date.now() + wait;
  return new Promise(function (r) { setTimeout(r, wait); });
}

// A slow navigation can leave the previous results document visible. Check
// the URL read inside that document, even if tabs.get reports the new URL.
function matchesSearch(actual, wanted) {
  try {
    var page = new URL(actual);
    var target = new URL(wanted);
    return page.origin === target.origin && page.pathname === target.pathname &&
      page.searchParams.get('q') === target.searchParams.get('q');
  } catch (e) {
    return false;
  }
}

async function searchInTab(kind, name, op) {
  var query = searchQueryFor(name);
  var trace = [];
  var signal = op.controller.signal;
  return withLookupTab(op, async function (t) {
    for (var engine of SEARCH_ENGINES) {
      signal.throwIfAborted();
      op.stage = engine.name + ' search';
      try {
        await spaceOutSearches();
        checkLookup(op);
        var target = engine.url(query);
        await navigate(t.id, target, signal);
        checkLookup(op);
        var landed = await tabUrl(t.id);
        checkLookup(op);
        var page = null, error = null;
        op.stage = engine.name + ' result extraction';
        try {
          page = await runInTab(t.id, extractResultLinks, [], signal);
        } catch (e) {
          if (isMissingTabError(e)) throw e;
          error = String(e.message || e);
        }
        var blocked = looksBlocked(landed || (page && page.url), page);
        if (page && !matchesSearch(page.url || landed, target)) {
          error = 'search tab did not load the requested query';
          page = null;
        }
        var url = page ? pickResult(page.hrefs, kind) : '';
        trace.push({ step: engine.name, title: page && page.title,
          links: page ? page.hrefs.length : 0, blocked: blocked || undefined,
          error: error || undefined, excerpt: !url && page ? page.bodyExcerpt : undefined });
        if (url) return { url: url, via: engine.name + '-tab', trace: trace };
      } catch (e) {
        signal.throwIfAborted();
        if (isMissingTabError(e)) throw e;
        trace.push({ step: engine.name, error: String(e.message || e) });
      }
    }
    return { url: '', via: 'none', trace: trace };
  });
}

// Read a Liquipedia (or HLTV) page. Tries a plain credentialed fetch first
// because it is far quicker, and drops to the tab whenever that does not come
// back with the article - a challenge, a filter's block page, or no response
// at all.
function fetchPage(url, op) {
  var t0 = Date.now();
  op.stage = 'worker fetch';
  return fetch(url, { credentials: 'include', signal: op.controller.signal })
    .then(function (r) {
      return r.text().then(function (text) { return { response: r, text: text }; });
    })
    .then(function (got) {
      var r = got.response, text = got.text;
      if (r.ok && isRealPage(url, text)) {
        return { ok: true, status: r.status, url: r.url, text: text,
                 bytes: text.length, ms: Date.now() - t0, via: 'worker',
                 contentType: r.headers.get('content-type') || '' };
      }
      var headers = {};
      DIAGNOSTIC_HEADERS.forEach(function (h) {
        var v = r.headers.get(h);
        if (v) headers[h] = v;
      });
      return retryInTab(url, op, {
        ok: false, status: r.status, statusText: r.statusText || '', url: r.url,
        bytes: text.length, ms: Date.now() - t0, via: 'worker', headers: headers,
        excerpt: excerptOf(text), challenge: isChallenge(r.status, text),
        // a 200 that was not the page asked for: something answered in its place
        intercepted: r.ok || undefined
      });
    }, function (e) {
      // No response at all - blocked at the network layer, offline, or DNS
      // sinkholed. The tab still gets its own try: whatever refused the worker
      // may well let a normal navigation through.
      return retryInTab(url, op, {
        ok: false, status: 0, url: url, via: 'worker', ms: Date.now() - t0,
        error: String((e && e.message) || e), networkError: true
      });
    });
}

function retryInTab(url, op, failed) {
  checkLookup(op);
  if (!isLiquipediaUrl(url) && !isHltvUrl(url)) return Promise.resolve(failed);
  return fetchPageInTab(url, op).then(function (viaTab) {
    viaTab.retriedAfter = {
      status: failed.status, bytes: failed.bytes, challenge: failed.challenge,
      intercepted: failed.intercepted, networkError: failed.networkError,
      error: failed.error, excerpt: failed.excerpt
    };
    return viaTab;
  });
}

// A fetch from inside the tab. Quicker than a navigation and the cookie is sent
// without question, but it is still a fetch, and a filter that blocks those on
// sight blocks this one too - so its answer is checked like any other.
function fetchInTab(tabId, url, t0, op) {
  op.stage = 'tab fetch';
  return runInTab(tabId, sameOriginFetch, [url, op.deadline], op.controller.signal).then(function (r) {
    var ok = r.ok && isRealPage(url, r.text);
    return { ok: ok, status: r.status, url: r.url, text: r.text,
             bytes: (r.text || '').length, ms: Date.now() - t0, via: 'tab-fetch',
             excerpt: ok ? undefined : excerptOf(r.text), error: r.error,
             intercepted: (r.ok && !ok) || undefined };
  });
}

function readViaTab(t, url, t0, op) {
  op.stage = 'reading tab origin';
  return tabOrigin(t.id, op.controller.signal).then(function (origin) {
    checkLookup(op);
    // already on this origin: try the cheap same-origin fetch first, and
    // navigate only if it comes back with something else
    var want = pageOrigin(url);
    var quick = origin && origin === want
      ? fetchInTab(t.id, url, t0, op).catch(function (e) {
          if (isMissingTabError(e)) throw e;
          return null;
        })
      : Promise.resolve(null);
    return quick.then(function (r) {
      if (r && r.ok) return r;
      return navigateInTab(t.id, url, t0, op).then(function (viaNav) {
        // `retriedAfter` belongs to the worker fetch that got us here, so
        // the rung skipped inside the tab is reported under its own name
        if (r) {
          viaNav.afterTabFetch = { status: r.status, bytes: r.bytes,
                                   intercepted: r.intercepted, error: r.error };
        }
        return viaNav;
      });
    });
  });
}

function wait(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function navigatedResult(r, url, t0, ok) {
  return { ok: ok, status: ok ? 200 : 0, url: r.url, text: r.html,
           bytes: r.html.length, ms: Date.now() - t0, via: 'tab-navigate',
           // whatever loaded was not the article: say so rather than hand
           // back a block page that parses into an empty roster
           excerpt: ok ? undefined : excerptOf(r.html),
           intercepted: ok ? undefined : true };
}

// The last rung: the tab goes to the page itself. Nothing here is a fetch, an
// XHR or an extension - it is a browser loading a URL, which is the request
// every one of these defences is built to let through.
//
// Cloudflare's managed challenge paints "Just a moment..." and then reloads
// into the real page. The first `complete` is that interstitial, so if the
// body still looks like a challenge we wait and read again rather than
// handing the interstitial back as the article.
function navigateInTab(tabId, url, t0, op) {
  checkLookup(op);
  op.stage = 'tab navigation';
  return navigate(tabId, url, op.controller.signal)
    .then(function () { return readNavigatedPage(tabId, url, t0, 15, op); });
}

function readNavigatedPage(tabId, url, t0, left, op) {
  checkLookup(op);
  op.stage = 'tab page extraction';
  return runInTab(tabId, extractHtml, [], op.controller.signal).then(function (r) {
    var ok = isRealPage(url, r.html);
    if (ok) return navigatedResult(r, url, t0, true);
    if (left > 1 && looksLikeChallenge(r.html)) {
      return wait(1000).then(function () { return readNavigatedPage(tabId, url, t0, left - 1, op); });
    }
    return navigatedResult(r, url, t0, false);
  }, function (e) {
    if (isMissingTabError(e)) throw e;
    op.controller.signal.throwIfAborted();
    if (left > 1) {
      return wait(1000).then(function () { return readNavigatedPage(tabId, url, t0, left - 1, op); });
    }
    throw e;
  });
}

function fetchPageInTab(url, op) {
  var t0 = Date.now();
  return withLookupTab(op, function (t) { return readViaTab(t, url, t0, op); });
}

// A suspended worker can resume promise continuations before its timer fires.
function expireLookup(op) {
  op.timedOut = true;
  op.controller.abort(new Error('lookup timed out during ' + op.stage));
}

function checkLookup(op) {
  if (Date.now() >= op.deadline && !op.controller.signal.aborted) expireLookup(op);
  op.controller.signal.throwIfAborted();
}

// This clock includes queue time. Releasing a build must also release any
// blocked operation, including an API callback that never returns.
async function handleLookup(msg, sender) {
  var start = Date.now();
  var op = { id: msg.lookupId, buildId: msg.buildId, senderId: sender.tab && sender.tab.id,
    stage: 'checking build', controller: new AbortController(),
    deadline: Math.min(Number(msg.deadline) || start + PMTSettings.defaults.lookupSeconds * 1000,
      start + PMTSettings.bounds.lookupSeconds[1] * 1000) };
  lookups.add(op);
  var timer = setTimeout(function () { expireLookup(op); }, Math.max(0, op.deadline - start));
  try {
    return await untilAborted(op.controller.signal, async function () {
      if (op.buildId) {
        await schedulerReady;
        if (scheduledOwners.get(op.senderId) !== op.buildId) op.controller.abort(new Error('scheduled build ended'));
      }
      checkLookup(op);
      if (msg.type === 'search') return searchInTab(msg.kind, msg.name, op);
      return msg.viaTab ? fetchPageInTab(msg.url, op) : fetchPage(msg.url, op);
    });
  } catch (e) {
    var timedOut = !!op.timedOut;
    return { ok: false, url: msg.type === 'search' ? '' : msg.url, via: 'error',
      status: 0, ms: Date.now() - start, stage: op.stage, timedOut: timedOut,
      cancelled: op.controller.signal.aborted && !timedOut, error: String(e.message || e) };
  } finally {
    clearTimeout(timer);
    lookups.delete(op);
  }
}

/* ---------------------------------------------------------------- messaging */

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (msg && msg.type === 'openTeamSettings') {
    var href = chrome.runtime.getURL('src/options.html#teams');
    chrome.tabs.create({ url: href });
    sendResponse({ ok: true });
    return false;
  }
  if (msg && msg.type === 'openTab') {
    tabEdit(function (cb) {
      chrome.tabs.create({ url: msg.url, index: (sender.tab ? sender.tab.index + 1 : undefined) }, cb);
    }, function () {});
    sendResponse({ ok: true });
    return false;
  }
  if (msg && msg.type === 'cancelLookup' && msg.lookupId && sender.tab) {
    cancelLookups(sender.tab.id, msg.lookupId);
    sendResponse({ ok: true });
    return false;
  }
  if (msg && (msg.type === 'fetchText' || msg.type === 'search')) {
    handleLookup(msg, sender).then(sendResponse);
    return true;
  }
  return false;
});

chrome.action.onClicked.addListener(function (tab) {
  if (tab && /^https:\/\/www\.hltv\.org\/matches\//.test(tab.url || '')) {
    chrome.tabs.sendMessage(tab.id, { type: 'generate' });
  } else {
    chrome.runtime.openOptionsPage();
  }
});

// Scheduled match workflows can run either thread alone or link both together.
// Shares this file's tab helpers, so it is loaded last.
if (typeof importScripts === 'function') {
  importScripts('scheduler.js');
}

