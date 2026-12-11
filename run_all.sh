#!/usr/bin/env bash
#==============================================================================
# run_all.sh : full local verification of key_scan
#   1. Icarus Verilog compile + self-checking sim, scenario A and B
#   2. Node parity test of the web engine against the same spec sequences
#   3. Yosys synthesis + latch/flip-flop constraint check + web report
# Tools: iverilog, vvp, node, yosys, python3 (override via env if needed).
#==============================================================================
set -euo pipefail
cd "$(dirname "$0")"

IVERILOG="${IVERILOG:-iverilog}"
VVP="${VVP:-vvp}"
NODE="${NODE:-node}"
YOSYS="${YOSYS:-yosys}"
PYTHON="${PYTHON:-python3}"

OUT="${OUT:-build}"
mkdir -p "$OUT"

echo "################ 1/4 Verilog self-checking simulation ################"
"$IVERILOG" -g2012 -Wall -o "$OUT/tb.vvp" rtl/key_scan.v sim/tb_key_scan.v
"$IVERILOG" -g2012 -o "$OUT/tb_multi.vvp" rtl/key_scan.v sim/tb_multi_key.v
(
  cd "$OUT"
  "$VVP" tb.vvp +scenario=A
  echo
  "$VVP" tb.vvp +scenario=B
  echo
  "$VVP" tb_multi.vvp
)

echo
echo "################ 2/4 Web engine parity (Node) ########################"
"$NODE" sim/engine_parity.mjs

echo
echo "################ 3/4 Engine cross-check + randomized stress ##########"
"$NODE" sim/crosscheck.mjs
"$NODE" sim/stress_test.mjs
"$NODE" sim/dom_smoke.mjs

echo
echo "################ 4/4 Yosys synthesis + constraints ###################"
"$YOSYS" -s synth/synth.ys > "$OUT/yosys.log"
"$PYTHON" -I scripts/check_synth.py synth/key_scan_proc.json
"$PYTHON" -I scripts/make_report.py synth/key_scan_proc.json \
    synth/key_scan_synth.json web/synth_report.json

echo
echo "ALL CHECKS PASSED. Artifacts in $OUT/ and web/synth_report.json"
