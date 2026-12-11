#!/usr/bin/env bash
#==============================================================================
# run_synth.sh : synthesize key_scan, verify latch/FF constraints and emit
#                web/synth_report.json consumed by the scan bench web UI.
# Requires: yosys, python3 on PATH (or set YOSYS=/path/to/yosys).
#==============================================================================
set -euo pipefail
cd "$(dirname "$0")/.."

YOSYS="${YOSYS:-yosys}"
PYTHON="${PYTHON:-python3}"

mkdir -p synth
echo "[1/3] Yosys synthesis..."
"$YOSYS" -s synth/synth.ys

echo "[2/3] Structural check (latches / flip-flop bits)..."
"$PYTHON" -I scripts/check_synth.py synth/key_scan_proc.json

echo "[3/3] Emitting web/synth_report.json..."
"$PYTHON" -I scripts/make_report.py synth/key_scan_proc.json \
    synth/key_scan_synth.json web/synth_report.json

echo "Done. Report: web/synth_report.json"
