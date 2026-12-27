/* Shared preference schema. Only preferences are portable. Job history,
 * submission tokens, page caches and logs stay in storage.local. */
var PMTSettings = (function () {
  'use strict';
  var teamsApi = typeof PMTTeams !== 'undefined' ? PMTTeams : require('./team-rules.js');
  var defaults = {
    subreddit: 'GlobalOffensive', autoOpen: true, inboxReplies: false,
    flair: 'Discussion | Esports',
    flairSelector: '.linkflair.linkflair-discussion.linkflair-esports > .linkflairlabel',
    flairApplySelector: '#newlink-flair-dropdown > form > button',
    checkMinutes: 1, autoSubmitLive: true, autoSubmitPost: true,
    closeTabs: true, groupTabs: true, historyDays: 7, errorMode: 'automatic',
    buildAttempts: 3, editAttempts: 3, onTeam: 'continue', onEvent: 'continue',
    onMismatch: 'continue', onOvertime: 'continue', onWatch: 'retry', onBuild: 'retry',
    onEdit: 'retry', onFlair: 'pause', onStats: 'post', onExtra: 'continue',
    liveLead: 30, vetoLead: 5, vetoMinutes: 1, liveStatus: true, liveMaps: true,
    pairPost: true, linkPost: true, liveHours: 18,
    statsGrace: 1, repairStats: true, statsInterval: 1, statsWindow: 60,
    verifyStats: true, verifyDelay: 10, protectEdits: true,
    notifyPosted: true, notifyEdited: true, notifyAttention: true, notifyFailed: true,
    notifyStart: false, notifyFinished: false,
    spacing: 3, lookupSeconds: 25, buildMinutes: 5, missMinutes: 15,
    watchFailures: 10, runLogs: 5, jobLogs: 100, lowMemory: false,
    teams: [], logoOverrides: {}
  };
  var bounds = {
    checkMinutes: [0.5, 30, 'any'], historyDays: [1, 90], buildAttempts: [1, 10], editAttempts: [1, 10],
    liveLead: [0, 360], vetoLead: [0, 120], vetoMinutes: [0.5, 15, 0.5], liveHours: [1, 72],
    statsGrace: [0, 60, 0.5], statsInterval: [0.5, 15, 0.5], statsWindow: [2, 360], verifyDelay: [1, 180],
    spacing: [1, 60], lookupSeconds: [5, 120], buildMinutes: [1, 30], missMinutes: [0, 1440],
    watchFailures: [1, 50], runLogs: [1, 50], jobLogs: [10, 500]
  };
  var choices = {
    errorMode: ['automatic', 'manual', 'custom'],
    onTeam: ['continue', 'retry', 'pause'], onEvent: ['continue', 'retry', 'pause'],
    onMismatch: ['continue', 'pause'], onOvertime: ['continue', 'retry', 'pause'],
    onWatch: ['retry', 'pause'], onBuild: ['retry', 'pause'], onEdit: ['retry', 'pause'],
    onExtra: ['continue', 'retry', 'pause'], onFlair: ['pause', 'continue'], onStats: ['post', 'wait', 'pause']
  };
  var sections = {
    event: 'Tournament information', teams: 'Team information', socials: 'Team social links',
    lineups: 'Player lineups', roles: 'Player roles', veto: 'Map veto', maps: 'Individual map statistics',
    stats: 'Overall match statistics', vrs: 'Valve ranking changes', next: 'Next opponent',
    highlights: 'Highlights', streams: 'Stream links', footer: 'Footer'
  };
  function sectionKey(kind, section) { return kind + '_' + section; }
  ['live', 'post'].forEach(function (kind) {
    Object.keys(sections).forEach(function (s) {
      // The 2.7.8 renderer also includes Liquipedia streams in PMTs when found.
      if (kind === 'live' && ['vrs', 'next', 'highlights'].includes(s)) return;
      defaults[sectionKey(kind, s)] = true;
    });
  });
  function content(settings, kind) {
    var out = {};
    Object.keys(sections).forEach(function (s) { out[s] = !!settings[sectionKey(kind, s)]; });
    return out;
  }
  function action(settings, type) {
    if (settings.errorMode === 'manual') return 'pause';
    return (settings.errorMode === 'custom' ? settings[type] : defaults[type]) || 'pause';
  }
  function check(name, value) {
    if (name === 'teams') return teamsApi.create(value).custom;
    if (name === 'logoOverrides') {
      if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Invalid logo overrides.');
      var clean = Object.create(null);
      Object.keys(value).forEach(function (k) {
        if (typeof value[k] !== 'string' || !/^[a-z0-9_-]+$/i.test(value[k]) || k.length > 100) {
          throw new Error('Invalid logo code for ' + k + '.');
        }
        clean[k] = value[k];
      });
      return clean;
    }
    var bad = typeof value !== typeof defaults[name];
    var range = bounds[name];
    if (range) bad = bad || !Number.isFinite(value) || value < range[0] || value > range[1] ||
      (range[2] !== 'any' && !Number.isInteger(value / (range[2] || 1)));
    if (choices[name]) bad = bad || !choices[name].includes(value);
    if (typeof value === 'string') {
      value = value.trim();
      if (name === 'subreddit') {
        value = value.replace(/^\/?r\//i, '');
        if (!/^[a-z0-9_]{1,50}$/i.test(value)) throw new Error('Enter a subreddit name without a URL.');
      }
      bad = bad || value.length > 500 || /[\u0000-\u001f]/.test(value);
    }
    if (bad) throw new Error('Invalid setting “' + name + '”.');
    return value;
  }
  function validate(raw, strict) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid PMT preferences.');
    if (strict && Object.keys(raw).some(function (k) { return !Object.hasOwn(defaults, k); })) {
      throw new Error('The file contains unknown settings. Check the PMT version.');
    }
    var result = {};
    Object.keys(defaults).forEach(function (k) {
      var value = Object.hasOwn(raw, k) ? raw[k] : defaults[k];
      if ((k === 'autoSubmitLive' || k === 'autoSubmitPost') && !Object.hasOwn(raw, k) && raw.autoSubmit === false) value = false;
      result[k] = check(k, value);
    });
    if (result.verifyStats && result.verifyDelay >= result.statsWindow) {
      throw new Error('Set the final check earlier than the end of the statistics recovery window.');
    }
    if (result.repairStats && result.statsInterval >= result.statsWindow) {
      throw new Error('Use a statistics check interval shorter than the recovery window.');
    }
    if (action(result, 'onStats') === 'wait' && result.statsGrace >= result.statsWindow) {
      throw new Error('The statistics wait limit must be longer than the initial grace period.');
    }
    return result;
  }

  // Sync limits each item to 8 KB. Write complete rows in small batches in a
  // single storage operation so a failed import never half-applies settings.
  function pack(settings) {
    var data = validate(settings, true);
    var rows = data.teams;
    delete data.teams;
    var byteCount = function (v) { return new TextEncoder().encode(JSON.stringify(v)).length; };
    var part = [], i = 0;
    rows.forEach(function (item) {
      if (byteCount(item) > 7600) throw new Error('Shorten the entry for ' + item.name + '.');
      if (byteCount(part.concat(item)) > 7600) { data['pmt:teams:' + i++] = part; part = []; }
      part.push(item);
    });
    if (part.length) data['pmt:teams:' + i++] = part;
    data.teamChunkCount = i;
    if (byteCount(data) > 93000) throw new Error('These settings exceed browser sync storage. Reduce the number of team mappings.');
    return data;
  }
  function unpack(raw) {
    var settings = Object.assign({}, raw);
    if (raw.teamChunkCount == null) {
      Object.assign(settings, teamsApi.migrateLogos(raw.logoOverrides || {}));
    } else {
      if (!Number.isInteger(raw.teamChunkCount) || raw.teamChunkCount < 0 || raw.teamChunkCount > 30) throw new Error('Invalid team mapping count.');
      settings.teams = [];
      for (var i = 0; i < raw.teamChunkCount; i++) {
        var part = raw['pmt:teams:' + i];
        if (!Array.isArray(part)) throw new Error('Team mappings are still syncing. Try again shortly.');
        settings.teams = settings.teams.concat(part);
      }
    }
    return validate(settings, false);
  }
  function stored() {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('Settings read timed out.')); }, 10000);
      chrome.storage.sync.get(null, function (v) {
        clearTimeout(timer);
        if (chrome.runtime.lastError || !v) reject(new Error((chrome.runtime.lastError || {}).message || 'Could not load preferences.'));
        else resolve(v);
      });
    });
  }
  // The old free-text editor accepted malformed fields. Let the user fix
  // those in Options without exposing a fallback destination to the scheduler.
  async function readForEditor() {
    var raw = await stored();
    try { return { values: unpack(raw), warnings: [] }; }
    catch (e) {
      if (raw.teamChunkCount != null) throw e;
      var warnings = [], valid = { autoSubmit: false };
      ['subreddit', 'flair', 'flairSelector', 'flairApplySelector', 'autoOpen', 'checkMinutes'].forEach(function (name) {
        if (!Object.hasOwn(raw, name)) return;
        try { valid[name] = check(name, raw[name]); }
        catch (problem) { warnings.push(name); }
      });
      valid.logoOverrides = Object.create(null);
      Object.keys(raw.logoOverrides || {}).forEach(function (name) {
        var logo = raw.logoOverrides[name], single = Object.create(null);
        single[name] = logo;
        try { check('logoOverrides', single); valid.logoOverrides[name] = logo; }
        catch (problem) { warnings.push('logo for ' + name); }
      });
      if (!warnings.length) throw e;
      return { values: unpack(valid), warnings: warnings };
    }
  }
  async function save(settings) {
    var data = pack(settings), old = await stored();
    for (var i = data.teamChunkCount; i < Math.min(old.teamChunkCount || 0, 30); i++) data['pmt:teams:' + i] = [];
    await new Promise(function (resolve, reject) {
      chrome.storage.sync.set(data, function () {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve();
      });
    });
  }
  return { defaults: defaults, bounds: bounds, choices: choices, sections: sections, sectionKey: sectionKey,
    content: content, action: action, validate: validate, unpack: unpack, pack: pack,
    read: function () { return stored().then(unpack); }, readForEditor: readForEditor, save: save };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = PMTSettings;
