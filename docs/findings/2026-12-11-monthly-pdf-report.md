# Monthly PDF report, emailed to management after each window closes

Date: 2026-12-11 · Branch: `feat/monthly-pdf-report` · Base: `8b58e21` (master)

## Business goal

Khalid, Amna and Hira get the month's result without opening anything: when a
window closes, a PDF (every month to date — scores, trends, blockers, motivation,
every comment, private-concerns appendix) lands in their inbox. Replaces the
hand-built report of 2026-12-11. Test path: send to amna@ only until approved.

## Current behaviour + evidence

- The report existed only as a one-off generator in the (ephemeral) scratchpad,
  driven from `/api/admin/overview` JSON; nothing in the app could produce or
  email a PDF. `src/mailer.js:36-58` built text+HTML MIME only (no attachments).
- The container (`Dockerfile` @ 8b58e21) has no browser; the generator relied on
  the Mac's Chrome for Testing.
- The Sheet mirror created tabs only at spreadsheet creation (`src/sheets.js:54`);
  a new mirrored table would fail every sync.

## Change

- `src/aggregates.js`: `shuffle` + `cycleAggregates` moved out of `server.js` (shared).
- `src/report.js`: `buildReportHtml({minResponses})` from the DB (months under the
  floor show count only), `renderReportPdf()` via `playwright-core` + Chromium
  (`CHROMIUM_PATH`; falls back to common paths). Free text shuffled per render.
- `src/mailer.js`: `buildMime` supports attachments (multipart/mixed wrapping the
  alternative part); SMTP path passes attachments; `sendReport({to, cycle, pdf, stats, test})`.
- `server.js`: `report_log` (claim-first, flushed to the Sheet before sending; a
  failed send releases the claim; a reopen deletes the row so the month re-reports
  after its new close); `reportTick(now)` checks previous + current month against
  `effectiveClose` (auto close or timed-override expiry); `POST /api/cron/report`
  (X-Cron-Secret); `POST /api/admin/report/send-test {to}`; `GET /api/admin/report.pdf`;
  hourly internal tick only when self-hosted (no CRON_SECRET).
- `src/db.js`: `report_log` table. `src/sheets.js`: mirrors `report_log`; `ensureTabs`
  creates missing tabs once per boot.
- `Dockerfile`: `chromium` + fonts; `CHROMIUM_PATH=/usr/bin/chromium`. Cloud Run memory 1Gi.
- `package.json`: `playwright-core` dependency.
- Cloud Scheduler `team-pulse-report`: daily 09:30 Asia/Karachi → `/api/cron/report`
  (idempotent; acts only when a month has closed and not been reported).

## Verification

Local (Mac Chrome via CHROMIUM_PATH, local demo DB):
```
pdf bytes: 449246 | starts with %PDF: true | took 3827 ms | pages: 21 | cover ok: True
MIME: multipart/mixed + alternative | To: b@x, c@x | attachment r.pdf | bytes roundtrip: True | html part ok
node --check: server.js src/report.js src/mailer.js src/sheets.js src/aggregates.js src/db.js — clean
```
Build `6e30117f` (Chromium in image) SUCCESS; deployed with `--memory 1Gi`, `REPORT_EMAILS=amna@k-brands.com`.

Production acceptance (2026-12-11 21:55 PKT):
```
1) POST /api/admin/report/send-test {to: amna@} -> {"ok":true,"to":"amna@k-brands.com","cycle":"2026-11","bytes":327295}
2) POST /api/cron/report (secret)            -> {"ok":true,"sent":"2026-11","to":1}     <- scheduled path, amna only
3) POST /api/cron/report again               -> {"ok":true,"skipped":"nothing due"}      <- idempotent
4) GET  /api/admin/report.pdf                -> HTTP 200 | 327877 bytes | application/pdf | 20 pages
5) Sheet: report_log tab auto-created; row ["2026-11","2026-12-11T16:54:56.917Z","amna@k-brands.com"]
```
Cloud Scheduler `team-pulse-report`: `30 9 * * *` Asia/Karachi, ENABLED, next run 2026-12-12 04:30Z.

## Not verified / open

- Delivery into the inbox (Gmail Sent folder is the audit source); Amna to confirm the two
  test emails and the PDF rendering in a mail client.
- `REPORT_EMAILS` still amna-only; switching to the three recipients is a one-line env
  change. November (2026-11) is already claimed with amna as sole recipient — Khalid and
  Hira would need a manual send-test for November; December onwards is automatic.
- Chromium memory headroom on Cloud Run observed only for a 20-page report.

## Revision 2 (same day): one month per report, minimal email, no padding, no long dashes

Amna's review of the first test send: "send the report of that month not all month
report ... nov survey only; make email really cool html based minimal; make report
good, fix the extra spaces, don't add long dashes."

Changes on top of `e958592`:

- `src/report.js` rewritten as a single-month report: `buildReportHtml({cycle, minResponses})`,
  `renderReportPdf({cycle, ...})`, `latestCycle()`, `monthHeadline(cycle, min)` (the numbers
  the email shows, computed the same way as the PDF). Compact header band on page 1
  instead of a cover page; no forced page breaks anywhere (the private-concerns appendix
  flows after the last section with `page-break-inside: avoid` on its heading). Scores
  carry the change vs the previous month (only when that month is above the floor).
  Noise entries ("no", ".", "n/a") are dropped from comments, write-ins and concerns.
  Plain punctuation only (no em/en dashes in source or generated markup).
- `src/mailer.js` `sendReport({to, cycle, pdf, headline, test})`: minimal table-based HTML
  (navy header with the month, three tiles: responses / % of the team / mood out of 10,
  strongest + weakest cards, "Full report attached" box); subject `Team Pulse: November
  2026 report`; attachment `Team Pulse November 2026.pdf` (ASCII name; the reviewer
  flagged the earlier em dash in the filename).
- `server.js`: `reportTick` renders and emails only the closed month it is claiming;
  `POST /api/admin/report/send-test {to, cycle}` and `GET /api/admin/report.pdf?cycle=`
  accept a month (validated `YYYY-MM`, default = latest month with responses).
- `.env.example` + `README.md`: `REPORT_EMAILS`, `CHROMIUM_PATH`, `/api/cron/report` documented
  (reviewer finding: zero mentions before).

Local verification (Mac, sample DB with 2026-04..08; prod data is not on the Mac):
```
node --check server.js src/report.js src/mailer.js            -> SYNTAX_OK
grep -n "—|–" src/report.js src/mailer.js (report/email code)  -> none in the new code
render 2026-08: pages 3 | page chars 1349 / 1391 / 635 (no near-empty page; was 4 pages with a 20% page 3 before the appendix break was removed)
render 2026-11 on the Mac: no responses locally -> short "No responses were recorded" page (expected here)
comment count 2026-08: db non-empty open_text 8 | cycleAggregates 8 | shown 7 (one noise entry dropped) | distinct 7
long dashes in generated HTML for 2026-08: 2, both inside respondents' own text (never rewritten)
```

Production acceptance, revision 2 (2026-12-11 22:15 PKT, build `4838a740`, revision `be-your-best-00024-848`):
```
1) POST /api/admin/login                                  -> 200
2) POST /api/admin/report/send-test {to: amna@, cycle: 2026-11} -> {"ok":true,"to":"amna@k-brands.com","cycle":"2026-11","bytes":108175}
3) GET  /api/admin/report.pdf?cycle=2026-11               -> HTTP 200 | 108255 bytes | application/pdf | 4 pages
   page chars 1371 / 2617 / 972 / 364 | long dashes per page: 0 0 0 0
4) GET  /api/admin/report.pdf?cycle=nov                   -> 400 (validation)
5) POST /api/cron/report (secret)                         -> {"ok":true,"skipped":"nothing due"}  (2026-11 already claimed; nothing resent)
```
Page 4 held one spilled private concern; quote density tightened afterwards (see below).

## Shipped (2026-12-30)

- Committed on `feat/monthly-pdf-report` (`73356f3` single-month report, `97d344c`
  resend endpoint) and opened **PR #4** on `amna-wq/team-pulse` (base `master`).
  Two subagent diff reviews, one per commit, both "OK to open PR"; the one P2 nit
  (malformed `to` array returning 500) is fixed in `97d344c`.
- Prod `REPORT_EMAILS` switched from amna-only to
  `hira@,khalid@,amna@` (revision `be-your-best-00026`). January 2026 onward goes
  to all three automatically.
- **Back-fill.** The Sheet `report_log` showed Nov sent 2026-12-11 and Dec sent
  2026-12-29T04:30Z (09:30 PKT), both to amna only. December auto-sent hours
  before the recipient switch. Added an optional `test` flag + multi-recipient
  `to` to `POST /api/admin/report/send-test` so a month can be re-sent as a real
  (untagged) report. Deployed (`be-your-best-00027-dkg`) and sent Nov + Dec to
  Khalid + Hira:
  ```
  send-test {to:[khalid,hira], cycle:2026-11, test:false} -> ok, 104905 bytes
  send-test {to:[khalid,hira], cycle:2026-12, test:false} -> ok, 96357 bytes
  ```
  Dec data: 7 responses (above the 5 floor); Nov: 10. `report_log` not rewritten
  (send-test does not log); the two months remain recorded there as first sent to
  amna, which is accurate.
- Note: prod `00027` was built from `9f57240` (pre-amend); the `String()` hardening
  in `97d344c` lands on the next deploy (PR merge). Functionally identical for all
  real callers.

## Rollback

Scheduler: `gcloud scheduler jobs pause team-pulse-report`. Code: revert PR; the
`report_log` table and Sheet tab are harmless. `REPORT_EMAILS` unset disables sends.
