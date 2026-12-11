# key_scan verification makefile
IVERILOG ?= iverilog
VVP      ?= vvp
YOSYS    ?= yosys
PYTHON   ?= python3
NODE     ?= node
OUT      ?= build

.PHONY: all sim sim-a sim-b synth web-report parity stress crosscheck dom clean

all: sim parity crosscheck stress dom synth web-report

$(OUT):
	mkdir -p $(OUT)

sim: sim-a sim-b sim-multi

$(OUT)/tb.vvp: rtl/key_scan.v sim/tb_key_scan.v | $(OUT)
	$(IVERILOG) -g2012 -Wall -o $@ rtl/key_scan.v sim/tb_key_scan.v

$(OUT)/tb_multi.vvp: rtl/key_scan.v sim/tb_multi_key.v | $(OUT)
	$(IVERILOG) -g2012 -o $@ rtl/key_scan.v sim/tb_multi_key.v

sim-a: $(OUT)/tb.vvp
	cd $(OUT) && $(VVP) tb.vvp +scenario=A

sim-b: $(OUT)/tb.vvp
	cd $(OUT) && $(VVP) tb.vvp +scenario=B

sim-multi: $(OUT)/tb_multi.vvp
	cd $(OUT) && $(VVP) tb_multi.vvp

parity:
	$(NODE) sim/engine_parity.mjs

crosscheck:
	$(NODE) sim/crosscheck.mjs

stress:
	$(NODE) sim/stress_test.mjs

dom:
	$(NODE) sim/dom_smoke.mjs

synth:
	$(YOSYS) -s synth/synth.ys
	$(PYTHON) -I scripts/check_synth.py synth/key_scan_proc.json

web-report: synth
	$(PYTHON) -I scripts/make_report.py synth/key_scan_proc.json \
	    synth/key_scan_synth.json web/synth_report.json

clean:
	rm -rf build synth/*.json synth/synth_report.txt web/synth_report.json
