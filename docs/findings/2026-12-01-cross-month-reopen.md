# Reopen November across the month boundary (until 2 Dec)

Date: 2026-12-01 · Branch: `feat/cross-month-reopen` · Base: `04b40e6` (master)

## Business goal

November's window closed Sat 29 Nov 09:00 PKT with 6/24 responses (the morning's links
were dead for ~9 hours and the resend only had ~33 h). Amna asked, on 30 Nov 23:5x PKT, to
reopen November and close it on 2 Dec. The 18 unused November links in people's inboxes
should simply work again; no new emails.

## Current behaviour + evidence

- Overrides are keyed to `currentCycle(now)` — the calendar month — and `windowState`
  only consults the override for that month (`src/cycle.js:47-50` @ 04b40e6). At
  00:00 on 1 Dec the live cycle became `2026-12`, so a November override would be
  ignored, and November tokens (`tokens.cycle = '2026-11'`) rejected at the door
  (`server.js:167,172`: `row.cycle === win.cycle`).
- The window endpoint refused `until` outside the current month (`server.js:395`,
  review-requested guard from PR #1) — correct for the old model, blocking here.
- Tokens were minted with `currentCycle()` (`server.js:369`, `src/mailer.js:218`) —
  during a cross-boundary reopen they would be minted for the wrong month.

## Change (smallest safe design)

- `src/cycle.js`: `prevCycleOf` / `nextCycleOf`; `windowState` first checks for an
  unexpired, **timed**, `open` override on the previous month and, if present, reports
  that month as the live window (`closes = until`). Untimed overrides do not carry over.
- `server.js` `POST /api/admin/window`: optional `cycle` (current or previous month);
  `until` must be before the next month's automatic open (27th 09:00) so two months can
  never be live at once. Token minting, recipients counts and the legacy email-send
  endpoint use `windowState().cycle`.
- `src/mailer.js`: `sendInvites` mints for `windowState().cycle`.

Out of scope: UI for overrides; reminder emails.

## Verification

Unit (fixed clocks, isolated DB, `DEMO_MODE=false`):
```
PASS  prevCycleOf/nextCycleOf
PASS  1 Dec: window is NOVEMBER, open, override, closes==until
PASS  30 Nov (same month): November open via override
PASS  2 Dec 23:60+: back to DECEMBER, closed, auto
PASS  27 Dec 10:00 PKT: December auto window open as normal
PASS  untimed November override on 1 Dec: ignored (December, closed)
PASS  cleared: December closed
```
Live local instance (port 8092, real clock 1 Dec):
```
before : cycle 2026-12 open False
cycle 2026-10 -> HTTP 400 · until >= 27 Dec 09:00 PKT -> HTTP 400
reopen Nov until 2 Dec 23:59 PKT -> cycle 2026-11 open True mode override closes 2026-12-02T18:59:00.000Z
minted token cycle: 2026-11 · token valid at door: True
email preview deadline: Closes Wednesday, December 2 at 11:59 PM
clear -> cycle 2026-12 open False
```

## Production runbook

1. Deploy. 2. `POST /api/admin/window {cycle:'2026-11', state:'open', until:'2026-12-02T18:59:00Z'}`.
3. Verify `/api/meta` → cycle 2026-11, open, override, closes 2 Dec 18:59Z; Nov overview
   shows 6 responses; unused Nov links accepted at the door (mint 1 test token, check state).
4. Nothing to do on 2 Dec — expires by itself; December's automatic window is untouched.

Rollback: `POST /api/admin/window {cycle:'2026-11', state:null}`; code: revert PR.

## Production execution — 2026-12-01 ~00:30 PKT (builds 25d4611f → 193f8f84)

```
before : cycle 2026-12 open False mode auto
POST /api/admin/window {cycle:'2026-11', state:'open', until:'2026-12-02T18:59:00Z'}
  -> cycle 2026-11 open True mode override closes 2026-12-02T18:59:00.000Z
overview under the reopened window: cycle 2026-11 | responses 6 / 24 | links 25 used 6 opened 8
minted a test token -> cycle 2026-11 | valid at door: True | window closes 2026-12-02T18:59:00Z
after the hardening redeploy: cycle 2026-11 | open True | mode override | closes 2026-12-02T18:59:00.000Z
```
No emails sent; the 18 unused November links simply work again.

## Independent review → fixes applied (second deploy)

1. Opening without an explicit `cycle` could have targeted the NEW calendar month during
   a reopen (December opened early → next tick mails the roster). Now: `state:'open'`
   requires `cycle`; close/clear default to the live window's month.
2. Previous-month `open` without `until` was a silent no-op → now 400.
3. `sendInvites` takes the window's `cycle` from the caller so a send is pinned to one month.
4. Peer-feedback tokens (dormant module) mint for the live month too.
Local checks after fixes: open-without-cycle → 400; prev-month-without-until → 400;
prev-month-with-until → 200 and window = 2026-11 open; clear-without-cycle → November
override cleared, December closed. Unit suite 7/7.

## Not verified / open

- Second stray unused test token for 2026-11 (raw value not kept); expires with the window.
- Cloud Run TZ (`Asia/Karachi`) assumed for the 27th 09:00 arithmetic; set at deploy time, not re-read today.
