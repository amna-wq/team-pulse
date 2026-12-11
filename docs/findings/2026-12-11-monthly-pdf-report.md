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

## Rollback

Scheduler: `gcloud scheduler jobs pause team-pulse-report`. Code: revert PR; the
`report_log` table and Sheet tab are harmless. `REPORT_EMAILS` unset disables sends.
