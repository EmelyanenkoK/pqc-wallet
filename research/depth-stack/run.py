"""Rebuild paired baseline and optimized wallets; run the existing functional and gas suite."""
from concurrent.futures import ThreadPoolExecutor
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import argparse
import json
import shutil
import subprocess

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1]
POLICY = HERE.parent / "accept-policy"
spec = spec_from_file_location("policy_build", POLICY / "build.py")
policy_build = module_from_spec(spec)
spec.loader.exec_module(policy_build)


def measure(job):
    height, policy = job
    folder = policy_build.build(args.out, 64, height, policy)
    rows = []
    for version in ("baseline", "optimized"):
        if version == "optimized":
            shutil.copy(HERE / "cache-signature.tolk", folder / "contracts")
            subprocess.run(["acton","build"], cwd=folder, check=True, stdout=subprocess.DEVNULL)
        for mode, directory in (("raw","acton"),("linked","linked")):
            subprocess.run(["node",POLICY/"check.js",folder,"64",str(height),policy,mode],
                           cwd=PROJECT, check=True, stdout=subprocess.DEVNULL)
            target = folder / (version + "-" + directory)
            shutil.copytree(folder / directory, target, dirs_exist_ok=True)
            data = json.loads((target/"results.json").read_text())
            tests = {t["name"]:t for t in data["rows"]}
            hit, cross = tests["hit"], tests["cross"]
            row = dict(keys=4**height, policy=policy, version=version, mode=mode,
                       hash=data["codeHash"], hit=hit["threshold"], cross=cross["threshold"],
                       gasHit=hit["gas"], gasCross=cross["gas"], tests=len(tests))
            rows.append(row)
            print(json.dumps(row),flush=True)
    return rows

if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("out", type=Path)
    args = cli.parse_args()
    args.out = args.out.resolve()
    with ThreadPoolExecutor(4) as pool:
        results = [r for batch in pool.map(measure, [(h,p) for h in (1,2,3) for p in ("receipt","receipt-commit")]) for r in batch]
    (args.out/"summary.json").write_text(json.dumps(results,indent=2)+"\n")
