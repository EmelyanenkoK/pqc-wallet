from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import argparse
import json
import subprocess
from build import HERE, build

def measure(config):
    radix, height, policy = config
    folder = build(args.out, radix, height, policy)
    records = []
    for mode in ("linked", "raw") if (radix,height)==(128,3) else ("linked",):
        cmd = ["node", str(HERE/"check.js"), str(folder), str(radix), str(height), policy, mode]
        output = subprocess.run(cmd, cwd=HERE.parents[1], text=True, capture_output=True)
        if output.returncode:
            raise RuntimeError(f"{config} {mode}\n{output.stderr}")
        row = json.loads(output.stdout)
        print(json.dumps(row),flush=True)
        records.append(row)
    return records

parser = argparse.ArgumentParser()
parser.add_argument("out", type=Path)
parser.add_argument("--only", nargs="+", help="Run selected policies")
args = parser.parse_args()
args.out=args.out.resolve()
profiles = [(128,3,policy) for policy in ("strict","expiry","order","both","receipt","receipt-word")]
profiles += [(64,h,policy) for h in (0,1,3) for policy in ("strict","both","expiry","receipt","receipt-word")]
profiles += [(64,0,policy) for policy in ("cache-strict","cache-expiry","cache-both","cache-receipt","cache-receipt-word")]
profiles += [(128,3,p) for p in ("receipt-lazy","receipt-head","receipt-commit")]
profiles += [(64,h,"receipt-head") for h in (0,1)]
profiles += [(64,0,"cache-receipt-head")]
if args.only:
    profiles = [c for c in profiles if c[2] in args.only]
with ThreadPoolExecutor(4) as pool:
    rows=[row for batch in pool.map(measure,profiles) for row in batch]
(args.out/("subset.json" if args.only else "summary.json")).write_text(json.dumps(rows,indent=2)+"\n")
