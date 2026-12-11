#!/usr/bin/env python3
"""Account for latches / flip-flop bits from Yosys JSON dumps.

Usage: check_synth.py <key_scan_proc.json> [--ff-budget 140]

The proc-level JSON keeps the RTL register names on the flip-flop Q nets, so
each flip-flop is attributed to its source reg. Exits non-zero on any latch
or when the flip-flop bit count exceeds the budget.
"""
import argparse
import json
import sys

DFF_TYPES = {"$dff", "$dffe", "$sdff", "$sdffe", "$adff", "$adffe",
             "$aldff", "$aldffe"}
LATCH_TYPES = {"$dlatch", "$dlatchsr", "$adlatch", "$aldlatch"}

# Source regs that physically exist in key_scan and their RTL widths.
RTL_REGS = {
    "beat_cnt": 4, "round_cnt": 6, "raw_q": 16, "key_state": 16,
    "deb_cnt": 32, "pend_slot": 32, "pend_dir": 16,
    "ev_valid": 1, "ev_kind": 1, "ev_key": 4,
}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("json_file")
    ap.add_argument("--ff-budget", type=int, default=140)
    args = ap.parse_args()

    with open(args.json_file, encoding="utf-8") as fh:
        design = json.load(fh)
    modules = design.get("modules", {})
    if len(modules) != 1:
        print(f"ERROR: expected 1 module, got {len(modules)}", file=sys.stderr)
        return 2
    mod = next(iter(modules.values()))
    cells = mod.get("cells", {})
    nets = mod.get("netnames", {})

    # bit id -> set of net names
    bit_to_names: dict[int, set[str]] = {}
    for name, info in nets.items():
        for bit in info.get("bits", []):
            bit_to_names.setdefault(bit, set()).add(name)

    groups: dict[str, int] = {}
    ff_cells = 0
    latch_cells = []
    for name, cell in cells.items():
        ctype = cell["type"]
        conns = cell.get("connections", {})
        width = len(conns.get("D", [])) or 1
        if ctype in LATCH_TYPES:
            latch_cells.append((name, ctype))
        elif ctype in DFF_TYPES:
            ff_cells += 1
            q_bits = conns.get("Q", [])
            attributed = "(other)"
            for bit in q_bits:
                for net_name in bit_to_names.get(bit, ()):
                    if net_name in RTL_REGS:
                        attributed = net_name
                        break
                if attributed != "(other)":
                    break
            groups[attributed] = groups.get(attributed, 0) + width

    total_ff_bits = sum(groups.values())

    print("=== Synthesis structural check: key_scan ===")
    print(f"flip-flop cells : {ff_cells}")
    print(f"flip-flop bits  : {total_ff_bits}  (budget {args.ff_budget})")
    print("register group breakdown (bits):")
    order = ["beat_cnt", "round_cnt", "raw_q", "key_state", "deb_cnt",
             "pend_slot", "pend_dir", "ev_valid", "ev_kind", "ev_key",
             "(other)"]
    for reg_name in order:
        if reg_name in groups:
            extra = (f"  [RTL width {RTL_REGS[reg_name]}]"
                     if reg_name in RTL_REGS else "")
            print(f"  - {reg_name:10s}: {groups[reg_name]:3d} bits{extra}")

    print(f"latch cells     : {len(latch_cells)}")
    for name, ctype in latch_cells:
        print(f"  LATCH: {name} ({ctype})")

    # Sanity: every physical RTL reg must be present and match its width
    width_ok = all(groups.get(r, 0) == w for r, w in RTL_REGS.items())
    if not width_ok:
        print("FAIL: flip-flop attribution does not match RTL register widths")
        for r, w in RTL_REGS.items():
            print(f"  {r}: got {groups.get(r, 0)} bits, expected {w}")

    ok = True
    if latch_cells:
        print("FAIL: inferred latches present")
        ok = False
    if total_ff_bits > args.ff_budget:
        print(f"FAIL: FF bits {total_ff_bits} exceed budget {args.ff_budget}")
        ok = False
    if not width_ok:
        ok = False
    if ok:
        print(f"PASS: 0 latches, {total_ff_bits} FF bits <= {args.ff_budget}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
