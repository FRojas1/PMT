/* Team identity is shared by the editor and every generation path. Display
 * names are output only. They never authorize a page as the correct roster. */
var PMTTeams = (function () {
  'use strict';
  function key(value) {
    return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/\b(the|team|esports?|gaming|cs|club|clan)\b/g, '').replace(/[^a-z0-9]/g, '');
  }
  function text(value, field, limit) {
    if (value == null) return '';
    if (typeof value !== 'string' || value.length > limit || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new Error('Invalid ' + field + '. Use a single line of up to ' + limit + ' characters.');
    }
    return value.trim();
  }
  function row(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid team entry.');
    var name = text(raw.name, 'team name', 100);
    if (!key(name)) throw new Error('Enter a distinct HLTV team name.');
    var aliases = raw.aliases == null ? [] : raw.aliases;
    if (!Array.isArray(aliases) || aliases.length > 20) throw new Error('Use up to 20 alternative names.');
    aliases = Array.from(new Set(aliases.map(function (alias) {
      alias = text(alias, 'alternative name', 100);
      if (!key(alias) || /,/.test(alias)) throw new Error('Enter a distinct alternative name for ' + name + '.');
      return alias;
    })));
    var display = text(raw.display, 'display name', 100);
    if (/[\[\]|<>\\]/.test(display)) throw new Error('Use plain text for the Reddit display name.');
    var logo = text(raw.logo, 'logo code', 100).toLowerCase();
    if (logo && !/^[a-z0-9_-]+$/.test(logo)) throw new Error('Use the logo code only, e.g. navi.');
    var url = text(raw.url, 'Liquipedia URL', 600);
    if (url) {
      var u;
      try { u = new URL(url); } catch (e) { /* validated below */ }
      if (!u || u.origin !== 'https://liquipedia.net' || u.username || u.password ||
          !/^\/counterstrike\/[^/]+\/?$/.test(u.pathname) || /[\s<>]/.test(url)) {
        throw new Error('Use an HTTPS team page under liquipedia.net/counterstrike/.');
      }
      url = u.href;
    }
    if (raw.skip != null && typeof raw.skip !== 'boolean') throw new Error('Invalid Liquipedia preference.');
    if (raw.skip && url) throw new Error('Choose a pinned page or skip Liquipedia.');
    return { name: name, aliases: aliases, display: display, logo: logo, url: url, skip: !!raw.skip };
  }
  var builtins = [
    ['Inner Circle', 'IC Esports'], ['Natus Vincere', 'NAVI'], ['Ninjas in Pyjamas', 'NIP'],
    ['1win', '1w Team'], ['LAG', "Life's a Game"], ['Betclic', 'Betclic Apogee'],
    ['WhiteBIT', 'WBT']
  ].map(function (pair) { return row({ name: pair[0], aliases: [pair[1]] }); });

  function create(custom) {
    if (!Array.isArray(custom)) throw new Error('Team mappings must be a list.');
    var byName = new Map(), overrides = new Set(), index = new Map();
    builtins.forEach(function (item) { byName.set(key(item.name), item); });
    custom.map(row).forEach(function (item) {
      var k = key(item.name);
      if (overrides.has(k)) throw new Error('Duplicate team ' + item.name + '.');
      overrides.add(k);
      byName.set(k, item);
    });
    byName.forEach(function (item) {
      [item.name].concat(item.aliases).forEach(function (name) {
        var k = key(name), previous = index.get(k);
        if (previous && previous !== item) {
          throw new Error('“' + name + '” matches both ' + previous.name + ' and ' + item.name + '. Edit the existing team.');
        }
        index.set(k, item);
      });
    });
    function find(name) { return index.get(key(name)); }
    function id(name) { var team = find(name); return key(team ? team.name : name); }
    return {
      find: find, id: id,
      same: function (a, b) { var first = id(a); return !!first && first === id(b); },
      names: function (name) {
        var team = find(name);
        return team ? Array.from(new Set([name, team.name].concat(team.aliases))) : [name];
      },
      rows: Array.from(byName.values()),
      custom: Array.from(byName.values()).filter(function (item) { return overrides.has(key(item.name)); })
    };
  }
  // Bring old plain-text logo settings into the editor without losing unusual
  // legacy keys that cannot be represented as a normalized team.
  function migrateLogos(logos) {
    var rows = new Map(), base = create([]);
    var rest = Object.create(null);
    Object.keys(logos || {}).forEach(function (name) {
      var current = base.find(name) || { name: name };
      var id = key(current.name);
      try {
        if (rows.has(id) && rows.get(id).logo !== logos[name]) throw new Error('Conflict');
        rows.set(id, row(Object.assign({}, current, { logo: logos[name] })));
      } catch (e) { rest[name] = logos[name]; }
    });
    return { teams: Array.from(rows.values()), logoOverrides: rest };
  }
  return { create: create, key: key, row: row, builtins: builtins, migrateLogos: migrateLogos };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = PMTTeams;
