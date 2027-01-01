# Research lists

What the Observatory's **Research** menu shows beside the journal articles.

| File | Page | Kept by |
|---|---|---|
| `thinktanks.json` | Think tanks | hand |
| `writers.json` | Commentary | hand |
| `microdata.json` | Microdata | hand |
| `latest.json` | latest titles on the two pages above | `scripts/collect_research.py`, twice a day (`.github/workflows/research.yml`) |

Rules the lists follow:

- Alphabetical order. A listing is not a ranking or an endorsement, and the pages say so.
- An office, affiliation, founding year or price is written only when it was checked against a public source; `checked` is the day
  of the check. A writer whose present post was not checked is listed by subject alone.
- A price is shown only where the holder of the data publishes one. Otherwise the entry says that it is not published.
- `latest.json` holds titles, links and dates from each site's own feed, nothing else. Vacancies, calls and spam are left out.
  `"titles": false` on an institute keeps its feed off the page (used when a feed carries posts that are not the institute's).
- To add an institute or a writer, add an entry to the list; a blog with `"feed": true` is read by the collector.
