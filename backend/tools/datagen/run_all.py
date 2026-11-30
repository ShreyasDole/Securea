"""Regenerates every new dataset file in dependency order. Usage: python -I run_all.py"""
import os, sys, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
REAL = os.path.join(HERE, "..", "realdata", "build.py")
print("== realdata/build.py")
rc = subprocess.run([sys.executable, "-I", REAL], cwd=os.path.dirname(REAL))
if rc.returncode:
    sys.exit(rc.returncode)
for script in ["gen_reference.py", "gen_events.py", "gen_docs.py", "gen_platform.py", "gen_eval.py", "gen_finalize.py"]:
    print("==", script)
    r = subprocess.run([sys.executable, "-I", os.path.join(HERE, script)], cwd=HERE)
    if r.returncode:
        sys.exit(r.returncode)
