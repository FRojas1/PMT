# PMT 2.8.0

PMT now has a team editor and separate settings for live match discussions (LMTs) and post-match threads (PMTs). Open the extension’s settings from the add-on manager, or click the toolbar icon outside an HLTV match page. On a match page the icon still generates a thread.

## Try it safely

1. In a separate Firefox profile, install the [signed add-on](../PMT-Firefox.xpi) from `about:addons` → gear menu → **Install Add-on From File…**. In Chromium use **Load unpacked** and select [the extension folder](./extension/).
2. In **Scheduler**, turn off both automatic submission switches. On a fresh install both start on, as in 2.7.8. Set a test destination in **General** and save changes before scheduling anything. A scheduled submission with automatic submission off still fills the Reddit form. These switches control initial submission. An existing published job can still edit its thread.
3. In **Teams & aliases**, edit Inner Circle or add a new team. Enter the HLTV name and comma-separated alternatives, then choose **Apply**. Use **Check a match** to compare two names against your draft. Select **Save changes** to activate the draft across all tabs.
4. To try a standalone LMT, turn off **Live threads → Schedule a post-match thread**, save and schedule a new match. You can still add a PMT separately. An explicitly scheduled PMT stays in place. Check **Scheduled threads** to inspect or cancel the workflow.

## Team names

- Names are matched after normalizing punctuation, accents, case and common team words. Avoid generic abbreviations shared by different rosters. Conflicting entries are rejected. The same mappings are used for roster checks, bracket opponents and logo lookups.
- PMT tries the HLTV spelling and alternative names in order. Editing aliases bypasses the previous failed search. A pinned Liquipedia team page must still pass the name check. **Skip Liquipedia** keeps that team on HLTV data. This can help when a page does not exist.
- Set a Reddit display name to change the generated text. Display names do not count as alternate identities. Enter only the logo code, such as `navi`. The built-in logo table and blocked-term checks remain active.
- **Restore** on a modified built-in team brings back its original aliases. **Export teams** transfers custom entries and built-in changes. Import replaces that list in the draft. Save to confirm or discard to revert.

## Scheduler and content

| Setting | Initial behaviour |
| --- | --- |
| Error handling | Automatic recovery retries temporary failures and can continue without optional data. Require intervention pauses the affected operation. Custom exposes ten separate rules. |
| Live discussion | Prepare 30 minutes early. Check for the real veto every minute starting five minutes before play. Update LIVE and finished maps. Monitor for up to 18 hours after publication. |
| Linked discussions | Schedule a PMT with the LMT and add its confirmed Reddit link when the match ends. Standalone LMTs close with the result. |
| Post-match statistics | Wait up to one minute for missing statistics. After automatic submission, look for delayed stats every minute for up to an hour and verify the final post after ten minutes. |
| Thread content | Separate PMT and LMT columns control available sections. The match heading and result remain. Social links require the team section. |
| Resource use | Process one match at a time with a three-second gap. Low memory mode starts off. When enabled it releases an inactive, unpinned HLTV watcher whose next check is at least five minutes away. |
| Notifications | Publication, edits, intervention and failure are enabled. Match start and queue completion are optional. |
| History | Keep finished jobs for seven days, five generation logs and 100 history lines per job. Jobs needing attention stay available. |

**Advanced** also controls timeouts, failed lookup cooldowns, watch failure limits, flair selectors and manual edit protection. Keep manual edit protection enabled to preserve changes made on Reddit. An unconfirmed submission requires checking the subreddit before authorizing a retry. The scheduler checks edit ownership and protects unsaved drafts.

Existing 2.7.8 jobs retain their destination, flair, pairing and recorded submission state. Existing timers already recorded for a published thread can continue until their saved deadlines. A previous auto-submit choice initializes both new switches. Valid old logo entries appear in the team editor. Save once to write the new settings format.

**General → Export settings** includes custom team rules. It excludes scheduled jobs, run logs, cached pages and submission state. Import and restore are staged until you save. Settings use browser sync storage with limits checked before saving.

## Source and release

The [source manifest](./extension/manifest.json), [signed Firefox installer](../PMT-Firefox.xpi) and [update feed](../updates.json) all target **2.8.0**. The Firefox ID, permissions and self-hosted update URL are unchanged. Publish the installer and feed together. See the [release checklist](../README.md#preparing-a-firefox-release) for packaging instructions.

## Release checks

In a clean Firefox profile, confirm the installed add-on reports **2.8.0**. Under **Teams & aliases**, check that **WhiteBIT** and **WBT** match. Turn off automatic live submission and PMT pairing, save and reload. Confirm that both choices persist without changing the post-match submission switch. Turn off both submission switches before testing a schedule.

For Firefox manifest validation use `addons-linter --self-hosted new_format/extension`. Two compatibility warnings also appear on 2.7.8. Firefox uses background scripts and ignores Chromium’s service worker key. The data collection declaration is supported on Android starting at Firefox 142, while the desktop minimum remains 140.
