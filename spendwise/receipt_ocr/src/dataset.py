"""Dataset records, annotation checks and leakage-safe train/val/test splitting.

Annotation file  ``<annotations_dir>/<image_stem>.json``::

    {
      "image": "winmart_001.jpg",
      "merchant_group": "winmart",           # merchant / receipt template; used for splitting
      "source": "photo taken by ...",         # optional provenance
      "ground_truth_text": ["WinMart", ...],  # manually verified, one string per printed line
      "labels": {                             # manually verified structured labels
        "merchant_name": "WinMart", "receipt_date": "2026-11-20", "receipt_time": "14:30",
        "receipt_number": null, "items": [{"item_name": ..., "quantity": 2,
        "unit_price": 15000, "item_total": 30000}], "subtotal": 30000, "discount": 0,
        "tax": null, "total_amount": 30000, "payment_method": "Cash"
      }
    }

Splits are done by ``merchant_group`` so that receipts from one merchant/template
never appear in both development and test sets (data leakage).  Existing
assignments in ``splits.csv`` are never changed when new receipts are added.
"""
from __future__ import annotations

import random
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import pandas as pd

from config.settings import IMAGE_EXTENSIONS, SPLIT_NAMES, DatasetPaths, SplitConfig
from src.utils import get_logger, list_images, read_json

log = get_logger(__name__)

LABEL_KEYS = ("merchant_name", "receipt_date", "receipt_time", "receipt_number", "items",
              "subtotal", "discount", "tax", "total_amount", "payment_method")


def load_annotation(path: Path) -> Dict[str, Any]:
    return read_json(path)


def check_annotation(ann: Dict[str, Any]) -> List[str]:
    """Return a list of problems (empty == usable annotation)."""
    problems: List[str] = []
    if not isinstance(ann.get("labels"), dict):
        return ["missing 'labels' object"]
    for k in LABEL_KEYS:
        if k not in ann["labels"]:
            problems.append(f"labels.{k} missing (use null if the receipt does not show it)")
    if not ann.get("merchant_group"):
        problems.append("merchant_group missing (needed for leakage-safe splitting)")
    gt = ann.get("ground_truth_text")
    if gt is not None and not isinstance(gt, (list, str)):
        problems.append("ground_truth_text must be a list of lines or a string")
    for n, it in enumerate(ann["labels"].get("items") or []):
        if not it.get("item_name"):
            problems.append(f"labels.items[{n}].item_name missing")
    return problems


def collect_records(ds: DatasetPaths) -> pd.DataFrame:
    """All images that have an annotation file, one row each."""
    rows = []
    for img in list_images(ds.images_dir, IMAGE_EXTENSIONS):
        ann_path = ds.annotations_dir / f"{img.stem}.json"
        if not ann_path.is_file():
            log.warning("No annotation for %s -- skipped", img.name)
            continue
        ann = load_annotation(ann_path)
        problems = check_annotation(ann)
        if problems:
            log.warning("Annotation problems in %s: %s", ann_path.name, "; ".join(problems))
        rows.append({"image_id": img.stem, "image_path": str(img), "annotation_path": str(ann_path),
                     "merchant_group": ann.get("merchant_group") or img.stem,
                     "annotation_problems": len(problems)})
    return pd.DataFrame(rows, columns=["image_id", "image_path", "annotation_path", "merchant_group",
                                       "annotation_problems"])


def make_splits(records: pd.DataFrame, cfg: Optional[SplitConfig] = None,
                existing: Optional[pd.DataFrame] = None) -> pd.DataFrame:
    """Assign every merchant group to development / validation / test.

    Greedy, deterministic (seeded): largest groups first, each goes to the split
    furthest below its target share.  Assignments already present in ``existing``
    are kept, and receipts of an already-assigned group inherit its split.
    """
    cfg = cfg or SplitConfig()
    if records.empty:
        return pd.DataFrame(columns=["image_id", "merchant_group", "split"])
    group_split: Dict[str, str] = {}
    if existing is not None and not existing.empty:
        group_split = existing.drop_duplicates("merchant_group").set_index("merchant_group")["split"].to_dict()
    sizes = records.groupby("merchant_group").size().to_dict()
    total = sum(sizes.values())
    targets = dict(zip(SPLIT_NAMES, (r * total for r in cfg.ratios)))
    current = {s: 0 for s in SPLIT_NAMES}
    for g, s in group_split.items():
        if g in sizes:
            current[s] += sizes[g]
    new_groups = [g for g in sizes if g not in group_split]
    rng = random.Random(cfg.seed)
    rng.shuffle(new_groups)  # seeded tie-breaking
    new_groups.sort(key=lambda g: -sizes[g])  # stable: keeps shuffled order among equal sizes
    for g in new_groups:
        s = max(SPLIT_NAMES, key=lambda name: targets[name] - current[name])
        group_split[g] = s
        current[s] += sizes[g]
    out = records[["image_id", "merchant_group"]].copy()
    out["split"] = out["merchant_group"].map(group_split)
    return out.sort_values(["split", "merchant_group", "image_id"]).reset_index(drop=True)


def save_splits(splits: pd.DataFrame, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    splits.to_csv(path, index=False, encoding="utf-8")


def load_splits(path: Path) -> pd.DataFrame:
    if not path.is_file():
        raise FileNotFoundError(f"{path} not found. Create it with:  python main.py split")
    return pd.read_csv(path, dtype=str)


def split_report(splits: pd.DataFrame, cfg: Optional[SplitConfig] = None) -> Dict[str, Any]:
    """Sizes, group counts, leakage check and reliability warnings."""
    cfg = cfg or SplitConfig()
    rep: Dict[str, Any] = {"n_receipts": int(len(splits)), "splits": {}, "warnings": []}
    for s in SPLIT_NAMES:
        sub = splits[splits["split"] == s]
        rep["splits"][s] = {"receipts": int(len(sub)), "merchant_groups": int(sub["merchant_group"].nunique())}
        if len(sub) == 0:
            rep["warnings"].append(f"{s} split is empty")
        elif len(sub) < cfg.min_reliable_receipts and s != "development":
            rep["warnings"].append(f"{s} split has only {len(sub)} receipts (< {cfg.min_reliable_receipts}); "
                                   f"metrics will have wide uncertainty")
    groups_multi = splits.groupby("merchant_group")["split"].nunique()
    leaked = sorted(groups_multi[groups_multi > 1].index)
    rep["leakage_groups"] = leaked
    if leaked:
        rep["warnings"].append(f"merchant groups present in several splits: {leaked}")
    return rep


def split_records(records: pd.DataFrame, splits: pd.DataFrame, split: str) -> pd.DataFrame:
    if split not in SPLIT_NAMES:
        raise ValueError(f"split must be one of {SPLIT_NAMES}")
    ids = set(splits.loc[splits["split"] == split, "image_id"])
    return records[records["image_id"].isin(ids)].reset_index(drop=True)
