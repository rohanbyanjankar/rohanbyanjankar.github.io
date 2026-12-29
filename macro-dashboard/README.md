# Nepal Macroeconomic Dashboard

A static page (`index.html`, `dashboard.css`, `dashboard.js`, no build step and no external libraries)
served by GitHub Pages at `/macro-dashboard/`.

## Pages

| Page | What it shows |
|---|---|
| Overview | The latest reading, year-on-year change and recent trend of each headline indicator |
| Real sector, Prices, Monetary, Financial sector, Government finance, External sector | A fixed set of charts per sector, each with a table view and a link into the explorer |
| Data explorer | Search or browse every series, compare up to eight, change frequency and transformation, download CSV, copy a link to the view |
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
