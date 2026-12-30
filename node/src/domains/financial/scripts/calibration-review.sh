#!/usr/bin/env bash
# Offline Tetlock calibration review & self-improvement proposal generator.
# Runs monthly/quarterly (or manually with --dry-run):
#   1. Deterministically evaluates matured [Buffett] & [Long-term] signal outcomes
#      and falsifiable ## Checkpoints from cached Postgres rows (0 model calls).
#   2. Enforces the two-tier statistical sample gate parsed from references/quality-bar.md
#      (calibrationMinTotalOutcomes across >=4 distinct tickers AND
#      calibrationMinBucketOutcomes in an anomalous confidence/uncertainty bucket).
#   3. Only when the sample gate passes, drafts a `status: proposed` feature request
#      under <SNESTACK_BRAIN_ROOT>/financial/feature-requests/<YYYY-MM-DD>-buffett-calibration-tuning.md
#      via writeVerified. Never edits quality-bar.md, buffett-playbook.md, or brain/ company files.
#
# Usage: calibration-review.sh [--dry-run]
set -euo pipefail

DRY_RUN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

NODE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
# shellcheck disable=SC1091
. "$NODE_DIR/scripts/lib/run-log.sh"
rl_bootstrap "$NODE_DIR"

PUBLISH_DIR="$BRAIN_ROOT/financial/calibration/$(date +%Y-%m-%d)"
[ "$DRY_RUN" -eq 1 ] && PUBLISH_DIR="${PUBLISH_DIR}-dryrun"

rl_failure_hook() { rl_default_failure_hook; }

rl_init financial-calibration-review "$PUBLISH_DIR" $([ "$DRY_RUN" -eq 1 ] && echo --dry-run)
trap rl_finish EXIT
echo "Run directory: $PUBLISH_DIR (staged in $RUN_DIR; dry run: $DRY_RUN)"

# Step 1: Deterministic signal outcome & checkpoint evaluation (0 model calls).
RL_ERR_FILE="$RUN_DIR/calibration-evaluate.log" rl_step calibration-evaluate all \
  node dist/cli.js calibration --evaluate --json > "$RUN_DIR/calibration.json" 2> "$RUN_DIR/calibration-evaluate.log"

if [ ! -s "$RUN_DIR/calibration.json" ]; then
  echo "calibration --evaluate produced no output; cannot continue." >&2
  exit 1
fi

# Step 2: Enforce the two-tier sample gate before making any model call.
GATE_INFO="$(node -e '
  const fs = require("fs");
  const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const gate = data?.strategyCalibration?.["[Buffett]"]?.sampleGate;
  if (!gate) {
    console.log("false|No [Buffett] sampleGate present");
    process.exit(0);
  }
  console.log(`${Boolean(gate.passed)}|${gate.reason || ""}`);
' "$RUN_DIR/calibration.json")"

GATE_PASSED="${GATE_INFO%%|*}"
GATE_REASON="${GATE_INFO#*|}"
echo "Sample gate: passed=$GATE_PASSED — $GATE_REASON"

if [ "$GATE_PASSED" != "true" ]; then
  echo "Sample gate not met — skipping proposal generation (0 model calls)."
  exit 0
fi

# Step 3: Draft status: proposed calibration tuning proposal (atomic writeVerified).
PROPOSE_ARGS=(calibration --propose --json)
[ "$DRY_RUN" -eq 1 ] && PROPOSE_ARGS+=(--dry-run)

RL_ERR_FILE="$RUN_DIR/calibration-propose.log" rl_step calibration-propose all \
  node dist/cli.js "${PROPOSE_ARGS[@]}" > "$RUN_DIR/proposal.json" 2> "$RUN_DIR/calibration-propose.log"

echo "Calibration review complete."
