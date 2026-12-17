# ASR Report Pills

A small Chrome extension for researchers who file reports through the
[Apple Security Research](https://security.apple.com/reports) portal. It adds status pills, sorting and a
status history to the "My Reports" sidebar, styled to look like part of the portal.

**Author:** Jasminder Pal Singh (WSP, Kotkapura, Punjab)

## Why I built it

When you have dozens of open reports, the portal's sidebar is one long list. It shows each report's
*current* status, but not:

- how many reports are in each stage (Received, Reviewing, Reproduced, Duplicate, …);
- which reports changed **recently**, and from what to what;
- **when** a report moved, or how long it sat in a stage.

I was checking the portal several times a day and keeping that history by hand. This extension does it
automatically every time the list is on screen, so a status change is never missed and the timeline of each
report is always there.

## Features

- **Status pills** under Open / Closed / Drafts with a count per status. Click a pill to filter; *All* resets.
- **Sort:** *Actual* (the portal's own order) · *Changed* (most recent status change first) · *Status* (grouped by stage).
- **Per-report line:** the last transition and when, e.g. `Received → Reviewing · 2h ago`. A green dot marks
  changes in the last 24 hours. Duplicates show whether Apple matched an *internal* finding or *another researcher*.
  Hover for the full history.
- **"Checked HH:MM":** when the list was last read.
- **Report page:** a *Status history* card with every recorded transition, timestamped, plus the last-checked time.

## How it works

- A content script runs only on `security.apple.com`. When the reports list is on screen it reads each row's
  report ID and status (what the page already shows) and stores
  `{status, first seen, last checked, transitions[]}` in `chrome.storage.local`.
- A change is recorded with the time the portal **showed** it, not Apple's internal change time, so the more
  often you open the portal, the more precise the history.
- Sorting uses CSS `order`; the portal's own elements are never moved or modified beyond adding a small line.
- Optional: copy `seed.example.json` to `seed.json` to import changes you already knew about.

## Privacy

- No network requests, no analytics, no external code. Nothing leaves your browser.
- Data lives in this Chrome profile's extension storage. Removing the extension deletes it.
- Permissions: `storage`, and access to `security.apple.com` only.

## Install

1. Download or clone this repository.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the repository folder.
4. Open (or reload) https://security.apple.com/reports.

## Build it yourself

Don't want to install someone else's extension? [PROMPT.md](PROMPT.md) has a ready-made prompt you can give
your own AI coding assistant (for example Claude) to build an equivalent extension from scratch.

## Disclaimer

Not affiliated with or endorsed by Apple. It only reorganises information already shown to you on your own
portal pages, and may need updates if the portal's layout changes.

## License

MIT © 2026 Jasminder Pal Singh (WSP, Kotkapura, Punjab)
