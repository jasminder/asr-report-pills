# Build it yourself with an AI assistant

Prefer not to install someone else's extension? Paste the prompt below into your own AI coding
assistant (for example Claude) and it will build an equivalent extension from scratch.
The portal layout details are from December 2026; if the page has changed, ask the assistant to
check the selectors in DevTools first.

````text
Build me a small Chrome extension (Manifest V3, plain JavaScript, no build step, no libraries) for the
Apple Security Research portal at https://security.apple.com/reports. It should look like a native part
of the portal's dark sidebar, not an add-on.

What it adds
1. Status pills under the Open / Closed / Drafts switch: "All" plus one pill per status found in the
   list (Received, Reviewing, Need more info, Reproduced, Resolved, Duplicate, Closed), each with a
   count and a small coloured dot. Clicking a pill filters the list; "All" resets.
2. A small sort switch next to a "Checked HH:MM" label: Actual (portal order) · Changed (most recent
   status change first) · Status (grouped by stage). Remember the choice.
3. Under each report title, one muted line: the last status change and when, e.g.
   "Received → Reviewing · 2h ago", with a green dot if it happened in the last 24 hours. For
   Duplicates, add "internal" or "other researcher" (read from the status element's title attribute).
   Hover shows the full history. If no change is known yet: "Tracking since <date>".
4. On a report's page, a compact "Status history" card listing every recorded transition with
   timestamps (newest first), "Tracking since …", and "Now <status> · last checked <time>".

How to record
- Each time the reports list is on screen, read every row's report ID (OE…) and status, and keep per
  report: status, title, firstSeen, lastChecked, lastChange, transitions[{from, to, at}].
- When a stored status differs from the one shown, append a transition with the current time.
- Store everything in chrome.storage.local. No network requests, no analytics, nothing leaves the browser.
- Store times as UTC ISO strings and compare them as Date values (not as strings).
- Optional: if a seed.json file exists in the extension, import its transitions once (git-ignore it).

Portal DOM (verify in DevTools; it may change)
- Sidebar list: .items-column > .items-controls (search + sort icons), then .items-container
  containing button.item rows.
- In each row: .item-title, .item-padded-content, and .item-id with two child divs: [0] the OE
  number, [1] the status text (its title attribute holds Apple's longer status note).
- Open/Closed/Drafts: .tabnav-link (the active one has class "current").
- Report page: .item-container holds .item-details-callout (title), .item-timeline-center-container
  (absolutely positioned) containing .item-timeline (a flex column), and .item-comment-new
  (absolutely positioned).

Gotchas to handle
- The page's Content Security Policy blocks inline style attributes in HTML strings: give colours
  via CSS classes in content.css (e.g. .s-reviewing { --c: #ffd60a; }), not style="...".
- Never move or re-order the portal's own nodes (it re-renders them). Make .items-container
  display:flex; flex-direction:column and sort by setting element.style.order.
- The timeline is absolutely positioned. Append the history card INSIDE .item-timeline as its
  last child, or it will overlap the timeline.
- The portal is a single-page app: use a MutationObserver (debounced ~250 ms) to re-apply the UI,
  and only write to the DOM when the content actually changed, to avoid loops.
- Escape any text you insert as HTML.

Look and feel
- System font (system-ui / -apple-system). Sidebar greys: control background rgb(29,29,30),
  hover rgb(44,44,46), active segment rgb(54,54,56), text rgb(245,245,247), muted rgba(245,245,247,.5).
  Selected pill: light background (rgb(245,245,247)) with black text. Pills 28px high, fully rounded,
  wrapping onto multiple lines. Status colours: Received #8e8e93, Reviewing #ffd60a, Reproduced #30d158,
  Need more info #ff9f0a, Duplicate #bf5af2, Resolved #64d2ff, Closed #636366.

Deliver: manifest.json (permissions: storage; host: https://security.apple.com/*), content.js,
content.css, README.md with install steps (chrome://extensions → Developer mode → Load unpacked).
````

Original extension and prompt by Jasminder Pal Singh (WSP, Kotkapura, Punjab).
