# Smart Steps ABA Management — Project Rules

## What this repo is (read this first — the repos were split 2026-08-12)

- **This repo (`izzwgg-arch/Smart-steps`)** is the **Smart Steps ABA Management
  platform** — a single Next.js 14 App Router app at the repo root (`app/`,
  `components/`, `lib/`, `prisma/`). It covers timesheets, payroll, insurance
  invoicing, analytics, reports, the email queue and community classes.
  Live at `https://app.smartstepsabapc.org` on server `66.94.105.43`.
- **`izzwgg-arch/aplus`** is a DIFFERENT product set — TWO apps:
  - **A+ Center Scheduling** (`client/` + `server/`) — clinic ops.
  - **Smart Steps ABA Tracker** (`smart-steps/`) — session data, goals,
    assessments.
  Both live at `https://app.apluscenterinc.org` on server `91.229.245.143`.
  Never commit their files here, and never commit this platform's files there.
- Pre-split state is preserved in branch `backup/pre-split-main` on each repo.
  The old layout had the A+ apps under `aplus-center-scheduling/`.
- **Naming trap:** `package.json` here still says `"name": "a-plus-center"` and
  many docs say "A Plus Center", but this repo is the ABA **Management**
  platform. `app/layout.tsx` metadata is the accurate one
  (`Smart Steps - ABA Management Platform`). Judge by path, not by product name.

## Rule 0: Task lifecycle (mandatory, every task)

**Start of every task:** read this file and any other relevant `.md` files in
the repo before doing anything else (Rule 1).

**Immediately after finishing every task** (no batching, no exceptions), in
this order:

1. **Commit** — `git add -A && git commit -m "<short description>"`.
2. **Push** — `git push origin main`.
3. **Deploy** — per Rule 5. Docs-only changes still get a `git pull` on the
   server clone (`/var/www/aplus-center`) to keep it in sync. Any change that
   touches `prisma/schema.prisma` is a migration deploy — see Rule 5.
4. **Update MD files** — per Rule 4. Fold doc updates into the task's commit
   whenever possible; if any are made after deploying, commit and push them
   too. The working tree must end clean.

## Rule 1: Read the MD files first

At the start of **every task**, before doing anything else, read this file and any
other relevant `.md` files in the repo. They are the source of truth.

This repo has ~80 root-level `.md` files, most of them historical one-task
records (`DEPLOY_*`, `*_FIX*`, `*_SUMMARY*`, `AGENT_HANDOFF_*`). They are NOT
all current — see "Documentation map" below for which ones to trust.

## Rule 2: Server access (SSH)

- **Server IP:** `66.94.105.43` (hosts Smart Steps ABA Management)
- **SSH user:** `root`
- **Private key (this machine):** `C:\Users\A Plus Server\.ssh\id_ed25519_smartsteps`

```
ssh -i "C:\Users\A Plus Server\.ssh\id_ed25519_smartsteps" -o IdentitiesOnly=yes root@66.94.105.43 "<command>"
```

`-o IdentitiesOnly=yes` matters: this machine also holds
`~/.ssh/id_ed25519` for the A+ server (`91.229.245.143`), and without the flag
ssh offers that key first.

Never generate a new key, never ask for a password, and never print or copy the
**private** key anywhere (not into files, commits, logs, or chat).

Server layout — **verified live on 2026-09-23** (hostname `vmi3008231`):

- App runs from `/var/www/aplus-center` under PM2 process **`aplus-center`**
  (id 0), started as `npm run start -- -H 127.0.0.1`, **fork mode, 1 instance,
  as user `root`**.
- **Port 3000.** `next-server` listens on `127.0.0.1:3000`; nginx proxies to
  `http://127.0.0.1:3000`. The `3001` in `smartsteps-abapc.nginx` is **stale** —
  that file is not the live config.
- **PM2 logs are at `/root/.pm2/logs/aplus-center-out.log` and
  `-error.log`** — NOT `/var/log/aplus-center/`. Those exist but were last
  written 2026-01-09; they are dead files from an older setup.
- nginx: `app.smartstepsabapc.org` on 443 with **certbot TLS**
  (`/etc/letsencrypt/live/app.smartstepsabapc.org/`), port 80 301-redirects to
  HTTPS. `client_max_body_size 25m`. Security headers come from
  `/etc/nginx/snippets/smartsteps-security.conf`.
- PostgreSQL on `localhost:5432`, database `apluscenter`, user `aplususer`.
- Runtime: node `v20.19.6`, npm `10.8.2`, PM2 `6.0.14`.
- Cron lives in **`lib/cron.ts`**, `TIMEZONE = 'America/New_York'`:
  - `INVOICE_GENERATION_SCHEDULE = '0 7 * * 2'` — Tuesdays 07:00 ET.
  - `SCHEDULED_EMAIL_CHECK_SCHEDULE = '* * * * *'` — every minute.
  `README.md`'s "Fridays at 4:00 PM ET" is **wrong**; the code is authoritative.
- **Date-only strings are a timezone trap.** The app runs with
  `TZ=America/New_York`, and payroll dates are stored as local midnight
  (`PayrollImportRow.workDate` = `05:00Z`/`04:00Z`). `new Date('2026-11-30')`
  is UTC midnight = Nov 29 7 PM in New York, so it shifts a day back. Parse
  `YYYY-MM-DD` with `new Date(y, m - 1, d)` instead. This is what dropped the
  last selected day (e.g. the 30th) from the per-employee payroll report until
  2026-12-01 (`parseDateRangeParams` in
  `lib/payroll/employeeMonthlyReportBuilder.ts`).
  Same trap in timesheet **edits** until 2026-12-03: `PUT /api/timesheets/[id]`
  saved the header `startDate`/`endDate` with `new Date('YYYY-MM-DD')` (UTC
  midnight) while POST and the entries used `parseDateOnly` (NY midnight), so
  every edited timesheet listed one day early (T-2050 showed Nov 21–26 for the
  week of Nov 22–27). Use `parseDateOnly` from `lib/dateUtils.ts` for any
  date-only value written to the DB. Timesheet header dates at `00:00Z` in the
  DB are rows saved by that bug.

**`deploy/pm2.config.js` does not describe the live process.** It specifies
cluster mode, 2 instances and `/var/log/aplus-center/*` logs; the live process
is fork mode, 1 instance, logging to `/root/.pm2`. Do not `pm2 start
deploy/pm2.config.js` on a whim — it would change the process topology. To
restart what is actually running, use `pm2 restart aplus-center`.

## The production clone — reconciled 2026-12-01

`/var/www/aplus-center` is a clone of **this repo** (`origin` =
`git@github.com:izzwgg-arch/Smart-steps.git`), on branch **`main`** tracking
`origin/main`, with an **empty `git status`**. GitHub `main` is exactly what
production runs.

How it got here (user-approved, 2026-12-01, commit `49de72b`):

- Until then the clone's `origin` was the **other** repo (`izzwgg-arch/aplus`),
  on `feature/ops-center-logging` at `fcc9e90`, a 5-commit history started from a
  2026-03-15 "production state" snapshot (`d745a2e`) that shares no history with
  this repo. It carried 50 uncommitted live files that existed in no repo:
  the whole **Ops Center** (`app/ops-center/*`, `app/api/ops/*`, `app/healthz`,
  `lib/ops-logger.ts`), **audit logging** (`createAuditLog`) in the clients,
  providers, invoices, payments, timesheets and audit-log routes, the
  **`AppEventLog`** schema model, and server-side edits to payroll, dashboard,
  roles and PDF code.
- Every server file was compared with `main` (line endings ignored). The live
  version won for all runtime code. `main` kept its own versions only for
  files with no runtime effect (README, docs, `package.json` test script,
  `tsconfig.json` excludes, `scripts/seed-permissions.ts`, `.gitignore`).
- The old remote is still there as **`aplus-old`**, and the old branches
  `feature/ops-center-logging` / `feature/system-ops-center` are still local on
  the server. Don't push to `aplus-old`.
- Junk files removed from the server tree (`middleware.ts.bak`,
  `verify_brach_may.js`) and a full source tarball are in
  `/root/deploy-backups/20261201_181200_reconcile/`. `/uploads/` (user email
  attachments) is now gitignored. It is user data and must never be committed,
  because **this repo is public** (GitHub serves it over HTTPS with no login).

### Parked: code that was in `main` but never deployed

`main` as of `6f61966` is preserved on branch
**`parked/undeployed-main-2026-12-01`**. These changes from it are **not** in
`main` and are **not** live. Each one needs its own reviewed deploy; check with
the user before reviving any of them:

- **Invoice numbering:** `lib/invoiceNumber.ts` (`nextInvoiceNumber`), its use
  in the invoice / generate-invoice routes and `lib/jobs/invoiceGeneration.ts`,
  plus `app/api/invoices/renumber/route.ts` and
  `scripts/renumber-invoices.ts`. Production still numbers invoices
  `INV-<year>-<count>`.
- **"A+ Center" link** in `components/DashboardNav.tsx`.
- **Payroll-run delete fix** `f39f5b4` (delete report artifacts first), in
  `app/api/payroll/runs/[id]/route.ts`.
- **Payroll run summary PDF without "Detailed Time Entries"** (`01f8b5e`,
  `lib/pdf/payrollRunSummaryReportHtml.ts` and its route). Production keeps the
  detailed section.
- Dev-machine variants of `app/api/payroll/import/save/route.ts` (date
  parsing), `lib/pdf/playwrightPDF.ts` (browser crash handling) and
  `components/timesheets/TimesheetForm.tsx` (`formatDateOnly` dates, more error
  logging). The server had its own fixes for the same problems; those are live.

## Rule 3: Git — commit and push after EVERY task

- **Repository:** `https://github.com/izzwgg-arch/Smart-steps.git`, branch `main`.

Immediately after **every completed task** (no batching):

1. `git add -A`
2. `git commit -m "<short description of the task>"`
3. `git push origin main`

**The working tree must always stay empty.** `git status` must be clean at the
end of every task. If you find uncommitted changes at the start of a task, commit
and push them first before starting new work — but check WHICH app they belong
to first (see "What this repo is"): A+ Scheduling and ABA Tracker files go to the
`aplus` repo, not here.

## Rule 4: Update the MD files after EVERY task

After finishing each task, update the appropriate `.md` file so the docs always
match reality (this file for build/run/deploy/server changes; `README.md` for
features). The MD update is part of the task's commit. If no doc change is
needed, say so explicitly in the task summary.

**Do not add another `DEPLOY_<THING>.md` or `<THING>_FIX_SUMMARY.md`.** That
habit is what produced the ~80-file sprawl. Update this file, `README.md`, or
the matching doc under `docs/ai-context/` instead.

## Documentation map (which docs to trust)

**Current / authoritative:**

- `CLAUDE.md` (this file) — rules, server access, deploy. Highest authority.
- `README.md` — features, stack, local setup, structure.
- `DEPLOYMENT_CHECKLIST.md` — first-time server setup steps, but it describes an
  older topology than what runs today (see Rule 5).

**Config files in this repo that do NOT match production** (verified
2026-09-23 — the live server is the only authority here):

- `deploy/pm2.config.js` — says cluster/2 instances and `/var/log/aplus-center`
  logs; live is fork/1 instance logging to `/root/.pm2`.
- `smartsteps-abapc.nginx` — proxies `3001` and is HTTP-only; the live site is
  certbot TLS on 443 proxying `3000`.
- `deploy/nginx.conf` — still a `your-domain.com` template, unused.

**Useful but partly stale:**

- `docs/ai-context/*` — a good working-rules set (`RULES.md`,
  `AI_WORKFLOW_RULES.md`, `REPO_HYGIENE.md`) whose **paths are pre-split**:
  they still reference `aplus-center-scheduling/...`, which no longer exists in
  this repo. Treat the *rules* as live and the *paths* as historical.
- `docs/ai-context/KNOWN_ISSUES.md`, `PERMISSIONS.md`, `DATA_MODEL.md` — mostly
  describe the **aplus** repo's apps, not this one.

**Historical — read for forensics only, never as instructions:**

- `AGENT_HANDOFF_*.md`, `NEXT_AGENT_*`, `HANDOFF_PROMPT.txt` — finished handoffs.
- `DEPLOY_*.md` / `DEPLOY_*.sh` / `DEPLOY_*.ps1`, `RUN_THIS_ON_SERVER.sh`,
  `EMERGENCY_FIX.txt`, `QUICK_FIX_SERVER.md`, `fix-*.sh`, `complete-*.sh`,
  `final-*.sh`, `ultimate-build-fix.sh` — one-off scripts for problems already
  solved. Do not run them blind; several assume a pre-split layout.
- `*_FIX*.md`, `*_SUMMARY*.md`, `*_COMPLETE*.md`, `*_STATUS*.md`,
  `commit_*.txt` — point-in-time records.

## Repo hygiene (known debt — do not "fix" unasked)

Tracked in git and shipped on every clone:

- Build/deploy archives: `aplus-center-deploy.zip`, `aplus-center-payroll.zip`,
  `aplus-rollback.tar`, `aplus-rollback-monday.tar`, `deploy-aplus-v3.tgz`,
  `deploy-smartsteps-analytics.tgz`, `ss_deploy2.tar.gz`,
  `payroll-report-deploy.tgz`, `deploy-invoice-renumber.zip` (~15 MB total).
- A built bundle `index-bundle.js`, and stray app files at the root that belong
  to the **other** repo: `AppointmentsPage.jsx`, `hebrewDate.js`,
  `holidayService.js`, `server-app.js`, `temp_working_version.ts`.
- `smart-steps-android-backup/` duplicating `smart-steps-android/`.

Per `docs/ai-context/REPO_HYGIENE.md`: inventory and confirm rollback need
first, remove only after explicit approval. Never treat an archive, backup dir,
or `*-backup` tree as source of truth outside a rollback.

## Secrets (security debt — flagged 2026-09-23)

The production PostgreSQL password for `aplususer` is committed in plaintext in
several tracked docs (`DATABASE_CONNECTION_GUIDE.md`,
`PRODUCTION_SERVER_DEPLOYMENT.md`, and others). Anyone with repo read access
has it, and it is in git history.

- **Never copy a real secret into a new doc, commit, log, or chat message.**
- Rotating it is a user decision: it means updating the DB role,
  `/var/www/aplus-center/.env`, and restarting PM2. Do not do it unprompted.
- `.env` and `.env*.local` are gitignored — keep it that way.

## Git line endings on this machine (2026-09-23)

Unlike the `aplus` repo, this clone has **no** `core.autocrlf` override in
`.git/config`, so the system setting (`autocrlf=true`) applies: git converts
CRLF to LF on commit, and the index is already almost entirely LF
(`git ls-files --eol` → 802 `i/lf`, 28 `i/-text`, 10 `i/none`). Normal editing
does not produce whole-file diffs here.

Still check `git diff --stat` before committing: a file showing every line
changed means an encoding or EOL flip, not a real edit. There is no
`.gitattributes` — do not add one without discussing it, since it would
renormalize the whole tree in one commit.

## Rule 5: Deploy (step 3 of the Rule 0 end-of-task sequence)

Production runs from `/var/www/aplus-center` under PM2 process `aplus-center`.
**Always confirm with the user before deploying**, and never deploy a change
that has not been built locally first (`npm run build`).

### Routine deploy (works since 2026-12-01)

Build locally first, commit and push to `main`, then:

```
ssh -i "C:\Users\A Plus Server\.ssh\id_ed25519_smartsteps" -o IdentitiesOnly=yes root@66.94.105.43 "cd /var/www/aplus-center && git status --porcelain | grep -q . && echo 'STOP: uncommitted changes on the server' || (git pull --ff-only origin main && npx prisma generate && npm run build && pm2 restart aplus-center && sleep 5 && curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/)"
```

- **Stop if `git status` is not empty.** That means someone edited files on the
  server again. Find out what changed and get it into the repo first; never
  discard it.
- Expect **307** at the end (the NextAuth redirect to `/login`). Then follow it:
  `curl -sL` must end at `/login` with **200** and the title
  `Smart Steps - ABA Management Platform`.
- Add `npm install --legacy-peer-deps` before the build **only** when
  `package.json` / `package-lock.json` changed in the pull. `--production` is
  wrong for this app: `npm run build` needs devDependencies (`typescript`,
  `tailwindcss`, `autoprefixer`, `postcss`, `prisma`). Several older docs get
  this wrong.
- Before a risky deploy, back up: `cp -a .next /root/deploy-backups/<ts>/next-backup`,
  and `sudo -u postgres pg_dump -Fc apluscenter` if the data could be affected.
- Confirm the new code is in the running build (`grep -rl '<new symbol>'
  .next/server`) and that `/root/.pm2/logs/aplus-center-error.log` stops growing
  while idle.
- The server's files are LF now (git checks them out without `autocrlf`). Do not
  copy files in by hand any more; that is what created the drift.

`npm run postbuild` runs automatically after `build` (it runs
`create-prerender.js` and `copy-pdfkit-fonts.js`). A build that skips it
leaves PDF generation without fonts.

`Failed to find Server Action "x"` errors right after a restart are **expected**.
They come from browser tabs still holding the previous build's action IDs and
clear on refresh. Judge them by whether the log keeps growing, not by presence.

### Deploy history

- **2026-12-30 (later)**: a timesheet with an SV mismatch can no longer be
  approved (`d9ecfb5`) — the approve is refused with the mismatched days
  listed; until then it only warned with an "Approve anyway" option. User
  asked for the hard block the same day. No schema or package change. Backup:
  `/root/deploy-backups/20261230_svblock/`.
- **2026-12-30**: SV mismatch flag now also marks BCBA timesheets that are
  missing a therapist's SV (`8bc3fd7`), user-approved, no schema or package
  change. User decided the same day: SVs whose two timesheets name different
  BCBAs stay unflagged. Backup:
  `/root/deploy-backups/20261230_160510_svmismatch/`.
- **2026-12-29**: scanned Medicaid statements (`64a523f`) and the "SV mismatch"
  flag (`052efb3`, finished 2026-12-22), user-approved, no schema change, three
  new packages (`npm install --legacy-peer-deps`, then
  `git checkout -- package-lock.json`). Checked with the reading code run on the
  server: a 57-line scan in 77 s, a 208-line one in 182 s, both equal to their
  printed totals, about 2.5 GB of memory while reading. Not clicked through in
  the live page. Backup: `/root/deploy-backups/20261229_222107_scanned_statements/`
  (`.next` and the commit).
- **2026-12-14 (later)**: "Date differs" pairing of a payment under a nearby
  date with its unpaid timesheet (`3ba3c70`), user-approved, no schema or
  package change. Backup: `/root/deploy-backups/20261214_193533_datediffers/`.
  The old process served requests while `npm run build` rewrote `.next`, which
  logged a few `MODULE_NOT_FOUND` (forgot-password, `_error`) before the
  restart; harmless, nothing after it.
- **2026-12-14**: "Download report" (Excel: what was not paid) on Insurance
  payments -> Paid and not paid (`b6ca708`), user-approved, no schema or
  package change. Backup: `/root/deploy-backups/20261214_190017_notpaidreport/`.
- **2026-12-10 (late)**: insurance-payments page shows what it actually received
  when an answer cannot be read (`6b506cd`), user-approved, routine. Backup:
  `/root/deploy-backups/20261210_223931_eoberror/`.
- **2026-12-10 (evening)**: roles with "Record payments" can upload insurance
  payment files (`b0ab313`), user-approved, no schema or package change. Backup:
  `/root/deploy-backups/20261210_201335_eobaccess/`.
- **2026-12-10**: insurance payments (`f567b2c`) and supervision counted once
  (`18b39ba`), user-approved. The three `Remittance*` tables were created by psql
  before the restart and handed to the app's database user (`ALTER TABLE ...
  OWNER TO aplususer`; tables made as `postgres` are otherwise unreadable to the
  app). Backup (build + database dump):
  `/root/deploy-backups/20261210_192616_insurancepay/`. `npm install` on the
  server strips the `libc` lines from `package-lock.json`; that is cosmetic, put
  it back with `git checkout -- package-lock.json` or the next pull is blocked.
- **2026-12-08**: timesheet hours feed for the ABA Tracker
  (`/api/public/tracker/timesheet-usage`, see README) — routine deploy, no
  schema change. `TRACKER_API_TOKEN` was added to `/var/www/aplus-center/.env`
  (the Tracker holds the same value as `TIMESHEET_API_TOKEN` in its
  `.env.local`); changing it needs a `pm2 restart aplus-center` here AND a
  restart of `smart-steps` on the Tracker server. Never print it.
- **2026-12-08**: bulk timesheet PDF download as a ZIP (`f602a43`), plus the
  timesheet edit-date fix (`450da7d`, committed 2026-12-03 but not deployed
  until now; user-approved to ship together) — routine deploy. Backup:
  `/root/deploy-backups/20261208_194210_bulkpdf/`.
- **2026-12-01 (evening)**: per-employee payroll report now includes the end
  date (`e3a122a`) — routine deploy. Backup:
  `/root/deploy-backups/20261201_200604_payrollenddate/`.
- **2026-12-01**: reconciliation (above). Rebuilt from `49de72b` and restarted.
  Earlier the same day, authorization hours + the client Authorizations tab
  (`35f100a`) went out by targeted merge. Backups:
  `/root/deploy-backups/20261201_161509_authhours/`,
  `/root/deploy-backups/20261201_181200_reconcile/`.
- **2026-11-23**: admin-set-password fix (`dee786d`) and optional password on
  Create New User (`00803a1`), by targeted merge. Backups `..._setpassword/`,
  `..._createpassword/`.
- **2026-11-17**: timesheet unapprove (targeted merge). Backup `..._unapprove/`.
- **2026-09-23**: supervising BCBA (targeted merge).

The **targeted merge deploy** (fetch each server file, 3-way merge with
`git merge-file`, upload, check that `git status --porcelain | wc -l` grew by
exactly the files sent) was the only safe method while the clone tracked the
wrong repo. It is not needed any more. If the server ever drifts again, that is
the procedure to fall back on. **Line-ending check:** use `file <path>`, not a
`grep` for CR in Git Bash, which misreported LF files as CRLF on 2026-12-01.

**`Failed to update scheduled job record for INVOICE_GENERATION` — fixed
2026-11-23.** It was Prisma P2022: the schema had `ScheduledJob.metadata` but
the live table did not. The column was added via psql
(`prisma/migrations/add_scheduled_job_metadata.sql`, user-approved; DB dump at
`/root/deploy-backups/20261123_190558_scheduledjob_metadata/`). If the error
shows up again it is a new problem, not the old noise. It never blocked the
Tuesday invoice job, which runs before that record is written. Two things left
as they are: the row's `schedule` text still reads `0 16 * * 5` because
`updateScheduledJobRecord` never rewrites it (cosmetic; the real schedule is
the constant in `lib/cron.ts`), and the Tuesday runs from 2026-10-13 to
2026-11-17 all logged `0 invoice(s) created for 0 client(s)`. Invoices are
being created manually on other days; whether that is intended is unconfirmed.

**Insurance payments needs its tables BEFORE the new code runs** (done in
production 2026-12-10; this matters for any other database):
`prisma/migrations/20261210000000_remittance_statements/migration.sql` (three new
tables, idempotent). The Tracker feed queries them, so restarting without them
breaks the Tracker's hours. `package.json` changed too (`pdfjs-dist`, pinned to
5.6.205 because 5.7 needs Node 22), so the install step is required.

**Reading scanned statements** (`lib/remittance/scanText.ts`, 2026-12-29) uses
`@napi-rs/canvas`, `tesseract.js` and `@tesseract.js-data/eng` (exact versions,
no schema change, no system packages). So its first deploy needs the full
`npm install` too. Things that cost time and must stay as they are:

- All three plus `pdfjs-dist` stay in `serverComponentsExternalPackages`.
- `createWorker` needs its `errorHandler`: without one an OCR failure is thrown
  where nothing can catch it, or is waited for forever.
- `@napi-rs/canvas` applies the current transform to `putImageData` (browsers do
  not). Reset it first, or half the page is painted over.
- pdf.js can have only ONE file open in the process: closing one empties shared
  caches and silently freezes any other being drawn. Every use goes through
  `withPdfjs()` (`pdfText.ts`); found because the page's own repeat requests
  stopped the scan they were waiting for.
- One scan is read at a time and the result is kept in memory for an hour, keyed
  by the file's hash: preview answers 202 `{ reading: true }` after 50 s (nginx
  gives up at 120 s) and the page asks again. This relies on the app being ONE
  process (PM2 fork mode).
- Never accept a scan on fewer than two agreeing readings, or without the
  printed total and claim count matching.

### If the change includes a Prisma migration

**`prisma migrate deploy` is NOT usable on this server (verified 2026-09-23).**
The production database has **no `_prisma_migrations` table** — it has never been
managed by `prisma migrate`. With no baseline, `migrate deploy` would try to
apply the entire `prisma/migrations/` history against an already-populated
database: it will fail, and it can do damage. Baselining the DB
(`prisma migrate resolve --applied ...` for every existing migration) is a
separate task that needs explicit approval.

Until that is done, apply a schema change to production as a **single idempotent
SQL statement via `psql`**, then regenerate and rebuild:

```
ssh ... root@66.94.105.43 "sudo -u postgres psql -d apluscenter -f /tmp/<change>.sql && cd /var/www/aplus-center && npx prisma generate"
```

Guard every statement so re-running is harmless: `ADD COLUMN IF NOT EXISTS`,
`CREATE INDEX IF NOT EXISTS`, and a `pg_constraint` existence check before
`ADD CONSTRAINT`. Still **never `prisma db push`** — it drops columns to match
the schema. Confirm any schema change with the user first
(`docs/ai-context/RULES.md` lists migrations as high-risk/no-go without explicit
approval).

### `AppEventLog` is in this repo now (since 2026-12-01)

The server used to have an `AppEventLog` model (Ops Center event logging,
`@@map("appeventlog")`) that no repo had. It is now in `prisma/schema.prisma`
here, and the `appeventlog` table exists in the live database. Keep it: the
Ops Center logging code (`lib/ops-logger.ts`) depends on `prisma.appEventLog`.

### First-time setup on the server

See `DEPLOYMENT_CHECKLIST.md`. In short: `/var/www/aplus-center` for the app,
`/var/log/aplus-center` for logs, `.env` with `DATABASE_URL`, `NEXTAUTH_URL`,
`NEXTAUTH_SECRET`, `NODE_ENV=production`, `TZ=America/New_York`, then
`pm2 start deploy/pm2.config.js && pm2 save && pm2 startup`.

Note `deploy/pm2.config.js` parses `.env` itself and merges it into the PM2
env, so PM2 does not need a dotenv preload — but it does mean **`.env` changes
only take effect on `pm2 restart`/`startOrReload`**, not on a rebuild.

**That checklist describes a setup that is not what runs today** (it predates
the live process — see Rule 2). Treat it as first-time-install reference only,
and never run its `pm2 start deploy/pm2.config.js` against the live server
while `aplus-center` is already online.

### Verify and roll back

Verify: `pm2 status` (process `online`, restart count not climbing),
`pm2 logs aplus-center --lines 30`, and `https://app.smartstepsabapc.org`
returns 200 with real content. A stale asset can still answer 200 off the SPA
fallback — check the BODY, not just the status code.

Rollback: the Next.js build output is `.next/`. Back it up before deploying
(`cp -a .next /root/deploy-backups/<ts>/next-backup`), and restore that
directory plus `pm2 restart aplus-center` to revert. A code rollback is a
`git revert` pushed to `main` followed by the routine deploy. Don't
`git checkout <sha>` on the server: that leaves it off `main`.
