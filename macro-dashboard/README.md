# Nepal Economic Observatory

A static page (`index.html`, `dashboard.css`, `dashboard.js`, no build step and no external libraries)
served by GitHub Pages at `/macro-dashboard/`.

## Pages

| Page | What it shows |
|---|---|
| Overview | Today's date in the Nepali fiscal year, the state of the economy in one sentence, the "Daily updates" box, a ribbon of the fiscal year showing how far each sector's monthly data has reached, eight headline tiles, starter charts, the key indicator table, and what the database holds (indicators live, counts by frequency and sector, source publications) |
| Data explorer | Search or browse every series and compare up to eight. Each type of data (rupee amounts, US dollar amounts, rates, indices, exchange rates, counts) gets its own panel with its own controls: as published, change on a year earlier or the previous period, 12-month total or average, fiscal year to date, percent of GDP (rupee amounts), or rebased to 100; lines, bars or stacked bars. Frequency, preset or custom year range, data table (periods in rows or columns), summary statistics, CSV, PNG image and a shareable link |
| Real sector, Prices, Monetary, Financial sector, Government finance, External sector | A fixed set of charts per sector, each with a table view and a link into the explorer, followed by a data table of every indicator in the sector |
| Data releases | What NRB, NSO and the Ministry of Finance have newly published, from the daily check (`scripts/check_releases.py`, `data/releases/releases.json`), and the result of the last check of each page. New items also raise a notice on the overview and a count on the tab |
| Daily data | Kalimati market prices and arrivals, NRB's daily deposits and lending, interest rates and exchange rates, and FCGO receipts and payments, from the twice-daily collection (`scripts/collect_daily.py`, `data/daily/`). The home page shows the latest of each in its "Daily updates" box |
| Publications | A searchable index of documents from Nepal Rastra Bank and the Ministry of Finance: budget speeches, economic surveys, monetary policy, macroeconomic reports, provincial economic activity studies, directives and circulars, statistics and research (`scripts/build_library.py`, `data/library/library.json`). The home page has the same search box |
| Administrator | Sign in with a Supabase account whose profile role is `admin` to rename, describe, flag, hide or restore series |

## Where the data comes from

```
NRB workbooks ──► scripts/download_nrb_workbooks.py ──► data/nrb/raw/*.xlsx
                  scripts/build_macro_database.py   ──► data/nrb/macro_database.json  (all observations)
                                                        data/nrb/macro_catalog.json   (names, categories, no observations)
                  scripts/check_macro_database.py   ──► fails the workflow if an identity or headline series breaks
                  scripts/publish_macro_to_supabase.py ► Supabase: macro_series, macro_observations
```

The page loads `macro_catalog.json` for navigation, then reads observations from Supabase. It overlays the
administrator's edits (`display_name`, `description`, `search_terms`, `is_active`, `data_nature`,
`variable_type`) from `macro_series`. It falls back to `macro_database.json` when

* Supabase cannot be reached (for example a paused project), or
* Supabase has not yet been republished by the current pipeline (the marker series listed in
  `CURRENT_MARKERS` in `dashboard.js` are missing).

The status line at the bottom of the side bar says which source is in use.

## Joined sources

- **Balance of payments.** NRB publishes it monthly on the BPM6 presentation from 2022/23 and on the BPM5 presentation
  from 2000/01 to 2023/24. For the lines that are the same account under both, `scripts/build_macro_database.py` places
  the BPM5 months before August 2022 behind the BPM6 series, after comparing the two on the 24 months both cover
  (`BPM5_LINES`). A pair that stops agreeing is left unjoined and reported as a build warning.
  `data/nrb/bop_merge_report.json` lists every series with the result of its comparison, and
  `scripts/check_macro_database.py` compares the fiscal-year sums with NRB's annual figures.
- **Quarterly GDP.** The National Statistics Office publishes the workbook months before NRB's database page carries it.
  `scripts/download_nrb_workbooks.py` finds the newest issue through the publications index and saves it as
  `data/nrb/raw/Quarterly-GDP-NSO.xlsx`; the builder reads whichever of the two workbooks reaches the later quarter.

## Conventions

* Monthly observations are dated on the 15th of the Gregorian month in which the Nepali month ends.
  The fiscal year starts with mid-August (Shrawan) and ends with mid-July (Asar).
* Each series has a nature: `flow`, `stock`, `rate` or `index`. When data are shown at a lower frequency,
  flows are summed, stocks take the end-of-period value, and rates and indices are averaged. Only complete
  periods are shown.
* Series in different units are never drawn against the same y-axis; the explorer draws one chart per unit.
* Chart colours are a fixed, ordered palette checked for colour-vision deficiency on a white surface.

## Changing the charts

Sector charts are declared in the `CHARTS` object in `dashboard.js`, and the overview rows in `BOARD`.
Each entry names series ids from `data/nrb/macro_catalog.json`. Chart types are `line`, `column`,
`hbar` (ranked bars for the latest period of every series matching `match`; add `freq` and `mode: "yoy"` to rank year-on-year changes) and `profile` (cumulative within the fiscal year, latest three years).

## Running locally

```bash
python scripts/build_macro_database.py     # rebuild from the workbooks in data/nrb/raw
python scripts/check_macro_database.py
python -m http.server 8000                 # then open http://localhost:8000/macro-dashboard/
```

## Explorer links

`#/explorer?s=<ids>&f=<Monthly|Quarterly|Annual>&r=<years, 0 = all>&a=<from year>&b=<to year>&p=<type>.<mode>.<chart>[.z],...`

Types: `npr`, `usd`, `pct`, `idx`, `fx`, `num`. Modes: `level`, `yoy`, `pop`, `roll`, `ytd`, `ma`, `gdp`, `index`. Charts: `line`, `bar`, `stack`; `.z` starts the axis at zero.
The older `t=<mode>` applies one mode to every panel and still works.

Percent of GDP divides by annual nominal GDP (`annual_nominal_gdp`) of the fiscal year a period falls in; flows below annual frequency are first summed over the latest twelve months or four quarters, and periods after the last GDP estimate use that estimate.

## Administrator page, contributors and the update scheduler

`#/admin` is for two kinds of signed-in people.

* **Administrators** are the accounts whose profile role is `admin`. They start an update ("Run now"), set how
  often and when each update runs, add contributors, add or approve documents, set a notice shown at the top of
  every page, and read the activity log.
* **Contributors** are existing accounts an administrator has added. They can improve the name, definition and
  search words of an indicator and propose documents for approval. They cannot start updates, change schedules,
  hide indicators, approve documents or add people. Accounts are never created from the page: create or invite
  the account in the database's own console first.

Everything the page changes goes through a database function that checks who is asking and writes a line to
the activity log; the tables themselves cannot be written from a browser. Tables, access rules and functions are
in `supabase/migrations/20261230090000_observatory_admin.sql`. **Run that script once in the SQL Editor of the
database project.** Until then an administrator can still sign in and edit indicators, and the page shows the
script with a copy button.

```
config/update-jobs.json                 the update jobs and their default schedule (Nepal time)
.github/workflows/update-scheduler.yml  looks every ten minutes
.github/workflows/update-timer.yml      waits for the next start time and starts the scheduler at that minute
scripts/update_scheduler.py             starts a job when its start time has passed and no run began since,
                                        or when an administrator asked for a run; writes what it did to the log
```

Every job runs twice a day, at 5 am and 1 pm Nepal time, unless the Administrator page sets another schedule.
GitHub starts timed workflows late here, often by hours, so the update timer waits in a runner for up to five
and a half hours before a start time and starts the scheduler at the minute; if GitHub does not start the timer
in that window, the update begins when GitHub next looks.

The update workflows no longer carry their own timetable: the scheduler starts them. It reads the
administrator's schedule from the database (`observatory_jobs`) and "Run now" requests from
`observatory_run_requests`; if the database cannot be read, the schedule in `config/update-jobs.json` applies,
so the site keeps updating. Only workflows named in that file can be started. The same update can be asked
for at most eight times in 24 hours, out of courtesy to the source sites.

GitHub starts timed workflows late when it is busy (by hours at times, on this repository) and may drop them.
Each look starts everything that has become due, so a late look delays an update but does not lose it; a look
also follows every deployment of the site. To have updates start on time, and "Run now" start within a minute
or two, run the optional second script, `supabase/migrations/20261230100000_observatory_wake_scheduler.sql`:
the database then wakes the scheduler every ten minutes and at once after "Run now", using a GitHub token kept
in the database's vault that may only start workflows in this repository. The script's first lines say how to
create and store the token. Without it, "On GitHub" on the Updates tab starts an update at once.

Documents added by hand are merged into the publications index by `scripts/build_library.py` at the next
publications update, in a collection of their own; one the collectors also find is not listed twice.

The News page (`renderNews`) lists economic headlines from the feeds of Nepal's news outlets, each linking to its
publisher; `data/news/README.md` says what is collected and how. The home page shows the newest ten.

How long things are marked "New" is an administrator setting (Display tab): one period for publications and
data releases, one for journal articles, 7 days each until changed. It needs
`supabase/migrations/20261230110000_observatory_display.sql`, run once after the first script. A publication counts
from its date (or the day it was first seen, if undated); a journal article from the day its DOI was registered
(`cr` in `data/articles/articles.json`), because issue dates run months ahead or behind.

The footer (`renderFoot`) is the same on every page: page and sector links, the sources, how the figures are
prepared, when indicators and publications were refreshed, and the names of contributors who agreed to be
credited.

## Speed

The home page is built to show without waiting:

- `index.html` starts every download the first page needs (the indicator list, the database rows, the small files behind
  the home page boxes) while `dashboard.js` is still arriving; the script picks them up from `window.__early`.
- The home page and the six sector pages read their figures from one file each (`data/nrb/pages/<page>.json`) instead of one
  database request per indicator (40 to 92 a page). `scripts/build_page_bundles.py` writes the files in the data update, from
  the list in `config/page-series.json`. A file is used only while its `generated_utc` matches the catalog and the live
  database; otherwise, and for any indicator not in the list, the page reads from the database as before. When a page is
  changed to show other indicators, add them to the list (the page still works without, only slower).
- These pages are drawn from the site's own files without waiting for the database; when the database answers, names and
  settings an administrator changed are applied, and the page is drawn again only if something on it differs.
- Other database requests run twelve at a time.
- After a visit, the home page as drawn is kept in the browser (`localStorage` key `neoHome`, public content only, at most
  36 hours, dropped when the asset version changes). On the next visit `index.html` shows it at once and the script
  replaces it with the fresh one.
- `sw.js` keeps the page frame (`index.html`, `dashboard.css`, `dashboard.js`, `icon.svg`) in the browser, answers repeat
  visits from that copy, and refreshes the copy in the background. When the site has a newer frame, a page that has only
  just opened loads it by itself. Data files and the database never pass through it.
- The larger files of Publications, Journal articles and News start downloading when the reader points at the link.

When `dashboard.js` or `dashboard.css` changes, change the version in three places in `index.html`: `data-v` on `<html>`
and the two `?v=` addresses. `performance.getEntriesByType("mark")` in the browser console shows `neo-data` (indicators
in) and `neo-drawn` (first page drawn), in milliseconds from the start of the visit.

## Growth forecasts

The box on the home page reads `data/forecasts/growth.json`, which is kept by hand; see `data/forecasts/README.md`.

## Visual identity

Light only; there is no dark mode. The tokens sit at the top of `dashboard.css`.

| Role | Colour |
| --- | --- |
| Background (Himalayan White) | `#F4F2EC` |
| Text, headlines and the one dark panel (Charcoal) | `#19232D` |
| Brand colour, links, active tab (Observatory Blue) | `#0F3B7A` |
| Rules, the ridge line, large shapes (Terracotta) | `#B66A42`; `#8A4A28` where it carries small text |
| Small accents only: the New mark, the dot on the logo (Nepal Crimson) | `#C8102E` |
| Secondary text / rules / panels | `#55606B` / `#DCD9D0` / `#E9E6DD` |
| Increase / decline | green `#1B6E4C` / red `#C2102F`, always with a sign or arrow |

Chart series, in fixed order, six at most: Blue `#0F3B7A`, Terracotta `#B66A42`, Teal `#0A8F84`, Plum `#8A4F8F`,
Sky `#3E86D6`, Umber `#6B4A2F` (`PALETTE` in `dashboard.js`). Red is never a series. The order was checked on the
page background for colour-blind readers; Ochre and Slate from the first brief were dropped because Ochre could not
be told from Terracotta, nor Slate from Plum. The explorer compares up to six indicators for the same reason.

Type: Roboto for English and every number (tabular figures), Mukta for Nepali. The files are in `fonts/` and are
served from this site. No text is smaller than 12px.

Direction: wherever a change is shown, an increase is green and a decline is red (`.gain`, `.loss`, `tone()` in
`dashboard.js`), always with its sign or an arrow. A change that rounds to zero reads "no change" with no colour.

The mark is one line that reads as a ridge and as a rising series, ending in a crimson dot; `icon.svg` is the same
line reversed on blue. The line across the foot of the home page panel is real data (consumer price inflation).
No gradients or shadows.
