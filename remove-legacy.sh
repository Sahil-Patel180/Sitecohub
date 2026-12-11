#!/usr/bin/env bash
# Run AFTER `npm run worker -- import-legacy ../src/data/realSites.ts` (needs realSites.ts).
set -e
git rm -q .github/workflows/update-palettes.yml
git rm -q requirements.txt
git rm -q scripts/extract_colors.py
git rm -q scripts/merge_colors.cjs
git rm -q scripts/temp_colors.json
git rm -q scripts/update_palettes.js
git rm -q src/data/mockData.ts
git rm -q src/data/realSites.ts
git rm -q src/services/pdl.ts
git rm -q src/utils/analytics.ts
