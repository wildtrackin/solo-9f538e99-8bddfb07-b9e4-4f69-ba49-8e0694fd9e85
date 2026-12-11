#!/usr/bin/env python3
"""Build web/synth_report.json from the two Yosys JSON dumps.

Arguments: <key_scan_proc.json> <key_scan_synth.json> <output.json>

- proc-level netlist: flip-flop -> source RTL register grouping
- gate-level netlist: hard guarantee that no latch cell survived synthesis
"""
import json
import sys

DFF_TYPES = {"$dff", "$dffe", "$sdff", "$sdffe", "$adff", "$adffe",
             "$aldff", "$aldffe"}
GATE_DFF_PREFIXES = ("$_DFF", "$_SDFF", "$_ADFF")
LATCH_TYPES = {"$dlatch", "$dlatchsr", "$adlatch", "$aldlatch"}

RTL_REGS = {
    "beat_cnt": 4, "round_cnt": 6, "raw_q": 16, "key_state": 16,
    "deb_cnt": 32, "pend_slot": 32, "pend_dir": 16,
    "ev_valid": 1, "ev_kind": 1, "ev_key": 4,
}
FF_BUDGET = 140


def load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def sole_module(design):
    mods = design.get("modules", {})
    if len(mods) != 1:
        raise SystemExit(f"expected one module, got {len(mods)}")
    return next(iter(mods.values()))


def main() -> int:
    proc_path, gate_path, out_path = sys.argv[1:4]
    proc = sole_module(load(proc_path))
    gate = sole_module(load(gate_path))

    # ---- proc level: attribute each FF to its source register via Q nets ----
    bit_to_names = {}
    for name, info in proc.get("netnames", {}).items():
        for bit in info.get("bits", []):
            bit_to_names.setdefault(bit, set()).add(name)

    groups = {r: 0 for r in RTL_REGS}
    ff_cells = 0
    proc_latches = 0
    for cell in proc.get("cells", {}).values():
        ctype = cell["type"]
        width = len(cell.get("connections", {}).get("D", [])) or 1
        if ctype in LATCH_TYPES:
            proc_latches += 1
        elif ctype in DFF_TYPES:
            ff_cells += 1
            attr = None
            for bit in cell["connections"].get("Q", []):
                for net in bit_to_names.get(bit, ()):
                    if net in RTL_REGS:
                        attr = net
                        break
                if attr:
                    break
            if attr is None:
                raise SystemExit(f"unattributed FF cell of width {width}")
            groups[attr] += width

    # ---- gate level: no latch cells may survive ---------------------------
    gate_latches = [n for n, c in gate.get("cells", {}).items()
                    if "latch" in c["type"].lower()]
    gate_ff_bits = 0
    gate_ff_cells = 0
    for cell in gate.get("cells", {}).values():
        if cell["type"].startswith(GATE_DFF_PREFIXES):
            gate_ff_cells += 1
            gate_ff_bits += len(cell.get("connections", {}).get("D", [])) or 1

    ff_bits = sum(groups.values())
    if ff_bits != gate_ff_bits:
        raise SystemExit(
            f"FF bit mismatch: proc {ff_bits} vs gate {gate_ff_bits}")
    if proc_latches or gate_latches:
        raise SystemExit(
            f"latches found: proc={proc_latches} gate={len(gate_latches)}")
    if ff_bits > FF_BUDGET:
        raise SystemExit(f"FF bits {ff_bits} exceed budget {FF_BUDGET}")

    report = {
        "ff_bits": ff_bits,
        "ff_cells": gate_ff_cells,
        "ff_budget": FF_BUDGET,
        "latches": len(gate_latches),
        "groups": {
            name: {"bits": groups[name], "rtl_width": width}
            for name, width in RTL_REGS.items()
        },
    }
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
