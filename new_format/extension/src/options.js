/* Options uses a single draft across all tabs. Only Save writes preferences. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const schema = PMTSettings;
  const defs = schema.defaults;
  const clone = obj => JSON.parse(JSON.stringify(obj));
  const controls = new Map();
  let saved, draft, pendingImport, editingTeam, warnings = [], dirty = false, writing = false, conflict = false;
  function element(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function button(text, fn, cls) {
    const node = element('button', text, cls);
    node.type = 'button';
    node.addEventListener('click', fn);
    return node;
  }
  function notice(message, error) {
    $('message').hidden = !message;
    $('message').className = 'notice' + (error ? ' error' : '');
    $('message').textContent = message || '';
  }
  const pages = {
    general: ['General', 'Set up Reddit posting and manage your saved preferences.',
      'M4 6h6m4 0h6M4 12h10m4 0h2M4 18h2m4 0h10M10 4v4m6 2v4m-8 2v4'],
    scheduler: ['Scheduler', 'Choose how PMT monitors matches and handles errors while you’re away.',
      'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2'],
    live: ['Live threads', 'Control when live discussions start and what changes during a match.',
      'M8 8a6 6 0 0 0 0 8m8-8a6 6 0 0 1 0 8M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0'],
    post: ['Post-match threads', 'Choose how long to wait for statistics and when to revisit a published PMT.',
      'M4 20h16M6 16v-5m6 5V4m6 12V8'],
    teams: ['Teams & aliases', 'Match HLTV names to Liquipedia pages and choose how teams appear on Reddit.',
      'M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M3 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1M17 5a3 3 0 0 1 0 6m2 4q3 1 3 5'],
    content: ['Thread content', 'Select the sections to include in each thread. The match heading and result stay visible.',
      'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h6'],
    notifications: ['Notifications', 'Choose which scheduler events should trigger a browser notification.',
      'M5 11a7 7 0 0 1 14 0v3l2 3H3l2-3zM10 20q2 3 4 0M12 3V2'],
    advanced: ['Advanced', 'Adjust resource usage, troubleshooting limits and Reddit form controls.',
      'M9 3H5v4m10-4h4v4M9 21H5v-4m10 4h4v-4M9 9h6v6H9z'],
    jobs: ['Scheduled threads', 'Follow active matches, open published threads or retry an operation that needs attention.',
      'M3 5h18v16H3zM3 10h18M8 3v4m8-4v4m-9 8 3 3 6-5'],
    diagnostics: ['Diagnostics', 'Inspect recent generation logs and manage saved lookups. Review logs before sharing them.',
      'M2 12h5l3-8 4 16 3-8h5']
  };
  Object.entries(pages).forEach(([id, [title, intro, path]]) => {
    if (id === 'general' || id === 'jobs') {
      if (id === 'jobs') $('nav').append(element('hr'));
      $('nav').append(element('div', id === 'general' ? 'Preferences' : 'Activity', 'nav-title'));
    }
    const a = element('a');
    a.id = 'nav-' + id;
    a.href = '#' + id;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })
      .forEach(([k, v]) => svg.setAttribute(k, v));
    const p = document.createElementNS(svg.namespaceURI, 'path');
    p.setAttribute('d', path);
    svg.append(p);
    a.append(svg, title);
    if (id === 'jobs') {
      const badge = element('span', '', 'badge');
      badge.id = 'jobCount'; badge.hidden = true; a.append(badge);
    }
    $('nav').append(a);
    $('page-' + id).prepend(element('h1', title), element('p', intro, 'intro'));
  });
  function navigate() {
    const page = Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : 'general';
    Object.keys(pages).forEach(id => {
      $('page-' + id).hidden = page !== id;
      if (page === id) $('nav-' + id).setAttribute('aria-current', 'page');
      else $('nav-' + id).removeAttribute('aria-current');
    });
    document.title = pages[page][0] + ' · PMT settings';
    if (innerWidth <= 820) $('nav-' + page).scrollIntoView({ block: 'nearest', inline: 'nearest' });
    window.scrollTo(0, 0);
  }
  addEventListener('hashchange', navigate);
  $('version').textContent = 'v' + chrome.runtime.getManifest().version;
  const labels = { automatic: 'Automatic recovery', manual: 'Require intervention', custom: 'Custom',
    continue: 'Continue', pause: 'Pause for review', retry: 'Retry', post: 'Post with available stats', wait: 'Wait for stats' };
  function bind(key, input, label) {
    input.id = key;
    input.setAttribute('aria-label', label);
    controls.set(key, input);
    input.addEventListener('input', () => {
      draft[key] = input.type === 'checkbox' ? input.checked :
        input.type === 'number' ? input.valueAsNumber : input.value;
      changed();
    });
    return input;
  }
  function toggle(key, label) {
    const input = element('input', null, 'toggle');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    return bind(key, input, label);
  }
  function panel(page, title, desc) {
    const box = element('div', null, 'panel');
    box.append(element('h2', title));
    if (desc) box.append(element('p', desc, 'hint'));
    $('page-' + page).append(box);
    return box;
  }
  function group(page, title, fields, desc) {
    const box = panel(page, title, desc);
    const list = element('div', null, 'group');
    fields.forEach(([key, title, hint, unit]) => {
      const row = element('div', null, 'row');
      const label = element('label', title);
      label.htmlFor = key;
      const control = element('div', null, 'control');
      let input;
      if (schema.choices[key]) {
        input = element('select');
        schema.choices[key].forEach(value => {
          let name = labels[value];
          if (key === 'onFlair' && value === 'continue') name = 'Post without flair';
          if (key === 'onMismatch' && value === 'continue') name = 'Use HLTV only';
          input.append(new Option(name, value));
        });
        bind(key, input, title);
      } else if (schema.bounds[key]) {
        input = element('input'); input.type = 'number';
        const [min, max, step = 1] = schema.bounds[key];
        Object.assign(input, { min, max, step, required: true });
        input.title = min + '–' + max + ' ' + unit;
        bind(key, input, title);
      } else if (typeof defs[key] === 'boolean') input = toggle(key, title);
      else {
        input = element('input'); input.type = 'text'; input.maxLength = 500;
        input.spellcheck = false;
        label.className = 'text-field';
        label.append(bind(key, input, title));
        if (hint) label.append(element('span', hint, 'hint'));
        list.append(label);
        return;
      }
      if (hint) label.append(element('span', hint, 'hint'));
      control.append(input);
      if (unit) control.append(element('span', unit, 'unit'));
      row.append(label, control);
      list.append(row);
    });
    box.append(list);
    return box;
  }
  group('general', 'Reddit destination', [
    ['subreddit', 'Subreddit', 'Existing schedules keep their original subreddit and flair.'],
    ['flair', 'Post flair', 'Leave blank to skip flair selection. Custom selectors are under Advanced.']
  ]);
  group('general', 'Submission preferences', [
    ['autoOpen', 'Open Reddit after generating', 'Open the submission page for manually generated threads.'],
    ['inboxReplies', 'Send replies to my inbox', 'Applies to manual and scheduled PMT and LMT submissions.']
  ]);
  const backup = panel('general', 'Backup & restore', 'Transfer preferences and team mappings. Scheduled matches, cached links and logs stay on this device.');
  const buttons = element('div', null, 'actions');
  buttons.id = 'backup';
  buttons.append(button('Export settings', () => exportData('settings')),
    button('Import settings', () => chooseFile('settings')),
    button('Restore defaults', () => {
      if (!confirm('Replace all preferences and custom teams with defaults? Review and save to apply.')) return;
      draft = clone(defs); render(); changed();
    }, 'plain danger'));
  backup.append(buttons);

  group('scheduler', 'Automatic submission', [
    ['autoSubmitLive', 'Submit live threads automatically'],
    ['autoSubmitPost', 'Submit post-match threads automatically']
  ], 'When switched off, PMT fills in the Reddit form and leaves it for review.');
  group('scheduler', 'Match monitoring', [
    ['checkMinutes', 'Match check interval', 'Distant matches use fewer checks. Live updates and missing stats use their own timers.', 'min'],
    ['closeTabs', 'Close completed tabs', 'Close the match watcher and Reddit tabs created by PMT after the last update.'],
    ['groupTabs', 'Group scheduled tabs', 'Keep idle PMT tabs together where tab groups are available.'],
    ['historyDays', 'Keep finished matches', 'Jobs that need attention stay until you resolve them.', 'days']
  ]);
  group('scheduler', 'Error handling', [
    ['errorMode', 'Recovery mode', 'Automatic retries temporary failures and skips unavailable extras. Intervention pauses the affected operation.'],
    ['buildAttempts', 'Maximum generation attempts', 'Includes the first attempt.', 'tries'],
    ['editAttempts', 'Maximum Reddit edit attempts', '', 'tries']
  ], 'An unconfirmed submission, CAPTCHA, wrong author or blocked term always needs review.');
  group('scheduler', 'Custom recovery rules', [
    ['onTeam', 'Missing Liquipedia team'],
    ['onEvent', 'Missing Liquipedia event'],
    ['onMismatch', 'Team name mismatch'],
    ['onOvertime', 'Missing overtime details'],
    ['onExtra', 'Other optional page failures', 'Includes HLTV venue and player role lookups.'],
    ['onWatch', 'HLTV match page failed'],
    ['onBuild', 'Generation failed or timed out'],
    ['onFlair', 'Flair could not be applied', 'Some subreddits remove posts without flair. An incorrect flair always stops submission.'],
    ['onEdit', 'Temporary Reddit edit error'],
    ['onStats', 'Missing match statistics', 'Applies after the initial grace period. Wait pauses at the recovery limit.']
  ], 'Retries use the limits above and under Advanced. A paused job can be retried in Scheduled threads.').id = 'customRules';

  group('live', 'Timing', [
    ['liveLead', 'Prepare live thread before start', 'Set to zero to wait until the scheduled start or a confirmed live match.', 'min'],
    ['vetoLead', 'Start checking for the veto', 'Minutes before start, after the live thread is posted.', 'min'],
    ['vetoMinutes', 'Missing veto check interval', 'Only real vetoes count. Checks continue through delays.', 'min'],
    ['liveHours', 'Maximum monitoring time', 'Measured from publication of the live discussion.', 'hours']
  ]);
  group('live', 'During the match', [
    ['liveStatus', 'Update live status', 'Show LIVE when HLTV confirms play has started.'],
    ['liveMaps', 'Publish completed maps', 'Update scores and statistics during play. The final update includes the result.']
  ]);
  group('live', 'At match end', [
    ['pairPost', 'Schedule a post-match thread', 'Switch off for a standalone LMT. You can still add a PMT from HLTV.'],
    ['linkPost', 'Link to the post-match thread', 'When both threads are scheduled, wait for the confirmed PMT link before closing the live discussion.']
  ], 'Applies to newly scheduled live threads. Existing schedules keep their pairing.');

  group('post', 'Before posting', [
    ['statsGrace', 'Wait for missing statistics', 'Post immediately when ready. Use zero to skip the initial wait.', 'min']
  ]);
  group('post', 'Statistics recovery', [
    ['repairStats', 'Fill in delayed statistics', 'Repair the original PMT once the missing statistics arrive.'],
    ['statsInterval', 'Check for missing statistics every', '', 'min'],
    ['statsWindow', 'Recovery window', 'Time from posting. Also limits the optional pre-post wait in custom mode.', 'min']
  ], 'These checks apply to automatically submitted PMTs.');
  group('post', 'Final verification', [
    ['verifyStats', 'Verify the published statistics', 'Rebuild the post once even when all statistics were available. This catches late overtime corrections.'],
    ['verifyDelay', 'Check after publication', 'Keep this delay shorter than the recovery window.', 'min']
  ]);

  const matrix = element('div', null, 'panel matrix');
  const table = element('table'), tr = table.createTHead().insertRow();
  ['Section', 'PMT', 'LMT'].forEach(text => tr.append(element('th', text)));
  const tbody = table.createTBody();
  Object.entries(schema.sections).forEach(([id, name]) => {
    const row = tbody.insertRow();
    row.insertCell().textContent = name;
    ['post', 'live'].forEach(kind => {
      const cell = row.insertCell(), key = schema.sectionKey(kind, id);
      if (key in defs) cell.append(toggle(key, name + (kind === 'post' ? ' in PMTs' : ' in LMTs')));
      else { cell.textContent = '—'; cell.className = 'hint'; }
    });
  });
  matrix.append(table);
  $('page-content').append(matrix, element('p', 'Team social links require team information. Changes apply when the next thread or update is generated.', 'hint'));
  group('notifications', 'Matches and posts', [
    ['notifyStart', 'Match goes live'], ['notifyPosted', 'Thread published'], ['notifyEdited', 'Thread edited'],
    ['notifyFinished', 'All scheduled matches complete']
  ]);
  group('notifications', 'Errors', [
    ['notifyAttention', 'Intervention required'], ['notifyFailed', 'Scheduler gives up']
  ], 'The extension badge and job history still show problems if notifications are off.');
  group('advanced', 'Performance', [
    ['lowMemory', 'Low memory mode', 'Release inactive HLTV watchers between checks at least five minutes apart. Active and pinned tabs stay open.'],
    ['spacing', 'Gap between queued operations', 'PMT processes one match at a time to limit memory spikes.', 'sec'],
    ['lookupSeconds', 'Optional lookup timeout', 'Budget for each search or article, including time in the queue.', 'sec'],
    ['buildMinutes', 'Generation timeout', 'Maximum time for a complete thread build.', 'min'],
    ['missMinutes', 'Failed search cooldown', 'Use zero to disable the cooldown.', 'min'],
    ['watchFailures', 'Consecutive HLTV failures', 'Pause after this many unsuccessful match reads.', 'tries']
  ]);
  group('advanced', 'History', [
    ['runLogs', 'Saved generation logs', '', 'runs'],
    ['jobLogs', 'Log entries per match', '', 'lines']
  ]);
  group('advanced', 'Reddit safeguards', [
    ['protectEdits', 'Protect manual edits', 'Recommended. Disabling this allows PMT to replace saved changes you made on Reddit. Unsaved drafts remain protected.']
  ]);
  group('advanced', 'Flair selectors', [
    ['flairSelector', 'Flair element selector', 'Clear to match the flair by name.'],
    ['flairApplySelector', 'Apply button selector', 'Clear if the flair picker applies your choice immediately.']
  ]);

  function dependencies() {
    $('customRules').hidden = draft.errorMode !== 'custom';
    $('statsInterval').disabled = !draft.repairStats;
    $('verifyDelay').disabled = !draft.verifyStats;
    $('vetoMinutes').disabled = $('vetoLead').disabled = !draft.live_veto;
    ['post', 'live'].forEach(kind => {
      $(kind + '_socials').disabled = !draft[kind + '_teams'];
    });
  }
  function changed() {
    dirty = warnings.length > 0 || JSON.stringify(draft) !== JSON.stringify(saved);
    $('status').textContent = dirty ? 'Unsaved changes' : 'Saved';
    $('status').classList.toggle('changed', dirty);
    $('save').disabled = !dirty || writing || conflict;
    $('discard').hidden = !dirty && !conflict;
    if (!conflict) notice(warnings.length ? 'Review these invalid older preferences before saving — ' +
      warnings.join(', ') + '. PMT left them out and switched off automatic submission in this draft.' : '', warnings.length > 0);
    dependencies();
  }
  function render() {
    controls.forEach((input, key) => {
      if (input.type === 'checkbox') input.checked = draft[key];
      else input.value = draft[key];
    });
    renderTeams();
    changed();
  }
  function validated() {
    for (const [key, input] of controls) {
      if (!input.validity.valid) {
        location.hash = input.closest('section').id.slice(5);
        requestAnimationFrame(() => { input.focus(); input.reportValidity(); });
        throw new Error('Check “' + input.getAttribute('aria-label') + '”. ' + input.title);
      }
    }
    const clean = schema.validate(draft, true);
    for (const key of ['flairSelector', 'flairApplySelector']) {
      if (clean[key]) {
        try { document.createDocumentFragment().querySelector(clean[key]); }
        catch (e) { location.hash = 'advanced'; throw new Error('Check the CSS for the ' + key + ' setting.'); }
      }
    }
    return clean;
  }
  async function load() {
    try {
      const result = await schema.readForEditor();
      warnings = result.warnings;
      saved = result.values;
      draft = clone(saved);
      conflict = false;
      $('pages').hidden = false;
      render();
    } catch (e) {
      $('status').textContent = 'Load failed';
      notice(e.message, true);
      $('message').append(' ', button('Reload settings', load));
    }
  }
  $('save').addEventListener('click', async () => {
    if (writing || conflict || !dirty) return;
    try {
      const current = validated();
      if (saved.protectEdits && !current.protectEdits &&
          !confirm('Allow PMT to overwrite saved manual edits during scheduled updates?')) return;
      if (current.errorMode === 'custom' && current.onFlair === 'continue' &&
          schema.action(saved, 'onFlair') !== 'continue' &&
          !confirm('Allow automatic submission without a flair if the picker fails?')) return;
      writing = true;
      $('save').disabled = true;
      $('status').textContent = 'Saving…';
      $('pages').inert = true;
      $('discard').disabled = true;
      const latest = await schema.readForEditor();
      if (JSON.stringify(latest.values) !== JSON.stringify(saved) || JSON.stringify(latest.warnings) !== JSON.stringify(warnings)) {
        conflict = true;
        throw new Error('Preferences changed elsewhere. Export your draft or discard it to reload the latest settings.');
      }
      await schema.save(current);
      warnings = [];
      saved = current;
      draft = clone(saved);
      render();
    } catch (e) {
      $('status').textContent = 'Unsaved changes';
      notice(e.message || 'Could not save your settings.', true);
    } finally {
      writing = false;
      $('pages').inert = false;
      $('discard').disabled = false;
      $('save').disabled = !dirty || conflict;
    }
  });
  $('discard').addEventListener('click', () => {
    if (conflict) return load();
    draft = clone(saved); render();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || writing) return;
    if (!saved) return load();
    if (!Object.values(changes).some(change => JSON.stringify(change.oldValue) !== JSON.stringify(change.newValue))) return;
    if (dirty || $('teamDialog').open) {
      conflict = true;
      changed();
      notice('Preferences changed elsewhere. Export your draft or discard it to reload the latest settings.', true);
    } else load();
  });
  addEventListener('beforeunload', e => {
    if (dirty || $('teamDialog').open) { e.preventDefault(); e.returnValue = ''; }
  });
  addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (!$('teamDialog').open) $('save').click();
    }
  });
  function matchTest() {
    const a = $('matchA').value, b = $('matchB').value, result = $('matchResult');
    if (!a.trim() || !b.trim()) { result.textContent = 'Enter two names'; result.className = 'hint'; return; }
    const ok = PMTTeams.create(draft.teams).same(a, b);
    result.textContent = ok ? 'Same team' : 'Different teams';
    result.className = ok ? 'good' : 'bad';
  }
  ['matchA', 'matchB'].forEach(id => $(id).addEventListener('input', matchTest));
  const teamKey = t => PMTTeams.key(t.name);
  function renderTeams() {
    const index = PMTTeams.create(draft.teams);
    const filter = $('teamSearch').value.trim().toLowerCase();
    const filtered = index.rows.filter(team =>
      [team.name, team.display, team.logo, ...team.aliases].join(' ').toLowerCase().includes(filter)
    ).sort((a, b) => Number(index.custom.includes(b)) - Number(index.custom.includes(a)) || a.name.localeCompare(b.name));
    $('teamRows').replaceChildren();
    filtered.forEach(team => {
      const id = teamKey(team);
      const builtIn = PMTTeams.builtins.some(t => teamKey(t) === id);
      const modified = index.custom.includes(team);
      const tr = $('teamRows').insertRow(), nameCell = tr.insertCell();
      nameCell.append(element('strong', team.name));
      const origin = modified ? (builtIn ? 'Modified' : 'Custom') : 'Built-in';
      nameCell.append(element('small', origin + (team.skip ? ' · HLTV only' : '')));
      if (team.url) {
        const link = element('a', 'Pinned page');
        link.href = team.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; nameCell.append(link);
      }
      for (const text of [team.aliases.join(', '), team.display, team.logo]) {
        const td = tr.insertCell();
        td.textContent = text || '—';
        if (!text) { td.className = 'hint'; td.title = 'Automatic'; }
      }
      const actions = tr.insertCell();
      const edit = button('Edit', () => editTeam(team), 'plain');
      edit.setAttribute('aria-label', 'Edit ' + team.name);
      actions.append(edit);
      if (modified) {
        const action = builtIn ? 'Restore' : 'Delete';
        const remove = button(action, () => {
          if (!confirm((builtIn ? 'Restore the original entry for ' : 'Delete the custom entry for ') + team.name + '?')) return;
          const rows = draft.teams.filter(t => teamKey(t) !== id);
          try { draft.teams = PMTTeams.create(rows).custom; changed(); renderTeams(); }
          catch (e) { notice(e.message, true); }
        }, builtIn ? 'plain' : 'plain danger');
        remove.setAttribute('aria-label', action + ' ' + team.name);
        actions.append(remove);
      }
    });
    $('teamCount').textContent = filtered.length + ' of ' + index.rows.length + ' teams · ' + index.custom.length + ' custom';
    $('noTeam').hidden = !!filtered.length;
    matchTest();
  }
  function editTeam(team) {
    editingTeam = team;
    const builtin = team && PMTTeams.builtins.some(t => teamKey(t) === teamKey(team));
    $('teamTitle').textContent = team ? 'Edit team' : 'Add team';
    $('teamError').hidden = true;
    $('teamName').value = team ? team.name : '';
    $('teamName').readOnly = !!builtin;
    $('teamAliases').value = team ? team.aliases.join(', ') : '';
    $('teamDisplay').value = team ? team.display : '';
    $('teamLogo').value = team ? team.logo : '';
    $('teamUrl').value = team ? team.url : '';
    $('teamUrl').disabled = $('teamSkip').checked = !!(team && team.skip);
    $('teamDialog').showModal();
    $(team ? 'teamAliases' : 'teamName').focus();
  }
  $('teamSkip').addEventListener('change', () => { $('teamUrl').disabled = $('teamSkip').checked; });
  $('addTeam').addEventListener('click', () => editTeam(null));
  $('teamSearch').addEventListener('input', renderTeams);
  $('teamCancel').addEventListener('click', () => $('teamDialog').close());
  $('teamForm').addEventListener('submit', event => {
    event.preventDefault();
    try {
      const team = PMTTeams.row({
        name: $('teamName').value,
        aliases: $('teamAliases').value.split(',').map(s => s.trim()).filter(Boolean),
        display: $('teamDisplay').value, logo: $('teamLogo').value,
        url: $('teamSkip').checked ? '' : $('teamUrl').value,
        skip: $('teamSkip').checked
      });
      const old = editingTeam && teamKey(editingTeam);
      const rows = draft.teams.filter(t => teamKey(t) !== old);
      if (teamKey(team) !== old && PMTTeams.create(rows).find(team.name)) {
        throw new Error('This name is already in use. Edit the existing team instead.');
      }
      draft.teams = PMTTeams.create(rows.concat(team)).custom;
      $('teamSearch').value = '';
      $('teamDialog').close();
      renderTeams();
      changed();
      if (dirty && !conflict) notice('Team list updated. Save changes to use these mappings in PMT.');
    } catch (e) {
      $('teamError').hidden = false;
      $('teamError').textContent = e.message;
    }
  });
  function exportData(type) {
    try {
      const data = type === 'teams' ? { teams: clone(draft.teams) } : { settings: validated() };
      const json = JSON.stringify({ format: 'pmt-' + type, version: 1, ...data }, null, 2);
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const link = element('a');
      link.href = url; link.download = 'PMT-' + type + '.json';
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) { notice(e.message, true); }
  }
  function chooseFile(type) {
    pendingImport = type;
    $('importFile').value = '';
    $('importFile').click();
  }
  $('exportTeams').addEventListener('click', () => exportData('teams'));
  $('importTeams').addEventListener('click', () => chooseFile('teams'));
  $('importFile').addEventListener('change', async () => {
    try {
      const file = $('importFile').files[0];
      if (!file) return;
      if (file.size > 500000) throw new Error('Choose a PMT JSON file under 500 KB.');
      const data = JSON.parse(await file.text());
      if (!data || data.version !== 1 || data.format !== 'pmt-' + pendingImport) {
        throw new Error('Choose a valid PMT ' + pendingImport + ' export.');
      }
      if (pendingImport === 'teams') {
        const teams = PMTTeams.create(data.teams).custom;
        schema.pack({ ...draft, teams });
        if (!confirm('Replace your custom team list with ' + teams.length + ' imported entries? Review and save to apply.')) return;
        draft.teams = teams; $('teamSearch').value = '';
      } else {
        if (!data.settings || !Object.keys(defs).every(key => Object.hasOwn(data.settings, key))) {
          throw new Error('This settings export is incomplete.');
        }
        const imported = schema.validate(data.settings, true);
        schema.pack(imported);
        if (!confirm('Replace all preferences and teams with this file? Review and save to apply.')) return;
        draft = imported;
      }
      render();
      notice(dirty ? 'Import ready for review. Save changes to apply it.' : 'The imported preferences match your saved settings.');
    } catch (e) { notice('Import failed. ' + e.message, true); }
  });
  navigate();
  load();
})();
