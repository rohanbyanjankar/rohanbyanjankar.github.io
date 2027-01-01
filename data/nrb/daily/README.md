# NRB's daily series of the financial sector

Built by `scripts/build_nrb_daily.py` from two workbooks on NRB's page
"Database on the Nepalese Economy: Financial Sector" (section "Daily"), which
`scripts/download_nrb_workbooks.py` keeps in `data/nrb/raw`. The "Daily data" page of the dashboard reads these files.

| File | Holds |
|---|---|
| `nrb_liquidity.json` | Banks' balance at NRB above the required reserve, the interbank rate (primary, secondary, overall), and each day's interbank lending with the number of borrowers and lenders |
| `nrb_nepse.json` | NEPSE index, sensitive index, sensitive float index, total market capitalisation, and the latest day's figures by sector |
| `sectors/<sector>.json` | One sector's index and market capitalisation |

Each series is a list of `[day, value]` pairs, oldest first. Amounts are in Rs million, as in NRB's files.

NRB adds to these workbooks from time to time, not every day, so each file says in `to` how far it runs.
Nothing is estimated. What is left out is listed in `nrb_nepse.json` under `left_out`: a few figures that are far
out of line with the days either side of them, and market capitalisation by sector before 18 September 2003,
where the workbook's columns do not match their headings.
