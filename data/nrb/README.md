# NRB macroeconomic data

Raw public Excel workbooks and cell-preserving CSV extracts are downloaded from Nepal Rastra Bank by the GitHub Actions workflow in `.github/workflows/nrb-ingest.yml` (`scripts/download_nrb_workbooks.py`).

`scripts/build_macro_database.py` turns them into `macro_database.json` (every series with its observations) and `macro_catalog.json` (names, units, categories and coverage only). `scripts/check_macro_database.py` verifies the result before it is published.

Coverage: quarterly and annual national accounts, monthly and annual consumer prices, wholesale prices, salary and wage rates, monetary aggregates and the monetary, central bank and other-depository-corporation surveys, banking and financial statistics (interest rates, ratios, access), government budgetary operations, and the balance of payments (BPM6).

From the Quarterly Economic Bulletin (`raw/Quarterly-Economic-Bulletin.xlsx`, series ids starting `qeb_`): the US dollar exchange rate, international reserves of NRB in US dollars, goods trade with India, China and other countries, policy rates, Treasury bill and interbank rates, the NEPSE index and market capitalisation, the number of banks and financial institutions, commercial bank credit by sector, consumer prices by category, government debt, government revenue by head, and the annual balance of payments on the BPM5 presentation (2001/02 to 2023/24). The downloader picks up the newest bulletin listed on NRB's site each week; the tables are found by their printed number and title, so a table that NRB renumbers is reported as a build warning rather than read wrongly.

## Monthly situation tables

`raw/Current-Macroeconomic-Situation-Tables.xlsx` is the newest issue of NRB's "Current Macroeconomic and Financial Situation" tables. It is used in two ways:

- **To carry existing monthly series forward.** The database workbooks are extended only a few times a year, while these tables come out every month. A series is carried forward only when the two sources agree on the months they share (within 2% for amounts, 0.06 percentage points for rates); otherwise it is left as it is and a build warning says so. The first carried-forward date of each series is recorded in `provisional_from` in `macro_database.json`.
- **For tables found nowhere else** (series ids starting `cme_`): gross foreign exchange reserves and import cover, the treasury position, federal receipts and spending by month (FCGO), labour permits by destination, tourist arrivals, electronic payments and month-on-month price changes.
- **For its annual annexes**, most of which go back to 1974/75: the balance of payments summary and trade as a share of GDP (Annexes 6 and 8), gross reserves and import cover (Annex 11), the international investment position (Annex 12), the government budget from the Economic Survey in rupees and as a share of GDP (Annexes 15 and 17), money and credit in rupees and as a share of GDP (Annexes 23 and 25) and interest rates at mid-July (Annex 24). Annual CPI (Annex 1), trade in rupees (Annex 8) and government debt (Annex 18) are already in the database from other NRB files; the build compares them and warns if they differ. The annual growth-rate tables (Annex 16 and the growth columns) are not stored, because the explorer calculates year-on-year change from the levels.
- **For the quarterly salary and wage rate index** by province, industry and occupation since 2004 (Annexes 3 to 5, 2023/24 = 100). The overall index in the database is given its history back to 2004 from the same annex.

## Release watch

`scripts/check_releases.py` runs every day (`.github/workflows/release-watch.yml`). It reads the release pages of NRB, the National Statistics Office and the Ministry of Finance, writes `data/releases/releases.json`, and starts the data workflow when a new NRB data file has appeared. A page that cannot be reached keeps its earlier items and is shown as not reached on the dashboard's "Data releases" page.

## Monthly banking and financial statistics, month by month

`scripts/collect_monthly_statistics.py` downloads each month's "Banking and Financial Statistics" PDF once and keeps the
text of its opening pages in `monthly_statistics/pages/` (one small file a month; `index.json` lists the files read).
`scripts/monthly_statistics.py` reads from that text the major financial indicators by class of institution, credit by
sector and by product, and the main balance sheet lines by class. A month whose parts do not add up is left out.
The files are read newest first, up to 60 a run, so the series grow backwards until every published month is held.
