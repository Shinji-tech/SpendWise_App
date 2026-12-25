"""Copy just what a Hugging Face Space needs into a clean folder (default: ../hf_space).

Run from the receipt_ocr folder:   python scripts/stage_hf_space.py
Then push that folder to your Space (see deploy/HF_DEPLOY.md).  Test receipts, results and tests stay out.
"""
import shutil
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
out = Path(sys.argv[1]) if len(sys.argv) > 1 else root.parent / "hf_space"
if out.exists():
    for p in out.iterdir():
        if p.name != ".git":  # keep the git history if the Space is already cloned here
            shutil.rmtree(p) if p.is_dir() else p.unlink()
out.mkdir(parents=True, exist_ok=True)

for name in ("api", "config", "src"):
    shutil.copytree(root / name, out / name, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
for name in ("main.py", "requirements.txt", "Dockerfile", ".dockerignore"):
    shutil.copy2(root / name, out / name)
shutil.copy2(root / "deploy" / "HF_SPACE_README.md", out / "README.md")  # the Space reads its settings from README.md
(out / "data").mkdir(exist_ok=True)
assert (out / "api" / "static" / "index.html").exists() and (out / "Dockerfile").exists() and (out / "README.md").exists(), "staging is incomplete"
print(f"Space files are ready in: {out}")
print("Files:", ", ".join(sorted(p.name for p in out.iterdir() if p.name != ".git")))
