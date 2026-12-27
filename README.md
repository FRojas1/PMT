# HLTV → r/GlobalOffensive Post-Match Thread Extension

A browser extension for **Google Chrome, Microsoft Edge, and Firefox (desktop)** that helps create and post Counter-Strike match discussion threads to [r/GlobalOffensive](https://www.reddit.com/r/GlobalOffensive/).

The extension collects match information from [HLTV](https://www.hltv.org/) and [Liquipedia](https://liquipedia.net/counterstrike/Main_Page), formats it into a Reddit thread, and lets you review and edit the result before posting. It can also monitor a match and automatically submit its post-match thread when the match ends.

**[Version 2.8.0](./new_format/PMT-2.8.0.md)** adds a team editor, standalone live discussions and separate controls for each thread type. Install the [signed Firefox add-on](./PMT-Firefox.xpi) or load the [extension source](./new_format/extension/) in Chrome or Edge.

This guide uses the following terms:

| Term | Meaning |
| --- | --- |
| **PMT** | **Post-match thread** — a Reddit discussion for a completed match. |
| **LMT** | **Live match thread** — a Reddit discussion before and during a match. |
| **The extension** or **PMT extension** | The browser add-on that creates and manages these threads. |

PMT and LMT on their own always refer to threads in this guide.

## Installation

### Firefox — signed add-on

The Firefox installer, **[`PMT-Firefox.xpi`](./PMT-Firefox.xpi)**, is located in the repository root, alongside `new_format/`. It must be the **Mozilla-signed** `.xpi` file, not a renamed ZIP archive.

1. Download `PMT-Firefox.xpi` from this repository.
2. Open Firefox and go to `about:addons`.
3. Click the gear icon and choose **Install Add-on From File…**.
4. Select the downloaded `.xpi` file and confirm installation.
5. Grant any requested website permissions, then open an [HLTV match page](https://www.hltv.org/matches).

You can also drag the signed `.xpi` into Firefox to start installation. The installed add-on remains available after restarting the browser. **Firefox 140 or newer** is required.

To load the Firefox source temporarily for development, use `about:debugging` → **This Firefox** → **Load Temporary Add-on** and choose `new_format/extension/manifest.json`.

### Chrome / Edge — unpacked extension

The extension is not distributed through the Chrome Web Store. To install it manually:

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge.
3. Enable **Developer mode**.
4. Click **Load unpacked**.
5. Select `new_format/extension/` (the folder containing `manifest.json`).

Keep the folder on your computer while using the extension. The Chromium and Firefox builds use the same source folder.

## Settings and first run

Open the extension’s settings from the browser’s add-on manager or click the toolbar icon outside an HLTV match page. On a match page the icon generates a thread.

**Both automatic submission switches are on by default for new installs.** To test without posting, turn off both switches in **Scheduler**, choose a test subreddit in **General** and click **Save changes** before scheduling. The extension will still fill the Reddit form. These switches do not stop edits to already published threads.

| Settings page | What you can change |
| --- | --- |
| General | Destination subreddit, flair and settings import/export. Existing schedules keep their destination and flair. |
| Scheduler | Automatic submission for each thread type, check interval, tab handling, history and error recovery. Choose **Require intervention** to pause on errors or **Custom** to set rules for individual failures. |
| Live threads | Start time, veto checks, LIVE and map updates, monitoring duration, PMT pairing and the closing link. |
| Post-match threads | Initial wait for statistics, recovery of delayed stats and final verification. |
| Thread content | Choose sections separately for LMTs and PMTs. The heading and result stay visible. Team social links require team information. |
| Notifications | Choose which events trigger alerts, including match start and queue completion. |
| Advanced | Queue spacing, low memory mode, timeouts, log limits, flair selectors and manual edit protection. |

On upgrade, the previous auto-submit choice initializes both switches. Existing jobs keep their pairing and submission state. **Save changes** writes the new settings format to browser sync storage. Settings exports include team rules but exclude jobs, logs, cached pages and submission state.

### Teams & aliases

1. Open **Teams & aliases** and edit a built-in team or add one. Enter the HLTV name and comma-separated alternatives, then click **Apply**.
2. Use **Check a match** to test the draft. For example, **WhiteBIT** and **WBT** match by default. Aliases affect roster checks, bracket opponents and logo lookups. A Reddit display name changes only the output.
3. Click **Save changes** to activate the draft or **Discard** to revert it. **Restore** resets a built-in team. Importing teams replaces the draft list, so export it first if you want a backup.

The extension tries the HLTV name and aliases in order. Changing aliases bypasses a failed search cooldown. A pinned Liquipedia page must still match the team. Choose **Skip Liquipedia** to use HLTV data alone for that team.

## Creating a Thread

Open a match on [HLTV](https://www.hltv.org/matches). Four buttons appear near the bottom-right corner:

- **Live Match Discussion Thread** — Generate a discussion thread for an upcoming or ongoing match.
- **Post-Match Thread** — Generate a post-match thread for a completed match.
- **Schedule Live Match Discussion** — Schedule an LMT and, by default, a PMT for the end of the series.
- **Schedule Post-Match Thread** — Monitor a match and prepare or automatically post a thread after it finishes.

For manual thread creation:

1. Select the appropriate thread button on the HLTV match page.
2. Wait for the extension to gather and format the match information.
3. Review the generated title, body, and highlights in the panel.
4. Make any necessary changes, then open the Reddit submission page and submit the thread.

Depending on what's available, threads can include scores and map statistics, player and coach information, team rosters, event details, stream links, vetoes, highlights, tournament brackets, and social links.

### Correcting Liquipedia links

The extension searches for the relevant Liquipedia event and team pages. If a link is wrong or missing, change its URL in the thread panel and click **Regenerate**. Corrected links are remembered for future use. Clear a URL field and regenerate to search again.

By default, a failed search or mismatched page falls back to HLTV data and starts a **15-minute** lookup cooldown. To retry immediately, clear the URL and click **Regenerate**, or paste a corrected URL and regenerate. A slow article request keeps its previously saved link. **Forget Liquipedia links** in **Diagnostics** clears cached links and cooldowns, not pinned pages or team rules.

## Scheduling Live Match Discussion Threads

For a standalone LMT, turn off **Live threads → Schedule a post-match thread** and save before scheduling. You can still add a PMT separately. Turning off pairing does not cancel an explicitly scheduled PMT.

With the default settings:

1. Click **Schedule Live Match Discussion** on HLTV. The extension prepares the LMT **30 minutes before the scheduled start**, or on the next check if you schedule later.
2. Starting five minutes before play, the watcher checks every minute for a missing veto. It ignores simulated vetoes and adds the actual picks and bans when available.
3. When HLTV shows **LIVE**, the LMT marks the current map live. The watcher updates completed maps and delayed statistics for up to **18 hours after publication**. Unchanged checks do not trigger Reddit edits.
4. When the series ends, the paired PMT follows the statistics rules below, independently of any failed LMT edit. Once Reddit confirms the PMT URL, the final LMT edit adds the result and a link to the PMT. Standalone LMTs and LMTs with linking disabled close with the result without waiting for a link.

Each match and destination subreddit shares one scheduled entry and one HLTV watcher. Scheduling a PMT first and then an LMT does not create a duplicate PMT. If the match is already over, the extension skips the unpublished LMT and proceeds with any scheduled PMT.

In **Settings → Scheduled threads**:

- **Stop live updates** stops LMT editing, including the final notice, while keeping the PMT scheduled.
- **Cancel entire workflow** stops all remaining work for that match.
- Both thread links, their individual progress, errors and retry controls appear in the same match entry.
- A failed closing LMT edit can be retried without reposting the PMT. An unconfirmed submission requires explicitly authorizing another submission after checking Reddit.

Progress survives browser and background-worker restarts. Keep the browser running and logged in to the posting Reddit account. The extension reuses Reddit tabs where possible and verifies the Markdown saved through old Reddit’s **Edit → Save** form. It checks the thread, subreddit and author account. Keep **Advanced → Protect manual edits** enabled to avoid overwriting saved changes on Reddit. Unsaved drafts remain protected even if you disable it.

The extension does not fetch `/api/info.json` or `/api/me.json` or send its own `/api/editusertext` request. A CAPTCHA, rejected save or unconfirmed result remains an error requiring retry or manual attention. A manually posted LMT is not automatically adopted.

## Scheduling Post-Match Threads

The timings below are defaults. **Post-match threads** lets you change the initial wait, adjust or disable delayed-stat recovery, and configure or disable the final check independently.

1. Open an HLTV match page and click **Schedule Post-Match Thread**.
2. The extension checks the match periodically until it finishes.
3. After the match ends, the extension checks whether the required match and finished-map statistics are available.
4. If statistics are delayed, the extension waits **up to one minute**, then generates the thread anyway rather than waiting indefinitely.
5. **Scheduler → Submit post-match threads automatically** determines whether the extension attempts to submit the post or leaves the filled form for review.
6. For an automatically submitted PMT, a final statistics check is scheduled for **ten minutes after Reddit confirms publication**. This does not delay the initial post.

The missing-statistics check covers **every finished map**, regardless of map number or series length (for example, best-of-1, best-of-3, or best-of-5). A finished map also counts as missing statistics if HLTV has not yet published its map-statistics link.

### Automatically updating a posted thread when statistics arrive

If the extension **automatically posts** a scheduled thread while statistics for one or more finished maps are still missing, it can update that **same Reddit post** later:

1. After posting, the extension keeps checking HLTV approximately once per minute.
2. When all required statistics become available, it regenerates the thread body.
3. It edits the original Reddit post rather than submitting a duplicate.
4. If this update happens before ten minutes have elapsed since posting, it still schedules the final check below for the original ten-minute mark. It does not restart that timer.

This applies to **any missing finished-map statistics**, not only Map 3 or matches ending 2–1. It can also handle a delayed final map in a longer series, such as Map 4 or Map 5 in a best-of-5.

With manual edit protection enabled, the extension will not replace a body you changed on Reddit. Only PMTs automatically submitted by the scheduler receive these updates.

These post-match updates use the same old-Reddit **Edit → Save** flow and save verification as live discussion updates.

### Final statistics check after posting

HLTV can publish a statistics table before its values are final. For example, an overtime map may initially have only regulation statistics. An existing table therefore does not prevent the final check:

1. Ten minutes after an automatically submitted PMT is confirmed, the extension visits HLTV afresh and regenerates the complete post-match body.
2. It loads the original Reddit thread and compares the generated body with the current, server-supplied Markdown. It does this even if generation matches the extension's saved copy.
3. If the bodies match, it finishes without clicking Save. If they differ and Reddit's body still matches the last confirmed version, it edits that same post and verifies the saved body. Saved manual changes remain protected by default.
4. Once verification and any remaining LMT handoff are complete, the workflow closes its HLTV watcher and the Reddit tabs it created. Independently opened Reddit tabs borrowed for editing, and tabs navigated to another page, are kept.

The wait is persisted across worker and browser restarts and does not occupy the shared work queue or repeatedly reload HLTV. The actual check can start later if another match is using the queue. A closed watcher or Reddit tab is reopened when needed.

If required statistics are still missing, checking continues approximately once per minute within the existing **60-minute window from posting**. Statistics that arrive after the ten-minute mark are recovered and verified in one final update. Temporary generation or Reddit errors use the existing bounded retries; a stopped update can be retried in Settings. The final check is one verification, not continuous monitoring of later HLTV corrections. Manually submitted posts do not gain automatic updates, and archived jobs are not reactivated on upgrade.


### Automatic submission

In **Scheduler**, set **Submit live threads automatically** and **Submit post-match threads automatically** independently. If Reddit requests a CAPTCHA, rejects a post or cannot apply the required flair, check **Scheduled threads** before retrying.

### Managing scheduled threads

Open **Settings → Scheduled threads** to view one entry per match, open its LMT and PMT, stop LMT updates, cancel remaining work, retry an individual thread or edit, copy generated content, or inspect the shared match log. The destination subreddit is fixed when scheduled.

### Scheduling many matches

Scheduled checks, generation, Reddit submissions and edits share one queue. Only one match starts page work at a time, with a configurable three-second gap by default. The queue waits for generation to finish and for Reddit confirmation or timeout. Completed matches awaiting a PMT and PMT/LMT handoffs take priority over routine checks.

The check interval is a target. With many matches, a slow generation or Reddit confirmation can delay other checks and posting. Existing timeouts and retries let the queue continue; a timed-out generation tab is closed before another match starts. After a background-worker restart, saved build/submission/edit states prevent a second match from starting while earlier work is still active.

By default, each optional search or page read has a **25-second budget**, including time spent waiting for the shared tab. A search and the resulting article are separate requests. Slow lookups can leave out roster, bracket or overtime details. The match page remains required.

**Advanced → Low memory mode** is off by default. When enabled, it releases an inactive, unpinned HLTV watcher if the next check is at least five minutes away. Manual generation is outside the scheduled queue.

## Troubleshooting

### Missing or incorrect information

If a generated thread is incomplete or inaccurate:

1. Check the thread panel's status messages.
2. Verify the selected Liquipedia pages.
3. Correct any incorrect URLs and click **Regenerate**.
4. Review the updated body before submitting it.

Use **Forget Liquipedia links** in Settings to clear previously remembered links.

### Scheduled thread not posting or updating

Check **Settings → Scheduled threads** and inspect the job log. Common causes include an unfinished match, delayed HLTV statistics, an unavailable source page, an interrupted browser tab, Reddit authentication problems, CAPTCHA, or flair errors.

The scheduled job log lists timed-out operations. While a build is running, **Copy log** includes its latest pending requests. If a thread already failed before updating, check the destination subreddit and use **Retry PMT** on that job if it is still missing. Installing an update keeps failed jobs in their existing state.

If final verification is enabled, an automatically submitted PMT should show a pending **final stats check** even if its initial body included every map. If some statistics were missing, recovery may run first. Check the per-thread status and job log if an update stops.

### Reporting problems

- **Copy diagnostics** in the thread panel provides details about the latest thread generation.
- **Settings → Diagnostics** provides recent generation logs.
- **Settings → Scheduled threads → Copy log** provides an individual scheduled job's log.

Include the relevant logs and a brief description when reporting an issue. Remove any personal information before sharing logs.

## Updating the Extension

### Chrome / Edge

1. Download the latest `new_format/extension/` source files.
2. Replace the contents of your existing unpacked extension folder.
3. Open `chrome://extensions` or `edge://extensions` and click **Reload** on the PMT extension.

### Firefox

Starting with 2.7.6, Firefox checks this repository’s [update feed](./updates.json) for signed updates. To check now, open `about:addons` and choose **Check for Updates** from the gear menu.

To manually update:
1. Download the latest **Mozilla-signed** `PMT-Firefox.xpi`.
2. Open `about:addons` → gear icon → **Install Add-on From File…** and select it.
3. Confirm the update if prompted.

To check the installed version, open `about:addons` and select **HLTV Post-Match Thread Tool**.

## Repository Layout

```text
PMT/
├── README.md
├── PMT-Firefox.xpi           # Mozilla-signed Firefox installer
├── updates.json              # Firefox update feed for the signed installer
├── new_format/
│   ├── DevLog.md             # Implementation history
│   ├── PMT-2.8.0.md          # Settings, migration and release notes
│   └── extension/            # Extension source code
└── old_format/               # Legacy format
```

## Preparing a Firefox release

1. Package the contents of `new_format/extension/` with `manifest.json` at the archive root and submit the ZIP to Mozilla for signing.
2. Save the signed add-on as `PMT-Firefox.xpi` in the repository root.
3. Check that the signed manifest and `updates.json` use the same add-on ID and version. Publish both files together so Firefox always downloads the advertised version.

## Notes

- The extension is designed for [r/GlobalOffensive](https://www.reddit.com/r/GlobalOffensive/).
- It uses publicly accessible HLTV and Liquipedia information and interacts with Reddit for submission and editing.
- An internet connection and access to the relevant websites are required.
- This is an unofficial community tool and is not affiliated with HLTV, Liquipedia, Reddit, or their respective owners.
