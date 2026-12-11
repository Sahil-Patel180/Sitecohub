# sitecohub-worker

Playwright color extractor. Writes to Supabase through RPCs defined in `supabase/migrations`.

## Commands

```bash
npm run dev -- once https://example.com          # render one URL, print palette (no DB)
npm run dev -- import-legacy ../src/data/realSites.ts
npm run dev -- seed --mode home --trigger manual # create a run + tasks
npm run dev -- run --mode home                   # drain queue, finish run
npm run dev -- run --mode full --seed            # what the weekly Azure job runs
npm test                                         # unit + fixture render tests
```

## Local setup

1. `supabase start` in repo root, then `supabase db reset`.
2. `cp .env.example .env` and paste `service_role key` from `supabase status`.
3. `npm ci && npx playwright install chromium`.
4. `npm run dev -- once https://ibm.com`.

## Docker (same image as Azure)

```bash
docker build -t sitecohub-worker .
docker run --rm --env-file .env --network host sitecohub-worker run --mode home --seed
```
