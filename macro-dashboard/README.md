# Nepal Macroeconomic Dashboard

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
