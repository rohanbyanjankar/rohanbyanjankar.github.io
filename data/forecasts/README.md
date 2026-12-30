# Growth forecasts

`growth.json` holds the real GDP growth forecasts for Nepal that the home page shows under "Growth forecasts":
the World Bank (Nepal Development Update), the International Monetary Fund (World Economic Outlook) and the
Asian Development Bank (Asian Development Outlook).

The file is kept by hand. When one of the three publishes a new edition, change that institution's entry:

| Field | Meaning |
| --- | --- |
| `forecast` | growth forecast for `fiscal_year`, percent |
| `previous` | the same institution's figure for `previous_year` |
| `next` | its forecast for `next_year`, where it gives one |
| `publication`, `edition`, `date` | where the figure comes from |
| `url` | the page a reader opens to check it |

Nepal's fiscal year runs from mid-July to mid-July. The IMF and ADB label fiscal year 2026/27 as "2027";
the World Bank calls it "FY27". When a new fiscal year becomes the one being forecast, change `fiscal_year`,
`previous_year` and `next_year` at the top and every entry with them.

The page reads the file once an hour at most; no build step is needed after an edit.
