# A Plus Center - ABA Timesheet, Analytics & Insurance Invoicing Platform

A comprehensive web application for managing ABA (Applied Behavior Analysis) operations including timesheets, analytics, and insurance invoicing.

## Features

- **User Management**: Role-based access (Admin/User) with scheduled activation
- **Dashboard**: Centralized view with navigation to all modules
- **Provider Management**: Manage ABA providers with signatures
- **Client Management**: Track clients and their insurance information
- **BCBA Management**: Manage Board Certified Behavior Analysts
- **Insurance Management**: Configure insurance rates (rate changes don't affect existing invoices)
- **Authorizations (hours and units)**: Insurance → Insurance Codes lists every
  authorization period (client, CPT code, service type, start/end date). Each one
  shows authorized, used and remaining **hours and units**, a usage bar, and a
  status: Running low (under 20% left), Used up, Over by N hrs, Ends in N days
  (within 14 days), Not started, Expired. The amount can be entered in hours or
  units; hours are converted to whole units using the insurance's unit length
  (`regularUnitMinutes`, or `bcbaUnitMinutes` when it applies to BCBA only;
  15 min fallback). Usage is counted from timesheet entries for that client,
  insurance and service type inside the date range (only entries from 2026-01-19
  onward — the backfill start in `lib/insuranceCodes/calcUsage.ts`). Each
  client's page (`/clients/[id]/edit`) has an **Authorizations** tab with the
  same view locked to that client, also reachable from the Clients list row
  menu. Admin / Super Admin only, like the API under `/api/admin/insurance-codes`.
- **Timesheet hours feed for the ABA Tracker** (2026-12-08):
  `GET /api/public/tracker/timesheet-usage?from=YYYY-MM-DD&to=YYYY-MM-DD[&clientIds=…]`
  returns timesheet hours per (client, service day, service type, invoice), with
  each invoice's number, status and last payment date, plus the client list. The
  Smart Steps ABA Tracker (other repo, other server) reads it to fill its
  Authorizations pages (used / billed / paid). Read-only. Protected by a shared
  secret: `TRACKER_API_TOKEN` in `.env`, sent as `Authorization: Bearer …`; with
  no token set the route answers 401 to everything. No signatures, notes or
  provider names leave this app. Service types use the Insurance Codes
  normalization (regular "DR"/"DC" → DirectCare, "SV" → Supervision; BCBA lines
  by their written type). A deleted or VOID invoice counts as not invoiced.
  Supervision entered by both the BCBA and the therapist is sent once
  (`lib/supervisionOnce.ts`, see "Supervision is deliberately recorded twice").
- **Insurance payments** (2026-12-10): Invoices -> **Insurance payments**
  (`/invoices/insurance-payments`, admins and any role with "Record payments",
  `invoices.payment`; a non-admin can remove only files they uploaded). The ABA
  Tracker's Authorizations page links here. Upload the PDFs the insurance
  issues and see, per child, day and CPT code, what was paid, denied or corrected
  next to the timesheets.
  - If an answer cannot be read (the office internet filter has replaced this
    app's answers with its own page before), the page says what it received
    instead of "check the internet connection" (`components/invoices/remittanceApi.ts`).
  - Reads **Medicaid (eMedNY) remittance statements** and **MVP "Claim Details"
    pages** (provider portal, printed to PDF, one claim each). A file is refused if
    any line cannot be read or the lines do not add up to the total printed on
    it; nothing is ever half-read.
  - **Scanned Medicaid statements work too** (2026-12-29), with every page in the
    scan (the days are often on the back). The pages are read 2 to 5 times with
    the picture prepared differently (`lib/remittance/scanText.ts`, on this
    server, nothing sent out); a value counts only when most readings agree, and
    the file only when the lines add up to the printed total AND number of claims
    (`scanParse.ts`). Takes a minute or two; the page keeps asking until it is
    done. A missing page is named. The person saving is asked to compare the dates
    with the paper, because no printed total covers dates. Scanned MVP pages and
    other letters are still refused.
  - Nothing is stored until **Save**. The PDF itself is never stored, only its
    lines (`RemittanceStatement`, `RemittanceLine`). The same file cannot be
    saved twice. Removing one takes its payments back out.
  - The insurance's ID for a child is linked to the client once
    (`RemittanceMember`). The first guess comes from which child's timesheets
    match the paid days; a person confirms it by saving. The ID is NOT kept in
    `Client.idNumber`, which prints on public invoices.
  - Paid is counted in **units** (15 min), not dollars: the insurance's rates
    are not this app's rates. A correction is a negative line plus a new one,
    so lines are summed. Supervision is entered by both the BCBA and the
    therapist but paid once, so it is compared once (97155).
  - **Invoices are not touched**: no payment rows, no status changes.
  - "Paid and not paid" tab: any date range, timesheets vs. paid per child.
    **Download report** there gives an Excel file for the same dates
    (`GET /api/insurance-payments/overview/report`, built by
    `lib/remittance/report.ts`): a Summary per child and code, a **Not paid**
    sheet (every day the timesheets show more than was paid, plus every denied
    line with the insurance's reason) and a **Paid, check timesheet** sheet
    (paid with no timesheet, or paid more). The view and the report share
    `loadOverview()`, so they always agree.
  - **Date differs** (2026-12-14): a payment entered under a different date than
    its timesheet shows twice, as "paid more" / "paid, no timesheet" on one day
    and "not paid" on another. `pairDateShifts()` in `compare.ts` pairs them
    when the extra paid units EXACTLY equal the units still unpaid on a day with
    the same code, at most `MAX_DATE_GAP_DAYS` (3) apart, nearest first. Both
    days then read "Date differs" with the other date, count as paid in the
    report, and land on its "Paid, check timesheet" sheet. Denied days are never
    paired. Not 7 days: children usually have the same hours on the same weekday,
    so a match exactly a week away is as likely chance (the first real statement
    had one). Upload review, saved files, the overview and the report all look
    3 days past their dates so a pair across the edge is found. Nothing is
    changed anywhere: someone corrects the timesheet or asks the insurance.
  - "No timesheet for this day" on a BCBA code (97151 / 97155 / 97156) means no
    BCBA timesheet was entered for that child on that day. BCBA timesheets ARE
    compared (BCBA lines by their per-line type, 97155 also from the
    therapist's "SV" line when the BCBA has none). Checked 2026-12-14: every
    BCBA-code line in the MVP files for Sep-Nov 2026 found its timesheet; the
    misses were in December 2025, when few BCBA timesheets were entered here.
  - Code in `lib/remittance/`; tests: `npm run test:remittance` (made-up data;
    never commit a real statement, this repo is public).
  - The feed above also returns `paidDays` (`{c, d, code, u, a}`: client, day,
    CPT code, units, dollars; zero units = denied), which the Tracker shows as
    paid hours.
- **Timesheet System**: Create, submit, approve, and lock timesheets with workflow
  - **Unapprove to correct mistakes**: an APPROVED or EMAILED timesheet (regular or
    BCBA) can be unapproved from its row menu by admins or users with the
    `timesheets.unapprove` / `bcbaTimesheets.unapprove` permission. It goes back to
    DRAFT and becomes editable. If it is on a DRAFT/READY invoice with no payments,
    its lines are removed from that invoice and the total is recalculated (an invoice
    left with no lines is soft-deleted); its entries are marked un-invoiced so it can be
    re-invoiced after re-approval. Timesheets on a SENT/PAID/partially-paid invoice are
    refused — use an invoice adjustment for those.
  - **Bulk PDF download**: tick timesheets on the Timesheets page (or its archive)
    and click **Download PDFs (n)** to get one ZIP with a PDF per timesheet, named
    `<timesheet #> - <client> - <start date>.pdf`. The browser fetches each PDF from
    `/api/timesheets/[id]/pdf` (the Print route) one at a time and zips them itself
    (`lib/utils/zip.ts`, no dependency), so big selections never hit nginx's 120 s
    proxy timeout. Timesheets that fail (e.g. no entries) are skipped and listed.
    Regular timesheets only; BCBA timesheets don't have it yet.
  - **SV mismatch flag** (2026-12-22): a supervision hour must appear with the
    same client, date and exact start/end times on both the therapist's
    timesheet (an `SV` entry) and the BCBA's supervision timesheet. Anything
    unmatched shows an amber "SV mismatch" badge on both lists (hover for the
    days and times), and a timesheet with a mismatch **cannot be approved**
    (since 2026-12-30; until then it only warned): the approve is refused with
    the mismatched days listed — fix the SV times on one side, then approve.
    Rejected and deleted timesheets count for
    nothing. BCBA sheets store the service type per entry (sheet-level type is
    null), so every untyped BCBA sheet covering the day is checked too
    (2026-12-30). Which BCBA is named on each side is not compared.
    Logic in `lib/supervisionMismatch.ts` (pure, tested via
    `npm run test:sv-mismatch`) + `lib/server/supervisionMismatch.ts`.
- **Parent ABC notes**: Per-row behavior tracking (Antecedent / Behavior /
  Consequence on every line, not one behavior per sheet)
- **Multiple services per day**: A BCBA can log Treatment Planning and Supervision on the
  same day, with overlap checks keeping client, provider and BCBA times from colliding
- **Supervising BCBA (limited permit / LBA support)**: A BCBA timesheet can name an
  optional **Supervising BCBA** — the licensed BCBA whose license the work is billed
  under when the performing clinician holds a limited permit. See
  "Supervising BCBA on BCBA timesheets" below.
- **Automatic Invoicing**: Scheduled weekly invoice generation (Fridays at 4 PM ET)
- **Manual Invoicing**: Create invoices by date range
- **Payment Tracking**: Record payments with partial payment support
- **Advanced Analytics**: Visual charts (line, bar, pie, waterfall) with detailed filtering
- **Reports**: Generate PDF, CSV, and Excel reports
- **Audit Logs**: Complete audit trail for all critical actions
- **Ops Center** (`/ops-center`): server health, metrics, services, backups,
  security / intrusion timeline, IP control, app event logs (`AppEventLog`,
  written by `lib/ops-logger.ts`) and audit history. Built directly on the
  production server in March 2026 and brought into this repo on 2026-12-01.
- **Notifications**: In-app notifications for important events

## Tech Stack

- **Framework**: Next.js 14 (App Router)
- **Language**: TypeScript
- **Database**: PostgreSQL with Prisma ORM
- **Authentication**: NextAuth.js
- **Styling**: Tailwind CSS
- **Charts**: Recharts
- **PDF Generation**: PDFKit
- **Scheduling**: node-cron
- **Deployment**: PM2 + Nginx

## Prerequisites

- Node.js 20.x or higher
- PostgreSQL 14 or higher
- npm or yarn

## Installation

### Local Development

1. Clone the repository:
```bash
git clone <repository-url>
cd a-plus-center
```

2. Install dependencies:
```bash
npm install
```

3. Set up environment variables:
```bash
cp .env.example .env
# Edit .env with your database credentials and secrets
```

4. Set up the database:
```bash
npx prisma generate
npx prisma db push
# Or use migrations: npx prisma migrate dev
```

5. Create an admin user (you'll need to create a script for this):
```bash
npm run create-admin
```

6. Run the development server:
```bash
npm run dev
```

The application will be available at `http://localhost:3000`

### Server Deployment

1. SSH into your server:
```bash
ssh root@66.94.105.43
```

2. Run the deployment script:
```bash
chmod +x deploy.sh
./deploy.sh
```

3. Upload your application files to `/var/www/aplus-center`

4. Configure environment variables:
```bash
cd /var/www/aplus-center
nano .env
# Update DATABASE_URL, NEXTAUTH_SECRET, etc.
```

5. Install dependencies and build:
```bash
npm install
npx prisma generate
npx prisma migrate deploy
npm run build
```

6. Start with PM2:
```bash
pm2 start deploy/pm2.config.js
pm2 save
pm2 startup
```

7. Configure Nginx:
```bash
cp deploy/nginx.conf /etc/nginx/sites-available/aplus-center
ln -s /etc/nginx/sites-available/aplus-center /etc/nginx/sites-enabled/
# Update server_name and SSL certificates
nginx -t
systemctl reload nginx
```

8. Set up SSL (optional but recommended):
```bash
apt-get install certbot python3-certbot-nginx
certbot --nginx -d your-domain.com
```

## Project Structure

```
a-plus-center/
├── app/                    # Next.js app directory
│   ├── api/               # API routes
│   ├── (auth)/            # Auth pages (login, etc.)
│   ├── dashboard/         # Dashboard page
│   ├── providers/         # Provider management
│   ├── clients/           # Client management
│   ├── bcbas/             # BCBA management
│   ├── insurance/         # Insurance management
│   ├── timesheets/        # Timesheet management
│   ├── invoices/          # Invoice management
│   ├── analytics/         # Analytics dashboard
│   ├── reports/           # Reports page
│   └── layout.tsx         # Root layout
├── components/            # React components
├── lib/                   # Utility functions
│   ├── prisma.ts         # Prisma client
│   ├── auth.ts           # NextAuth config
│   └── utils.ts          # Helper functions
├── prisma/               # Database schema
│   └── schema.prisma
├── types/                # TypeScript types
├── deploy/               # Deployment configs
└── public/               # Static assets
```

## Parent ABC notes: behavior is per row

On the Parent ABC data sheet (`/forms/parent-abc`,
`components/forms/ParentABCForm.tsx`) **each row records its own behavior**. The
table follows true A-B-C order — Antecedent, **Behavior**, Consequence — so one
sheet can log several different behaviors across the month.

Behavior used to be a single page-level header field, which forced every incident
on a sheet to share one behavior. That field is gone from both the on-screen and
printed headers.

- **Storage:** each row in `FormDocument.payload.rows` carries a `behavior`.
- **`FormDocument.behavior`** (the old header column) is kept populated with the
  distinct behaviors on the sheet, comma-separated, so the column stays
  informative. It is no longer the source of truth.
- **Back-compat:** when a sheet saved under the old scheme is opened, its single
  page-level `behavior` seeds every row, so historical records still read
  correctly. Re-saving writes the per-row values.
- Behavior is free text (like the old field), not a dropdown, and is **required on
  every row** — a row needs Date, Antecedent, Behavior and Consequence to save.
  A row that is started but left without a behavior blocks the save with a message
  naming how many rows are missing it, rather than being silently dropped.

### The `/bcbas/forms` routes are retired (2026-09-23)

Every route under `/bcbas/forms` was backed by tables that **do not exist in the
production database** — `ParentABCData`, `ParentABCDataRow`,
`ParentTrainingSignIn`, `ParentTrainingSignInRow`, `VisitAttestation`,
`VisitAttestationRow` are all absent; only `FormDocument` exists. Any real use
threw, and the ABC variant still applied one behavior to every row.

All seven pages are now thin `redirect()` stubs pointing at the working `/forms`
equivalents, so old links and bookmarks land somewhere that works. The original
implementations (and the unused `app/api/bcbas/forms/*` routes) remain in git
history. The `ParentABCData*` / `ParentTrainingSignIn*` / `VisitAttestation*`
models are still declared in `schema.prisma` but are unused by the live app.

## Overlap rules and multiple services per day

A BCBA can deliver more than one service on the same day — Treatment Planning **and**
Supervision, for example. Each day row on the BCBA timesheet has **`+ Add`**, which adds
another row for that same date with its own service type and time range; each row is
saved as its own entry. `Remove` appears only on extra rows, so a day always keeps at
least one (untick USE to exclude the day).

Overlap detection (`lib/server/timesheetOverlapValidation.ts`) now runs for **both**
timesheet types — it used to be skipped entirely for BCBA timesheets:

| Who | Matched against |
| --- | --- |
| **Client** (the child) | **Same type only** — two regular sessions at once, or two BCBA services at once. **Not** across types: a BCBA supervising while the tech delivers direct care is normal ABA practice (~1300 such pairs exist in production), so that is allowed |
| **Provider** | Regular ↔ regular only |
| **BCBA** | BCBA ↔ BCBA only |
| **Within one timesheet** | Always — this is what stops same-day Treatment Planning and Supervision from overlapping each other |

**Do not widen the client rule to cross-type.** It was briefly implemented that way and
immediately broke saving: 1,304 existing entry pairs are a BCBA Supervision or Parent
Training entry overlapping the same child's regular session, which is how the practice
actually works. Every one of those timesheets became unsavable until the rule was scoped
back to same-type.

Three deliberate asymmetries, all load-bearing:

- **BCBA timesheets store a placeholder `providerId`** (the first active provider — see
  the POST route). Matching on it would raise conflicts against a provider who was never
  involved, so provider matching is restricted to regular timesheets.
- **A regular timesheet's BCBA is a supervisor of record**, not someone physically
  present, so that is not treated as a scheduling clash. `bcbaId` is only matched between
  BCBA timesheets, where it is the person who actually delivered the service.

**Supervision is deliberately recorded twice.** The same supervision session appears as an
`SV` entry on the provider's regular timesheet and as a `Supervision` entry on the BCBA's
timesheet — 415 exact-match pairs (same client, date and time) exist in production. Because
client matching is same-type only, both sides save. Do not "fix" this as duplication.
**It is recorded twice but USED once** (2026-12-10): `countSupervisionOnce()` in
`lib/supervisionOnce.ts` keeps the BCBA's line and drops the therapist's for that child and
day (the therapist's counts when there is no BCBA line). Used by the Tracker feed, Insurance
payments and Insurance Codes (authorizations set to "Both"). Payroll still counts both.

Conflicts come back as `code: 'OVERLAP_CONFLICT'` with a `conflicts` array; both forms
highlight the offending rows and show the reason. **Both forms also flag live while you
edit** (debounced `POST /api/timesheets/check-overlaps`), so a clash surfaces before the
save attempt. The BCBA form's live check keys its effect on a signature of the
time-relevant row fields, never on the row array itself — it writes conflict state back
into that array and would otherwise retrigger forever.

Known pre-existing violations (checked 2026-10-05): 6 pairs where one BCBA is booked with
two **different** clients at the same time. Those timesheets cannot be saved until the
times are corrected — which is the point, since one person cannot be in two places.

## Seeing and choosing whose hours you are sending

The BCBA timesheets list has a **BCBA** dropdown (defaults to `All BCBAs`) next to the
search box. Picking one filters the list to that person and shows a banner saying Select
All and any send or invoice action applies to those hours only — so it is unambiguous
whose hours are being submitted. The free-text search now matches **BCBA name** too, not
just client, provider and timesheet ID; on BCBA timesheets the provider is a placeholder,
so the BCBA was previously not searchable at all. Server side it is a `bcbaId` query
parameter on `GET /api/timesheets`.

Above the table, an **Hours by BCBA** panel shows one chip per BCBA with that person's
hours and timesheet count, plus a running total. It is computed server-side over the
**whole filtered set** (`bcbaTotals` in the list response), not the current page — a
page-only sum would mislead with 25-row pagination. Each chip toggles the filter for that
BCBA, so the panel doubles as the picker. A failure computing the summary is caught and
logged so it can never break the list itself.

**Fixed alongside this:** the BCBA edit form used to load a day with
`dayEntries[0]` — it filtered every entry for a date then kept only the first, so a
timesheet with two same-day entries lost the second on edit + save. It now builds one row
per saved entry.

## Supervising BCBA (BCBA *and* regular timesheets)

A clinician working on a **limited permit** (an LBA) delivers BCBA-level services under
a licensed BCBA's license. Both timesheet types therefore carry two BCBAs:

| Field | Meaning |
| --- | --- |
| **BCBA** (`bcbaId`, required) | On a BCBA timesheet, the clinician who performed the sessions; on a regular timesheet, the BCBA of record for the provider's work. **All hours count toward this person.** |
| **Supervising BCBA** (`supervisingBcbaId`, optional) | The licensed BCBA whose license that person works under. Billing identity only. |

`supervisingBcbaId` lives on the shared `Timesheet` model and both API routes handle it
without an `isBCBA` gate, so the same field serves both types.

Set it in the Assignment section of either form. The dropdown excludes whoever is
already selected as the performing BCBA, and the API rejects a supervisor equal to the
performer.

**Being a supervisor never restricts that BCBA's own timesheets.** The performing **BCBA**
dropdown has no exclusions — every active BCBA is always selectable, including one who is
named as Supervising BCBA elsewhere. The exclusion above is scoped to a single timesheet
(so nobody is their own supervisor) and there is no unique constraint, so the same BCBA can
be supervisor on any number of an LBA's timesheets *and* the performing BCBA on her own,
covering the same dates and the same hours. BCBA timesheets skip overlap detection
entirely, so that raises no schedule conflict.

**What changes when a Supervising BCBA is set**

- The printed timesheet and PDF show **both names** on both timesheet types: the existing
  `BCBA` line plus an additional `Supervising BCBA` line. The performer is
  never replaced — these timesheets are the practice's own record of who delivered the
  sessions, and the biller decides what goes to the payer.
- **Signatures, BCBA timesheets only.** With a supervisor set, the signature area becomes
  two columns: `BCBA Signature` (the performing clinician, for their own hours) and
  `Supervising BCBA Signature` (because the work was delivered under that license).
  With no supervisor it stays a single `BCBA Signature` block, exactly as before
  (`lib/pdf/timesheetHtmlTemplate.ts`, `components/timesheets/TimesheetPrintPreview.tsx`).
  **Regular timesheets are unchanged here** — they sign Client + Provider and have never
  had a BCBA signature block, so the supervising BCBA appears by name only.
- The batch email summary lists the performing clinician, matching the PDF's `BCBA` line.
- Both timesheet lists show the BCBA with `under <supervisor>` beneath the name.

**What deliberately does NOT change — the supervising BCBA is never "interrupted"**

- **Hours stay attributed to `bcbaId`.** `supervisingBcbaId` appears in no aggregation,
  no `where` clause, and no totals anywhere in the app. Naming a supervisor cannot add
  a single minute to that person's own numbers.
- **Analytics and Reports** filter on `bcbaId` only (`app/api/analytics/route.ts`,
  `lib/reports/queryBuilder.ts`), so the supervisor's own totals are unaffected and the
  LBA keeps their own line.
- **Schedule / overlap detection is untouched.** `lib/server/timesheetOverlapValidation.ts`
  matches on `providerId` and `clientId` only and skips BCBA timesheets entirely
  (`isBCBA: false`), so a supervisor can never be flagged as double-booked for sessions
  they did not personally deliver.
- **Payroll is unrelated** — it is driven by scanner imports through `PayrollEmployee`
  and never reads `bcbaId` or `supervisingBcbaId`.
- **Invoicing** groups by client and insurance, not by BCBA.

The field is nullable and additive (migration
`prisma/migrations/20260923120000_add_timesheet_supervising_bcba`); existing timesheets
are untouched and behave exactly as before.

## Environment Variables

Required environment variables:

- `DATABASE_URL`: PostgreSQL connection string
- `NEXTAUTH_URL`: Your application URL
- `NEXTAUTH_SECRET`: Secret for NextAuth (generate with `openssl rand -base64 32`)
- `NODE_ENV`: `development` or `production`
- `TZ`: Timezone (default: `America/New_York`)

## Password Requirements

User passwords must:
- Be 10-15 characters long
- Contain at least 1 uppercase letter
- Contain at least 1 lowercase letter
- Contain at least 1 special character

### Setting a password for an invited user

Creating a user emails them a temporary password (valid 72 hours, must be
changed on first login). An admin can instead set the password themselves:

- **At creation** — fill in the optional **Password** field on **Users → Create
  New User**. No temporary password is issued and no change is forced on first
  login. The invitation email still goes out, but it does **not** contain the
  password; the admin gives it to the user directly.
- **Afterwards** — **Users → Edit → Password**. Saving a password on the Edit page cancels the pending invitation — the
temporary password and its expiry are cleared, the forced change on first login
is turned off, and any login lockout is reset — so the user can log in with the
admin-set password immediately.

## Scheduled Jobs

The application includes automatic invoice generation:
- Runs every Friday at 4:00 PM America/New_York time
- Generates invoices for approved timesheets
- Locks related timesheets after invoicing

## License

Proprietary - All rights reserved

## Support

For issues or questions, please contact the development team.
