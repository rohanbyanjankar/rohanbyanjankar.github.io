# Economic news headlines

`news.json` holds the economic headlines of the last ten days from the feeds Nepal's news outlets publish for
readers and aggregators: the headline, its link at the publisher, the outlet, the time and a subject.
`latest.json` is the short list on the home page. `sources.json` records which feed answered for each outlet.
All three are written by `scripts/collect_news.py`, started twice a day (5 am and 1 pm Nepal time) by the update scheduler (job
`news` in `config/update-jobs.json`; an administrator can change the schedule or press Run now).

Nothing but the headline is copied: no article text, no summary, no picture. Headlines belong to their
publishers and every one opens the story at its publisher.

* From an outlet's economy or business feed every headline is kept. From a feed of all news, only headlines with
  economic words in them, or filed under an economy category. The word lists are in the script; they let an
  unrelated story through now and then and miss some economic ones.
* The collector reads each site's `robots.txt` and leaves a feed alone if robots are asked not to read it. A site
  that refuses is not asked again in that run. An outlet for which no feed is found is asked again a day later.
* Outlets without a public feed are not covered (on the first run: Kantipur, Nagarik, Setopati English,
  ShareSansar, Khabarhub, Fiscal Nepal and Bizshala). Headlines are never taken from web pages.
* When a feed gives no time for a headline, the time shown is when the collector first saw it.
