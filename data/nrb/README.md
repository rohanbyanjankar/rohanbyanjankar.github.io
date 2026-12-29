# NRB macroeconomic data

Raw public Excel workbooks and cell-preserving CSV extracts are downloaded from Nepal Rastra Bank by the GitHub Actions workflow in `.github/workflows/nrb-ingest.yml` (`scripts/download_nrb_workbooks.py`).

`scripts/build_macro_database.py` turns them into `macro_database.json` (every series with its observations) and `macro_catalog.json` (names, units, categories and coverage only). `scripts/check_macro_database.py` verifies the result before it is published.

Coverage: quarterly and annual national accounts, monthly and annual consumer prices, wholesale prices, salary and wage rates, monetary aggregates and the monetary, central bank and other-depository-corporation surveys, banking and financial statistics (interest rates, ratios, access), government budgetary operations, and the balance of payments (BPM6).

From the Quarterly Economic Bulletin (`raw/Quarterly-Economic-Bulletin.xlsx`, series ids starting `qeb_`): the US dollar exchange rate, international reserves of NRB in US dollars, goods trade with India, China and other countries, policy rates, Treasury bill and interbank rates, the NEPSE index and market capitalisation, the number of banks and financial institutions, commercial bank credit by sector, consumer prices by category, government debt, government revenue by head, and the annual balance of payments on the BPM5 presentation (2001/02 to 2023/24). The downloader picks up the newest bulletin listed on NRB's site each week; the tables are found by their printed number and title, so a table that NRB renumbers is reported as a build warning rather than read wrongly.
