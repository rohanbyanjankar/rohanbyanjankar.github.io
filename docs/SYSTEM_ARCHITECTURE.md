# System Architecture

## 1. Current logical architecture

The current implementation is a browser-based application. The frontend is in `revenue-intelligence/index.html`; PostgreSQL data, authentication, row-level security (RLS), database functions and reporting calculations are provided through Supabase.

```text
User browser
   |
   | HTTPS: static application
   v
GitHub Pages
   |
   | Supabase client requests (publishable/anon key)
   v
Supabase project
   |-- Authentication
   |-- PostgreSQL tables
   |-- RLS policies
   |-- SQL functions / RPC endpoints
   |
   +-- Revenue records, targets, rules, calendar, audit records

GitHub Actions
   |-- FCGO fetch workflow --> data/fcgo-latest.json --> GitHub Pages
   |-- Calendar workflow --> validate source --> generated calendar files
```

This is a logical view of the repository design, not a network-security diagram. The exact live Supabase project settings and current database state must be checked by an authorized administrator.

## 2. Main components

### Frontend
- Main application entry point: `revenue-intelligence/index.html`.
- Hosted currently as a GitHub Pages static site.
- Uses a browser Supabase client for authenticated data access.
- Includes dashboard, data operations and administration interfaces.
- The frontend contains no trusted server-side secret. A publishable/anon key may be present in browser code; it must rely on correctly configured RLS and restricted RPC permissions.

### Database and backend
- SQL migration files are in `supabase/migrations/`.
- PostgreSQL stores revenue observations, revenue-head metadata, fiscal calendar, targets, classification rules, profiles, upload history and audit logs.
- SQL functions perform imports, target generation and reporting aggregation.
- Authentication and authorization are currently designed around Supabase Auth and the `profiles` table.

### FCGO data feed
- Fetcher: `scripts/fetch_fcgo.py`.
- Workflow: `.github/workflows/fcgo-sync.yml`.
- Output path: `data/fcgo-latest.json`.
- The dashboard reads the published JSON snapshot. This feed is separate from the historical `revenue_daily` database import process.

### Fiscal calendar
- Authoritative calendar source/output path: `calendar/fiscal_calendar.csv`.
- Generator: `calendar_engine/generate_calendar.py`.
- Workflow: `.github/workflows/update-nepali-calendar.yml`.
- The generator requires official source provenance and explicit verification before publishing calendar years.

## 3. Data flow

### Historical revenue data
1. An authorized editor or administrator selects the collection date and uploads a supported revenue file in Data Operations.
2. The frontend parses and validates the file.
3. The import RPC writes valid rows to PostgreSQL.
4. A unique constraint on collection date and revenue-head code prevents duplicate observations.
5. Reporting functions join observations to the fiscal calendar and apply active classification rules.
6. Dashboard views display totals, trends, comparisons, targets and analytical indicators.

The precise UI validation rules should be confirmed against the current frontend before production operations. The database import function is the final persistence boundary.

### Classification and reporting
- Classification rules use numeric code prefixes.
- The most specific active prefix is intended to take precedence.
- Rules with action `omit` are retained as raw observations but excluded from classified reporting calculations where the relevant SQL function applies the exclusion.
- Current code supports two-level classification fields (`classification1` and `classification2`) while retaining a legacy `classification` field for compatibility.
- Individual report functions must be reviewed to confirm consistent handling of both levels and omit rules.

### FCGO snapshot
The Python fetcher requests the report for the Nepal-local current Gregorian date, maps that date to the BS date using `calendar/fiscal_calendar.csv`, and writes a JSON snapshot. GitHub Actions attempts to commit the changed snapshot every 15 minutes.

### Fiscal calendar
Official input JSON files are validated by the generator. The workflow runs tests and publishes generated CSV/JSON outputs when the event is not a pull request. The calendar is then imported into the application through Data Operations.

## 4. Proposed MoF architecture

For official deployment, use an MoF-approved application environment and a government-controlled PostgreSQL service. The Ministry's IT team should decide whether the application is integrated into `data.mof.gov.np`, exposed under an approved path/subdomain, or linked as a separate application.

Recommended logical arrangement:

```text
MoF data portal / approved application URL
   |
   v
Government application host
   |-- Frontend
   |-- Server-side API (if required by chosen architecture)
   |-- Scheduled integration worker
   |
   v
Government PostgreSQL
   |-- Application data
   |-- Database roles and policies
   |-- Audit trail
   |
   +-- Backup and recovery service
```

A static frontend can be hosted separately from PostgreSQL, but the browser must never receive a database superuser credential or privileged service key. If the current Supabase-specific client calls are retained, an approved compatible backend/API layer is needed. A move to plain PostgreSQL alone does not automatically provide Supabase Auth, PostgREST APIs, RPC exposure or Supabase RLS identity functions.

## 5. Architecture decisions requiring MoF approval

- Government hosting provider and data-centre location.
- Whether Supabase services may be used at all, or whether the system must be fully self-hosted.
- Authentication provider and identity lifecycle.
- Network access to the FCGO API.
- Domain, TLS certificates, firewall and reverse proxy.
- Backup retention, recovery objectives and audit requirements.
- Public versus restricted information and access roles.


## Daily revenue brief (added 31 December 2026)

The Executive overview opens with a brief built by `revenue-intelligence/brief.js` and styled by `revenue-intelligence/brief.css`: one sentence, four figures, a cumulative chart (this year, last year, target path), the points that need attention and a table by revenue heading. "Print brief" prints it on one A4 page.

- It reads what the page has loaded and adds read-only requests for last year's daily series, monthly targets, classification rules, the fiscal calendar and the five-year comparison. It needs no database change.
- Target to date: completed fiscal months count in full; the month in progress counts by the share of that month's collection that had arrived by the same point last year (days elapsed over days in the month where last year has no data). The older overview figure counted the whole current month, which understates achievement until the month ends; that card and the four older figures are hidden while the brief is shown.
- `brief.css` also carries the visual identity shared with the Nepal Economic Observatory (colours, Roboto and Mukta from `revenue-intelligence/fonts/`); an increase is green and a decline is red.
- Tested against a private local copy of the database scripts with earlier data; it has not been run against the live database by its author.

### Total revenue in the brief

**Opening and the daily window.** The page opens the dashboard directly (the workspace chooser stays behind "All modules"). The daily window is drawn by `revenueTotals.dayHtml(fiscalYear, date, unit)` in `brief.js`: the day's collection, the month so far and the fiscal year so far, each against the same fiscal day last year, the last 14 days, a table by heading and the largest heads of the day. It takes the Gregorian date of the chosen cell and looks up the fiscal day in the calendar; the heat map's own day number is the day of the month, not the fiscal day.

**Who sees the reconciliation tools.** "How the total is made up" and "Match with the FCGO daily status" are drawn for administrators only (`isAdmin()` in `brief.js`; this is a display choice, not an access control, since every signed-in user can read the records). When an administrator matches a pasted daily status, the office's figures are saved in `fcgo_daily_status` (migration `20270101120000_fcgo_daily_status.sql`: read by any signed-in user, written by administrators). Every other user, access-code visitors included, sees only the comparison of total, tax and non-tax revenue with the office, up to the last saved day; until the table exists or holds rows they see nothing in its place.

**Who can read revenue data.** The database decides, not the page. `can_view_revenue()` (migration `20270101150000_revenue_access_guard.sql`) is true for an administrator or editor, for a password account the administrator has set to Viewer, and for a code-based session whose access code is not revoked, expired or used up. The read rules on `revenue_daily`, `revenue_heads`, the two target tables, `revenue_classification_rules` and `fcgo_daily_status` use it, and so does every dashboard function. A new password account starts with the role `pending` (shown as "No access" on the Users page) and reads nothing until the administrator changes it. A code-based session started without a valid code reads nothing.

**Who can have an account.** Nobody can register for themselves (migration `20270101161500_registration_guard.sql`). The database accepts a new user only if it is a code-based session, an account the project owner creates in Supabase with "Auto Confirm User" ticked, or an account the owner invites; anything else is refused when the sign-in service tries to save it. A code-based session cannot attach an email address or turn into a password account. Supabase's own "Allow new users to sign up" switch must stay on, because switching it off also stops code-based sign-in, and "Confirm email" must stay on, because the rule tells an owner-created account from a self-registration by whether it is confirmed when it is saved.

**Watching for attempts.** Every six hours a scheduled check reads the project's access logs (kept for 24 hours, outside the database), hands a summary to the database, and the database stores what is worth keeping in `security_events` and `security_checks`. Only the administrator can read those tables, on the Security page of Revenue Intelligence; nobody signed in can write to them. Anything serious is also emailed to the owner by the scheduled check. The script that creates these tables and the rules for what counts as serious are kept out of this public repository; they are recorded in the project's migration history in Supabase.

**Since 1 January 2027 total revenue follows the classification rules, on every page.** `brief.js` counts a head unless the longest active rule that opens its code says `omit` (a head with no rule is counted), which is the choice `get_revenue_dashboard` and the other database functions make, so the brief, the five-year table, the day window and the analysis pages show one total and a rule edit changes all of them; `rulesChanged()` in `index.html` redraws the open page after every rule edit. The groups come from the rules as well: Classification 2 "Tax Revenue" is the tax group, a grants class is its own group, every other class is a non-tax heading. To agree with the Financial Comptroller General Office the rules must omit the heads received through sharing, the vehicle-tax and royalty pools, grants (13), other receipts (15), financing (32), the pollution control fee (14521) and the driving licence and vehicle registration fee (14256). The paragraphs below describe the earlier built-in definition and the evidence for those choices.

Before that, the brief reported total revenue, not the total of the headings the classification rules count. `TOTAL` at the top of `brief.js` holds the definition: codes beginning 11 (tax) and 14 (non-tax) and the shared VAT and excise pools (3331, 3333); without the codes that record money received through sharing (they repeat the pools) and without the pollution control fee (14521). On the earlier data file this gives Rs 1,241.6 billion for 2082/83 and Rs 1,178.5 billion for 2081/82, against published totals of 1,241.31 and 1,178.82. Leaving out 14521 is an inference from that match, not a documented rule; confirm it with the Financial Comptroller General Office's definition. From 2083/84 on, the driving licence and vehicle registration book fee (14256) is left out as well (`TOTAL.since`): the classification manual marks it as province revenue, and the office's daily status for 2083/84 does not include it. Checked against the office's daily status on 1 January 2027: tax revenue to 16 Poush 2083 matches to within 12 lakh, and total revenue is 0.08% below the office's figure. Earlier years keep 14256, because their published totals match with it counted, so growth over 2082/83 in non-tax revenue is slightly understated. The brief's heading table and the five-year table show two groups, Tax revenue and Non-tax revenue, each the sum of the headings under it; the rules' own "Non tax revenue" class is shown inside the group as "Fees, fines and other charges", and heads without a rule as "Other non-tax revenue".

The brief reads the year's records from `revenue_daily` in the browser (about 25,000 rows a year, six requests at a time) and keeps the daily totals in the browser's storage: a finished year for a week, the current year for six hours or until its last date changes. "Refresh" reads them again. The chart always runs to the end of Asar. The older tables lower on the page still follow the classification rules.

### One total across the overview (31 December 2026)

The five-year comparison and the day window now take their figures from `window.revenueTotals` in `brief.js`, so they show the same total revenue as the brief and their rows add up to it.

- Each counted head is placed under a heading by the classification rules. A tax head that the rules do not place under VAT, Income Tax, Excise or Customs duty is shown as "Other tax revenue"; a non-tax head without a heading is shown as "Other revenue". Heads that are not revenue under the definition (grants, codes received through sharing) are not in these tables, whatever the rules say.
- The records are read once per fiscal year by head and fiscal day and kept in the browser (IndexedDB, database `revenue-intelligence`): a finished year for a week, the current year for six hours or until its last date changes. The five-year table reads five years the first time it is opened in a browser. "Refresh" clears the kept copies.
- If `brief.js` fails to load, both fall back to the earlier figures from the database functions.

### Speed (31 December 2026)

`revenue-intelligence/speed.js` is loaded in the page head and keeps every read from the database in the browser (IndexedDB, database `revenue-intelligence-speed`): table reads and calls to functions named `get_…`. A page opened once opens again without the network.

- Freshness: at most once a minute a fingerprint of the data is read (row counts, the newest record, the newest change to targets, rules and heads). When it changes, the kept answers are dropped, the open page is redrawn from the database and the requests used before are fetched again in the background, two at a time.
- A write from this browser drops the kept answers at once. "Refresh" and "Sign out" clear everything kept, including the brief's kept records.
- Never kept: sign-in, access codes, audit entries, upload history, anything that writes. The signed-in person's own profile row is kept for five minutes; the database still enforces the role.
- `brief.js` keeps each fiscal year's records and re-reads only what is new: a kept year is reused when the number of records in the database still matches it, and when later dates were added only those are read.
- Measured on a local test copy with a quarter-second delay added to every request: reload to the brief 0.8 s before, 0.14 s after; a tab already opened needs no request. The first opening in a browser is not faster: it reads five years of records (about 170 requests) and each tab's first opening waits for its database functions.
- Kept data stays in the browser until Sign out or Refresh, so on a shared computer always sign out.

### Matching with the FCGO daily status (1 January 2027)

"How the total is made up" on the Executive overview has a box for the text copied from the Financial Comptroller General Office's Daily Receipts & Payments Status page (one day or many). `matchStatus` in `brief.js` sets each pasted day against the records and reports the deviation to the last pasted date, whether it is within 0.5%, and where it comes from: the gap already there before the first pasted day, the gap arising in the pasted days (tax and non-tax), dates with no or few records, a one-day date shift, days with "received through sharing" records but no shared-pool records, and any single revenue head whose daily amounts move with the difference. It reads nothing from the office's site; the text is pasted by the user and stays in the browser.

**Counting visitors (Observatory).** Each page opened on the Observatory sends one record to the database function
`site_view` (`supabase/migrations/20270101190000_site_views.sql`): the page, a random number kept in the visitor's
browser, a second number that changes after 30 minutes without a page (a visit), the referring site, the kind of
device and the country. No network address is stored. Only an administrator can read the counts, on the Visitors tab
of the Administrator page (`observatory_visit_stats`). Pages opened while signed in there, by crawlers or automated
browsers, or on a copy of the site under another address are not counted.
