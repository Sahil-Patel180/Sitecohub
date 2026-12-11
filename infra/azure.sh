#!/usr/bin/env bash
# One-time Azure setup for the color crawler (Azure for Students, Consumption plan).
# Prereqs: az login; az extension add --name containerapp --upgrade
# Usage:   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... ./infra/azure.sh
set -euo pipefail

RG=${RG:-sitecohub-rg}
LOCATION=${LOCATION:-eastus}
ENV_NAME=${ENV_NAME:-sitecohub-env}
IMAGE=${IMAGE:-ghcr.io/sahil-patel180/sitecohub-worker:latest}
: "${SUPABASE_URL:?set SUPABASE_URL}"
: "${SUPABASE_SERVICE_ROLE_KEY:?set SUPABASE_SERVICE_ROLE_KEY}"

az provider register --namespace Microsoft.App --wait
az provider register --namespace Microsoft.OperationalInsights --wait

az group create -n "$RG" -l "$LOCATION" -o none

# Log Analytics with a daily cap so logs cannot eat the student credit
az monitor log-analytics workspace create -g "$RG" -n "${ENV_NAME}-logs" -l "$LOCATION" -o none
az monitor log-analytics workspace update -g "$RG" -n "${ENV_NAME}-logs" --quota 0.1 -o none   # GB/day
LAW_ID=$(az monitor log-analytics workspace show -g "$RG" -n "${ENV_NAME}-logs" --query customerId -o tsv)
LAW_KEY=$(az monitor log-analytics workspace get-shared-keys -g "$RG" -n "${ENV_NAME}-logs" --query primarySharedKey -o tsv)

az containerapp env create -n "$ENV_NAME" -g "$RG" -l "$LOCATION" \
  --logs-workspace-id "$LAW_ID" --logs-workspace-key "$LAW_KEY" -o none

create_job () {
  local name=$1 cron=$2 mode=$3 parallelism=$4 timeout=$5
  az containerapp job create -n "$name" -g "$RG" --environment "$ENV_NAME" \
    --trigger-type Schedule --cron-expression "$cron" \
    --replica-timeout "$timeout" --replica-retry-limit 0 \
    --parallelism "$parallelism" --replica-completion-count "$parallelism" \
    --image "$IMAGE" --cpu 1 --memory 2Gi \
    --secrets supabase-key="$SUPABASE_SERVICE_ROLE_KEY" \
    --env-vars SUPABASE_URL="$SUPABASE_URL" SUPABASE_SERVICE_ROLE_KEY=secretref:supabase-key \
               WORKER_CONCURRENCY=3 \
    --args "run" "--mode" "$mode" "--seed" -o none
  echo "created job $name ($cron, mode=$mode)"
}

# daily 02:00 UTC: homepages only
create_job crawl-daily  "0 2 * * *" home 1 5400
# weekly Sunday 03:00 UTC: discovery + all pages, 2 replicas share the queue
create_job crawl-weekly "0 3 * * 0" full 2 10800

cat <<MSG

Done. Next:
  az containerapp job start -n crawl-daily -g $RG                 # run now
  az containerapp job execution list -n crawl-daily -g $RG -o table
  Set a budget alert in the portal: Cost Management > Budgets (e.g. \$5 and \$20).
MSG
