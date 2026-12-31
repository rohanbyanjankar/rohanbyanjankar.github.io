# rohanbyanjankar.github.io

Three products are served from this repository, each at its own address:

| Product | Address | Files | Status |
| --- | --- | --- | --- |
| Nepal Economic Observatory | `/macro-dashboard/` (the front address forwards here) | `macro-dashboard/`, `data/`, `scripts/`, `config/` | public |
| Revenue Intelligence | `/revenue-intelligence/` | `revenue-intelligence/index.html`, `calendar/`, `calendar_engine/`, `supabase/`, `docs/` | in development; opens only by its address, linked from nowhere on the site, hidden from search engines |
| Suggestions | `/suggestions/` | `suggestions/index.html`, `supabase/functions/suggestions-ai/` | in development; same as above |

The notes below are for Revenue Intelligence.

# Nepal Revenue Intelligence

A responsive, Supabase-backed revenue monitoring application for Nepal's fiscal-year reporting. The frontend is hosted on GitHub Pages; authentication, data storage, classification rules and reporting functions run in Supabase.

## Deployment

1. In Supabase SQL Editor, run migrations in order:
   - `supabase/migrations/001_initial_schema.sql`
   - `supabase/migrations/002_revenue_rules_dashboard.sql`
2. In Supabase Authentication, enable Email/Password. To use Google sign-in, enable Google as an OAuth provider and configure the Google client ID/secret and the Supabase callback URL in Google Cloud.
3. Add the deployed GitHub Pages URL to Supabase Authentication URL Configuration (Site URL and allowed redirect URLs).
4. Create or sign in with `rohanbjkr@gmail.com`. Promote the account to administrator with the SQL below.
5. Import the authoritative Bikram Sambat fiscal calendar from the Data Operations page. Required CSV columns: `gregorian_date,nepali_date,fiscal_year,fiscal_month,fiscal_day`. The fiscal month convention is 1 = Shrawan through 12 = Ashadh.
6. Upload the daily revenue CSV. Required columns: `COLLECTION_DATE,REVENUE_HEAD_ID,REVENUE_DESC,COLLECTION_AMOUNT`; dates must be ISO `YYYY-MM-DD`.

### First administrator

After the user has registered or signed in once, run:

```sql
insert into public.profiles(id, display_name, email, role)
select id, 'System Administrator', email, 'admin'
from auth.users
where lower(email) = lower('rohanbjkr@gmail.com')
on conflict (id) do update
set role = 'admin', email = excluded.email;
```

Newly registered users are provisioned as viewers. Administrators can promote users to editor or administrator in User Administration.

## Classification policy

The editable `revenue_classification_rules` table is seeded by migration 002. The longest matching active code prefix wins. Omitted codes remain in the raw database but are excluded from classified aggregates. Prefixes 3311 and 3313 are omitted to avoid double counting VAT and excise collection accounts. Administrators can add, edit, enable or disable rules in the application.

## Targets

Monthly formula: previous fiscal year's same-month actual collection × (1 + growth assumption / 100). Manual monthly target overrides are preserved when the formula is regenerated. Annual targets are stored separately.

## Data integrity and access

- Revenue records are unique on `(collection_date,revenue_head_id)`.
- CSV import uses a database RPC and rejects existing date/code duplicates. It creates missing revenue-head metadata using the CSV description but does not overwrite existing descriptions.
- Raw observations are retained. Classification exclusions affect reporting only.
- Viewer: read dashboards and revenue heads. Editor: import data and manage targets. Admin: manage classification rules, users, fiscal calendar and audit records.
- The browser contains only the Supabase publishable key. Never put a service-role key in GitHub Pages or client-side code.

## Before official use

The current CSV supplied for development is hypothetical test data. The dashboard labels it as test data. Replace it with approved source data and load a complete, authoritative BS fiscal calendar. Test user roles, RLS policies, backup/restore, data correction and dashboard totals against official statements before relying on it for policy decisions. No calendar dates are invented by the application.


## Nepali fiscal calendar automation

The calendar engine is maintained in `calendar_engine/`. It retains the
previously supplied calendar as `legacy_unverified.csv` for reference only.
It does not automatically trust or import those historical rows.

Only year files in `calendar_engine/data/official_calendar/` marked
`official_verified`, with full month lengths and source provenance, are
published. GitHub Actions validates them and generates the CSV/JSON files
under `calendar/`. The workflow runs after approved source changes, monthly,
and on manual dispatch.

In **Data Operations**, administrators can check the GitHub calendar status
and import the verified calendar. The dashboard checks date continuity and
fiscal classifications, compares every date with existing Supabase records,
blocks conflicts, and inserts only missing dates. It never silently overwrites
existing calendar rows.

See [calendar engine documentation](calendar_engine/README.md) and
[official calendar input schema](calendar_engine/data/official_calendar/README.md).


## Macroeconomic dashboard

`/macro-dashboard/` charts Nepal Rastra Bank statistics: national accounts, prices, money, banking,
government finance, the balance of payments and the Quarterly Economic Bulletin (exchange rate, reserves,
trade by partner, policy rates, the stock market, government debt). The weekly `Ingest NRB macroeconomic Excel data` workflow
downloads the workbooks, builds `data/nrb/macro_database.json`, checks it, and publishes it to the
`macro_series` and `macro_observations` tables in Supabase. See
[`macro-dashboard/README.md`](macro-dashboard/README.md) for the data flow, conventions and how to change the charts.


## Complete technical documentation

A structured documentation set is available in [`docs/`](docs/README.md). It covers the system architecture, repository inventory, database schema and migration considerations, operating procedures, FCGO integration, Nepali fiscal calendar, security, production acceptance tests and the proposed migration to Ministry of Finance infrastructure.

**For the MoF migration:** start with [MoF Migration Plan](docs/MOF_MIGRATION.md), then review [Database Reference](docs/DATABASE.md), [System Architecture](docs/SYSTEM_ARCHITECTURE.md) and [Production Acceptance Checklist](docs/ACCEPTANCE_CHECKLIST.md).

## AI assistance for the Suggestions Portal

The Suggestions Portal includes optional AI idea polishing, automatic category classification and semantic duplicate detection. AI requests run through the `suggestions-ai` Supabase Edge Function using Gemini. The Gemini API key and Supabase service credential remain server-side; they are never placed in the GitHub Pages frontend.

1. Apply `supabase/migrations/20261201090000_policy_suggestions.sql` if it has not already been applied.
2. Apply `supabase/migrations/20261201110000_policy_suggestions_ai.sql`.
3. In Google AI Studio, create a Gemini API key for a project with Free Tier access. The function uses `gemini-3.1-flash-lite` for drafting and `gemini-embedding-001` for similarity embeddings.
4. In Supabase Dashboard, open **Edge Functions → Secrets** and add `GEMINI_API_KEY` with the key created in Google AI Studio.
5. Reset existing OpenAI embeddings once in Supabase SQL Editor so that all suggestions are re-embedded in Gemini's vector space:

   ```sql
   update public.policy_suggestions
   set embedding = null
   where embedding is not null;
   ```

6. From the repository root, deploy the function:

   ```bash
   supabase functions deploy suggestions-ai
   ```

The repository includes `supabase/config.toml` to configure the public function endpoint. The endpoint validates the Supabase publishable key, applies a daily per-IP AI request quota, and uses the service credential only within the Edge Function. The database similarity search returns no other contributor's title, reference number, or submission text to public users. Existing suggestions are progressively re-indexed in batches of ten as AI assistance is used.

The AI draft is optional. Contributors can edit it, keep their original wording, or submit without AI. When an AI draft is used, the original idea is retained for administrator review. Similarity warnings are advisory and never block submission.

**Free-tier data notice:** Google's Gemini API Free Tier may use submitted prompts and responses to improve Google products. Do not send confidential government information, personal data, or other sensitive material through this feature unless the relevant data-use and privacy requirements have been reviewed. Free-tier quotas and model availability are controlled by Google and may change.

**Before production use:** set the secret, reset old embeddings, deploy the function, and test anonymous and identified submissions, rate limiting, similarity matching, and administrator-only access.
