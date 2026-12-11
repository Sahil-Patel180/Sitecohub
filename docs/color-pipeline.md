# Color pipeline: phases and local commands

Architecture: Supabase (source of truth) <- worker (Playwright, Docker) <- Azure Container Apps Jobs (cron). Frontend reads `api_*` / `mv_*` views only.

## Phase order

| Phase | Files | Local check |
| --- | --- | --- |
| P0 base | `package.json`, `.gitignore`, `.env.example`, `eslint.config.js` | `npm ci && npm run build` |
| P1 database | `supabase/migrations/*`, `supabase/seed.sql`, `supabase/tests/*` | `supabase start && supabase db reset && supabase test db` |
| P2 worker (home) | `worker/src/{color,cluster,fingerprint,aggregate,render,precheck,politeness,http,db,storage,config,log}.ts`, `worker/inpage/collect.js`, `worker/test/*` | `cd worker && npm ci && npx playwright install chromium && npm test` |
| P3 multi-page | `worker/src/{template,discover,tasks,main}.ts`, `worker/src/commands/importLegacy.ts` | `npm run dev -- import-legacy ../src/data/realSites.ts` then `npm run dev -- run --mode full --seed` |
| P4 frontend | `src/lib/supabaseClient.ts`, `src/data/{types,api,SitesContext}.ts(x)`, `src/components/ColorInsights.tsx`, edited pages/components; remove `realSites.ts` | `npm run dev` against local Supabase |
| P5 deploy | `.github/workflows/{ci,worker-image}.yml`, `worker/Dockerfile`, `infra/azure.sh`; remove `update-palettes.yml` | `docker build -t sitecohub-worker worker && docker run --env-file worker/.env --network host sitecohub-worker run --mode home --seed` |

Run `import-legacy` before deleting `src/data/realSites.ts` (P4), or take it from git history.

## Production

1. `supabase link --project-ref <ref> && supabase db push`
2. Worker env: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (secret, never in frontend).
3. Push to main -> `worker-image.yml` builds `ghcr.io/<owner>/sitecohub-worker`. Make the GHCR package public (or add registry credentials to the jobs).
4. `SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... ./infra/azure.sh`
5. Vercel env: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
