#!/usr/bin/env python
"""Vietnamese receipt OCR - command line interface.

  python main.py check-env                         environment + Vietnamese model verification
  python main.py extract IMAGE_OR_DIR              OCR + extraction -> JSON (results/predictions)
  python main.py split   --dataset real            leakage-safe 70/15/15 split by merchant group
  python main.py evaluate --dataset real --split validation
  python main.py evaluate --dataset real --split test --final     (only when everything is frozen)
  python main.py demo                              synthetic sample, simulated OCR: code-path test only
"""
from __future__ import annotations

import argparse
import hashlib
import json
import platform
import sys
from dataclasses import asdict
from datetime import datetime
from importlib import metadata
from pathlib import Path
from typing import Any, Dict, Optional

from config.settings import (DATASETS, DEFAULT_PREPROCESS_PRESET, PREDICTIONS_DIR, PREPROCESS_PRESETS,
                             REPORTS_DIR, SPLIT_NAMES, VISUALIZATIONS_DIR, ExtractionConfig, OCRConfig,
                             SplitConfig, ValidationConfig, VietOCRConfig, IMAGE_EXTENSIONS)
from src import dataset as ds_mod
from src.evaluation import (evaluate_records, field_metrics, format_report, per_receipt_table, save_report,
                            summarize)
from src.ocr_engine import (PaddleOCREngine, ReplayOCREngine, compare_vietnamese_models, pick_best_model,
                            verify_vietnamese_support)
from src.pipeline import ReceiptPipeline
from src.vietocr_engine import INSTALL_HINT, PaddleVietOCREngine
from src.utils import get_logger, list_images, read_json, to_jsonable, write_json
from src.visualization import BANNER_SYNTH, plot_error_rates, plot_field_metrics

log = get_logger("main")


def _version(pkg: str) -> Optional[str]:
    try:
        return metadata.version(pkg)
    except metadata.PackageNotFoundError:
        return None


OCR_VERSIONS = ["PP-OCRv6", "PP-OCRv5", "PP-OCRv3"]


def _ocr_cfg(args) -> OCRConfig:
    return OCRConfig(ocr_version=getattr(args, "ocr_version", None))


def _preflight_engine(engine, allow_partial: bool) -> Optional[int]:
    """Load the OCR model and make sure it can really write Vietnamese BEFORE anything is measured.

    Returns an exit code to stop with, or None to continue.  Replay/fake engines are skipped.
    """
    if not hasattr(engine, "vietnamese_report"):
        return None
    try:
        engine._build()
    except Exception as exc:
        print(f"The OCR engine could not be loaded -- NO results were produced.\n{exc}")
        return 1
    rep = engine.vietnamese_report()
    if rep["status"] == "partial" and not allow_partial:
        print(f"REFUSED: the recognition model '{rep.get('rec_model')}' cannot output {len(rep['missing_chars'])} of "
              f"{rep['required_chars']} Vietnamese letters, so any accuracy measured with it would be misleading.\n"
              "  1. python main.py check-env --compare-models      (finds the best available model)\n"
              "  2. rerun with  --ocr-version <the recommended one>\n"
              "  (--allow-partial-model overrides this; the report is then tagged PARTIALMODEL.)")
        return 5
    if rep["status"] == "unverified":
        print(f"WARNING: could not verify Vietnamese support of the model: {rep.get('detail')}")
    return None


def make_engine(name: str, dataset_name: str, ocr_cfg: OCRConfig):
    if name == "replay":
        return ReplayOCREngine(DATASETS[dataset_name].images_dir.parent / "ocr_fixtures")
    if name == "paddle_vietocr":
        return PaddleVietOCREngine(VietOCRConfig())
    return PaddleOCREngine(ocr_cfg)


# --------------------------------------------------------------------------- #
def _print_comparison(rows) -> int:
    print("\nVietnamese recognition models available in this PaddleOCR (dictionary read from the downloaded weights):\n")
    print(f"{'--ocr-version':14s} {'recognition model':32s} {'status':11s} {'missing letters':16s} dict size")
    for r in rows:
        missing = "n/a" if r["missing"] is None else f"{len(r['missing'])}/{r['required']}"
        print(f"{str(r['ocr_version']):14s} {str(r['rec_model']):32s} {r['status']:11s} {missing:16s} {r['dict_size']}")
        if r["status"] == "unverified":
            print(f"    detail: {r['detail']}")
    best = pick_best_model(rows)
    if best is None:
        print("\nRESULT: no candidate could be verified (see details above).")
        return 3
    flag = f"--ocr-version {best['ocr_version']}" if best["ocr_version"] else "(the default, no flag)"
    if best["status"] == "supported":
        print(f"\nRESULT: use {flag}  ->  '{best['rec_model']}' contains all {best['required']} Vietnamese letters.")
        return 0
    print(f"\nRESULT: NO available model contains every Vietnamese letter. The closest is {flag} "
          f"('{best['rec_model']}', {len(best['missing'])} letters missing: {''.join(best['missing'])}).\n"
          "Accents on those letters would be lost or replaced, so do not treat accuracy numbers from it as final; "
          "a Vietnamese-specific recogniser would be the next step.")
    return 3


def _check_vietocr(args) -> int:
    """Load PaddleOCR detection + VietOCR and check VietOCR's vocabulary against the 134 Vietnamese letters."""
    eng = make_engine("paddle_vietocr", "real", OCRConfig())
    try:
        eng._build()
    except Exception as exc:
        print(f"\nVietOCR engine could NOT be loaded: {exc}\n(install command: {INSTALL_HINT})")
        return 1
    rep = eng.vietnamese_report()
    print("\nVietOCR vocabulary check:")
    print(json.dumps(rep, ensure_ascii=False, indent=2))
    if rep["status"] == "supported":
        print("\nRESULT: SUPPORTED - PaddleOCR detection + VietOCR recognition can write all 134 Vietnamese letters. "
              "Use  --engine paddle_vietocr")
        return 0
    print("\nRESULT: PARTIAL - the VietOCR vocabulary misses: " + "".join(rep["missing_chars"]))
    return 3


def cmd_check_env(args) -> int:
    pkgs = ["paddleocr", "paddlepaddle", "paddlex", "opencv-contrib-python", "opencv-python", "numpy", "pandas",
            "pillow", "matplotlib", "pytest"]
    print(f"Python {platform.python_version()} ({sys.executable})")
    for p in pkgs:
        print(f"  {p:24s} {_version(p) or 'NOT INSTALLED'}")
    if getattr(args, "engine", "paddle") == "paddle_vietocr":
        return _check_vietocr(args)
    if getattr(args, "compare_models", False):
        return _print_comparison(compare_vietnamese_models("vi"))
    cfg = _ocr_cfg(args)
    if args.load_model:
        # Load FIRST: on a first run the models are only downloaded here, and the dictionary
        # check needs them on disk.  (Checking before loading always said "unverified".)
        eng = PaddleOCREngine(cfg)
        try:
            eng._build()
            print("\nPaddleOCR pipeline loaded OK:", json.dumps(eng.describe(), ensure_ascii=False))
        except Exception as exc:
            print(f"\nPaddleOCR pipeline could NOT be loaded: {exc}")
            return 1
    rep = verify_vietnamese_support(cfg.lang, cfg.ocr_version, args.rec_model_dir)
    print("\nVietnamese recognition check (reads the model's real character dictionary):")
    print(json.dumps(rep, ensure_ascii=False, indent=2))
    if rep["status"] == "supported":
        print("\nRESULT: SUPPORTED - every Vietnamese letter is in the recognition model's dictionary.")
    elif rep["status"] == "partial":
        print("\nRESULT: PARTIAL - the model cannot output the letters listed in 'missing_chars'. "
              "Do not measure accuracy with this model. Run:  python main.py check-env --compare-models")
    else:
        print("\nRESULT: UNVERIFIED - " + ("run again with --load-model so the models are downloaded first."
              if not args.load_model else "see 'detail' above."))
    return 0 if rep["status"] == "supported" else 3


def cmd_extract(args) -> int:
    target = Path(args.path)
    paths = list_images(target, IMAGE_EXTENSIONS) if target.is_dir() else [target]
    if not paths:
        log.error("No images found at %s", target)
        return 2
    engine = ReplayOCREngine(args.fixtures) if args.engine == "replay" else make_engine(args.engine, "real", _ocr_cfg(args))
    if args.engine != "replay":
        _preflight_engine(engine, allow_partial=True)  # prints a warning if the model cannot write Vietnamese
    pipe = ReceiptPipeline(engine, PREPROCESS_PRESETS[args.preset])
    out_dir = Path(args.out)
    failed = 0
    for p in paths:
        res = pipe.process_image(p)
        write_json(out_dir / f"{p.stem}.json", res)
        status = res["meta"]["status"]
        failed += status != "ok"
        print(f"{p.name}: {status}" + (f" ({res['meta']['error']})" if status != "ok" else
              f" total={res['total_amount']} date={res['receipt_date']} review={res['review']['needs_review']}"))
    print(f"JSON written to {out_dir}")
    return 1 if failed == len(paths) else 0


def cmd_split(args) -> int:
    ds = DATASETS[args.dataset]
    records = ds_mod.collect_records(ds)
    if records.empty:
        print(f"No annotated images found in {ds.images_dir} / {ds.annotations_dir}.\n"
              f"Add images and annotations first (see README, 'Adding real receipts').")
        return 2
    existing = None
    if ds.splits_file.exists() and not args.force:
        existing = ds_mod.load_splits(ds.splits_file)
        print(f"Keeping existing assignments in {ds.splits_file} (use --force to re-split from scratch).")
    splits = ds_mod.make_splits(records, SplitConfig(seed=args.seed), existing)
    ds_mod.save_splits(splits, ds.splits_file)
    rep = ds_mod.split_report(splits)
    print(json.dumps(rep, indent=2))
    return 0


def _config_hash(*cfgs: Any) -> str:
    return hashlib.sha1(json.dumps([to_jsonable(c) for c in cfgs], sort_keys=True).encode()).hexdigest()[:10]


def _guard_test_split(args, cfg_hash: str, record: bool = True) -> Optional[int]:
    """The test set may only be used for the final, frozen configuration.

    ``record=False`` only enforces the ``--final`` rule.  The access is logged (and a repeat-use
    warning printed) with ``record=True``, which is called only once a non-empty test split was found,
    so a run that evaluated nothing never counts as a use of the test set.
    """
    if args.split != "test":
        return None
    if not args.final:
        print("Refusing to evaluate the TEST split without --final.\n"
              "The test set must not be used to tune preprocessing, extraction rules or model settings.\n"
              "Tune on --split validation; run the test split once, when everything is frozen.")
        return 4
    if not record:
        return None
    log_path = REPORTS_DIR / "test_set_access_log.jsonl"
    prior = []
    if log_path.exists():
        prior = [json.loads(l) for l in log_path.read_text(encoding="utf-8").splitlines() if l.strip()]
    prior = [p for p in prior if p.get("dataset") == args.dataset]
    if prior:
        print(f"WARNING: the {args.dataset} test split was already evaluated {len(prior)} time(s) "
              f"(config hashes: {sorted({p['config_hash'] for p in prior})}). Re-running after changes "
              f"means the test set is no longer a clean held-out estimate.")
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with open(log_path, "a", encoding="utf-8") as f:
        f.write(json.dumps({"time": datetime.now().isoformat(timespec="seconds"), "dataset": args.dataset,
                            "engine": args.engine, "preset": args.preset, "config_hash": cfg_hash}) + "\n")
    return None


def cmd_evaluate(args) -> int:
    ds = DATASETS[args.dataset]
    synthetic = args.dataset == "sample" or args.engine == "replay"
    ocr_cfg, ext_cfg, val_cfg = _ocr_cfg(args), ExtractionConfig(), ValidationConfig()
    pre_cfg = PREPROCESS_PRESETS[args.preset]
    cfg_hash = _config_hash(ocr_cfg.to_dict(), pre_cfg.to_dict(), asdict(ext_cfg), asdict(val_cfg))
    rc = _guard_test_split(args, cfg_hash, record=False)  # refuse early; log only if data is really evaluated
    if rc is not None:
        return rc

    records = ds_mod.collect_records(ds)
    if records.empty:
        print(f"No annotated receipts in {ds.images_dir}. Nothing to evaluate -- NO results were produced.\n"
              f"Add real receipts + annotations (README, 'Adding real receipts'), then run  python main.py split.")
        return 2
    try:
        splits = ds_mod.load_splits(ds.splits_file)
    except FileNotFoundError as exc:
        print(exc)
        return 2
    subset = ds_mod.split_records(records, splits, args.split)
    if subset.empty:
        print(f"The '{args.split}' split is empty -- NO results were produced.")
        return 2
    engine = make_engine(args.engine, args.dataset, ocr_cfg)
    allow_partial = bool(getattr(args, "allow_partial_model", False))
    rc = _preflight_engine(engine, allow_partial)  # model must load and be able to write Vietnamese
    if rc is not None:
        return rc
    _guard_test_split(args, cfg_hash, record=True)  # now the test set is really about to be used

    pipe = ReceiptPipeline(engine, pre_cfg, ext_cfg, val_cfg)
    tag = f"{'SYNTHETIC_' if synthetic else ''}{args.dataset}_{args.split}_{args.engine}_{args.preset}"
    if ocr_cfg.ocr_version and args.engine == "paddle":
        tag += f"_{ocr_cfg.ocr_version}"
    if allow_partial and hasattr(engine, "vietnamese_report") and engine.vietnamese_report()["status"] == "partial":
        tag += "_PARTIALMODEL"
    pred_dir = PREDICTIONS_DIR / tag

    def process(path: str, image_id: str) -> Dict[str, Any]:
        res = pipe.process_image(path, image_id)
        write_json(pred_dir / f"{image_id}.json", res)
        return res

    results = evaluate_records(subset, process, ds_mod.load_annotation)
    summary = summarize(results)
    fields = field_metrics([r.comparison["outcomes"] for r in results])
    per_receipt = per_receipt_table(results)

    split_rep = ds_mod.split_report(splits)
    warnings = list(split_rep["warnings"])
    if len(subset) < SplitConfig().min_reliable_receipts:
        warnings.append(f"Only {len(subset)} receipts evaluated (< {SplitConfig().min_reliable_receipts}): "
                        f"treat every number as a rough indication, not a reliable estimate.")
    if synthetic:
        warnings.insert(0, BANNER_SYNTH)
    if summary["n_failed"]:
        errs = sorted({r.error for r in results if r.error})
        warnings.append(f"{summary['n_failed']} receipts failed to process and were scored as empty predictions. "
                        f"Errors: {errs[:3]}")
    vi = verify_vietnamese_support(ocr_cfg.lang, ocr_cfg.ocr_version) if args.engine == "paddle" else None
    summary.update({
        "tag": tag, "synthetic": synthetic, "timestamp": datetime.now().isoformat(timespec="seconds"),
        "dataset": {"name": args.dataset, "split": args.split, "n_in_split": int(len(subset)),
                    "split_sizes": split_rep["splits"], "leakage_groups": split_rep["leakage_groups"]},
        "config": {"preprocess_preset": args.preset, "preprocess": pre_cfg.to_dict(), "ocr": engine.describe(),
                   "extraction": asdict(ext_cfg), "validation": asdict(val_cfg), "config_hash": cfg_hash},
        "vietnamese_model_check": vi,
        "environment": {"python": platform.python_version(), "paddleocr": _version("paddleocr"),
                        "paddlepaddle": _version("paddlepaddle")},
        "warnings": warnings,
        "notes": ["The OCR model is pretrained and was not trained or fine-tuned on this dataset.",
                  "Failed receipts are scored as empty predictions (all fields missing, CER/WER = 1.0 per reference unit)."],
    })
    paths = save_report(REPORTS_DIR, tag, summary, fields, per_receipt)
    banner = BANNER_SYNTH if synthetic else None
    plot_field_metrics(fields, VISUALIZATIONS_DIR / f"{tag}_field_metrics.png",
                       f"Field extraction - {args.dataset}/{args.split} ({len(subset)} receipts)", banner)
    plot_error_rates(per_receipt, VISUALIZATIONS_DIR / f"{tag}_cer_wer.png",
                     f"CER / WER per receipt - {args.dataset}/{args.split}", banner)
    print(format_report(summary, fields, header=("=" * 78 + "\n" + (BANNER_SYNTH + "\n" if synthetic else "") +
                                                 f"Evaluation report: {tag}\n" + "=" * 78)))
    print("\nSaved:", *[str(p) for p in paths.values()], sep="\n  ")
    return 0 if summary["n_successful"] else 1


def cmd_demo(args) -> int:
    """Synthetic sample + simulated OCR.  Exercises code paths only."""
    ds = DATASETS["sample"]
    if not ds.images_dir.exists() or not list(ds.images_dir.glob("*.png")):
        print("Synthetic sample missing. Generate it with:  python scripts/make_synthetic_sample.py")
        return 2
    records = ds_mod.collect_records(ds)
    existing = ds_mod.load_splits(ds.splits_file) if ds.splits_file.exists() else None
    ds_mod.save_splits(ds_mod.make_splits(records, SplitConfig(), existing), ds.splits_file)
    ns = argparse.Namespace(dataset="sample", split=args.split, engine="replay", preset=args.preset,
                            final=args.final)
    return cmd_evaluate(ns)


# --------------------------------------------------------------------------- #
def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Vietnamese receipt OCR", formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    c = sub.add_parser("check-env", help="show versions and verify the Vietnamese recognition dictionary")
    c.add_argument("--rec-model-dir", default=None, help="explicit local recognition model directory")
    c.add_argument("--load-model", action="store_true", help="also try to instantiate PaddleOCR (downloads models)")
    c.add_argument("--compare-models", action="store_true",
                   help="download and dictionary-check every candidate Vietnamese model, then recommend one")
    c.add_argument("--ocr-version", default=None, choices=OCR_VERSIONS, help="PaddleOCR model generation to check")
    c.add_argument("--engine", default="paddle", choices=["paddle", "paddle_vietocr"],
                   help="paddle_vietocr = PaddleOCR detection + VietOCR recognition (check its vocabulary)")
    c.set_defaults(fn=cmd_check_env)

    e = sub.add_parser("extract", help="run the pipeline on an image or a folder")
    e.add_argument("path")
    e.add_argument("--out", default=str(PREDICTIONS_DIR))
    e.add_argument("--preset", default=DEFAULT_PREPROCESS_PRESET, choices=sorted(PREPROCESS_PRESETS))
    e.add_argument("--engine", default="paddle", choices=["paddle", "paddle_vietocr", "replay"])
    e.add_argument("--ocr-version", default=None, choices=OCR_VERSIONS, help="PaddleOCR model generation (see check-env --compare-models)")
    e.add_argument("--fixtures", default=str(DATASETS["sample"].images_dir.parent / "ocr_fixtures"),
                   help="replay engine only: folder of simulated OCR fixtures")
    e.set_defaults(fn=cmd_extract)

    s = sub.add_parser("split", help="create / extend the group-aware 70/15/15 split")
    s.add_argument("--dataset", default="real", choices=sorted(DATASETS))
    s.add_argument("--seed", type=int, default=SplitConfig().seed)
    s.add_argument("--force", action="store_true", help="discard existing assignments (changes the test set!)")
    s.set_defaults(fn=cmd_split)

    v = sub.add_parser("evaluate", help="evaluate one split and write the report")
    v.add_argument("--dataset", default="real", choices=sorted(DATASETS))
    v.add_argument("--split", default="validation", choices=SPLIT_NAMES)
    v.add_argument("--engine", default="paddle", choices=["paddle", "paddle_vietocr", "replay"])
    v.add_argument("--ocr-version", default=None, choices=OCR_VERSIONS, help="PaddleOCR model generation (see check-env --compare-models)")
    v.add_argument("--allow-partial-model", action="store_true",
                   help="evaluate even if the model cannot write all Vietnamese letters (report is tagged PARTIALMODEL)")
    v.add_argument("--preset", default=DEFAULT_PREPROCESS_PRESET, choices=sorted(PREPROCESS_PRESETS))
    v.add_argument("--final", action="store_true", help="required for --split test")
    v.set_defaults(fn=cmd_evaluate)

    d = sub.add_parser("demo", help="synthetic sample + SIMULATED OCR (code-path test only)")
    d.add_argument("--split", default="validation", choices=SPLIT_NAMES)
    d.add_argument("--preset", default=DEFAULT_PREPROCESS_PRESET, choices=sorted(PREPROCESS_PRESETS))
    d.add_argument("--final", action="store_true")
    d.set_defaults(fn=cmd_demo)
    return p


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
