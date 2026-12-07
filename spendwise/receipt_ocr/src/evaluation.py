"""OCR / extraction evaluation: CER, WER and field-level precision / recall / F1.

Normalisation policy (applied equally to reference and prediction):
  * text: Unicode NFC + whitespace collapse.  Diacritics are NEVER removed.
  * merchant name: additionally case-insensitive ("WINMART" == "WinMart").
  * dates: any supported spelling -> ISO.   amounts: parsed to numbers, never rounded.
  * discount: ``null`` and ``0`` both mean "no discount" (a receipt without a discount
    line simply has none).  No other field treats null as 0.

Metrics are reported SEPARATELY; they are never merged into one "accuracy".
"""
from __future__ import annotations

import difflib
import json
import statistics
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import pandas as pd

from src.utils import (collapse_ws, get_logger, nfc, normalize_amount, normalize_date, normalize_text,
                       to_jsonable)

log = get_logger(__name__)


# --------------------------------------------------------------------------- #
# CER / WER
# --------------------------------------------------------------------------- #
def edit_ops(ref: Sequence, hyp: Sequence) -> Tuple[int, int, int]:
    """Levenshtein alignment -> (substitutions, deletions, insertions), ref -> hyp."""
    n, m = len(ref), len(hyp)
    if n == 0:
        return 0, 0, m
    if m == 0:
        return 0, n, 0
    # full DP table (receipts are short; keeps the backtrace simple and exact)
    prev = list(range(m + 1))
    table = [prev]
    for i in range(1, n + 1):
        cur = [i] + [0] * m
        ri = ref[i - 1]
        for j in range(1, m + 1):
            cost = 0 if ri == hyp[j - 1] else 1
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
        table.append(cur)
        prev = cur
    i, j, s, d, ins = n, m, 0, 0, 0
    while i > 0 or j > 0:
        if i > 0 and j > 0 and table[i][j] == table[i - 1][j - 1] + (0 if ref[i - 1] == hyp[j - 1] else 1):
            if ref[i - 1] != hyp[j - 1]:
                s += 1
            i, j = i - 1, j - 1
        elif i > 0 and table[i][j] == table[i - 1][j] + 1:
            d += 1
            i -= 1
        else:
            ins += 1
            j -= 1
    return s, d, ins


def _rate(ref_seq: Sequence, hyp_seq: Sequence) -> Dict[str, Any]:
    s, d, i = edit_ops(ref_seq, hyp_seq)
    n = len(ref_seq)
    return {"substitutions": s, "deletions": d, "insertions": i, "errors": s + d + i, "ref_len": n,
            "rate": ((s + d + i) / n) if n else None}


def text_for_metrics(text: Any) -> str:
    """List of lines or string -> one NFC string, single-spaced (line breaks are not scored)."""
    if isinstance(text, (list, tuple)):
        text = " ".join(str(t) for t in text)
    return collapse_ws(nfc(text or ""))


def cer(reference: Any, hypothesis: Any) -> Dict[str, Any]:
    """CER = (S + D + I) / characters in reference.  Case and diacritics are scored."""
    return _rate(text_for_metrics(reference), text_for_metrics(hypothesis))


def wer(reference: Any, hypothesis: Any) -> Dict[str, Any]:
    """WER = (S + D + I) / words in reference (whitespace tokens = Vietnamese syllables)."""
    return _rate(text_for_metrics(reference).split(), text_for_metrics(hypothesis).split())


# --------------------------------------------------------------------------- #
# Field comparison
# --------------------------------------------------------------------------- #
OUTCOMES = ("correct", "incorrect", "missing", "spurious")

SCALAR_FIELDS = ("merchant_name", "receipt_date", "total_amount", "discount")
ITEM_FIELDS = ("item_name", "item_quantity", "item_unit_price", "item_total")
ALL_FIELDS = SCALAR_FIELDS + ITEM_FIELDS


def _norm(field_name: str, value: Any):
    if value is None or value == "":
        return None
    if field_name == "merchant_name" or field_name == "item_name":
        v = normalize_text(str(value), casefold=True)
        return v or None
    if field_name == "receipt_date":
        return normalize_date(value)
    return normalize_amount(value)  # amounts / quantities: exact numeric value


def compare_value(field_name: str, label: Any, pred: Any) -> Optional[str]:
    """-> 'correct' | 'incorrect' (wrong value) | 'missing' (label present, pred null)
    | 'spurious' (label null, pred present) | None (both absent: nothing to score)."""
    l, p = _norm(field_name, label), _norm(field_name, pred)
    if field_name == "discount":  # null == 0 == "no discount"
        l = None if l in (None, 0.0) else l
        p = None if p in (None, 0.0) else p
    if l is None and p is None:
        return None
    if l is None:
        return "spurious"
    if p is None:
        return "missing"
    if field_name in ("item_quantity", "item_unit_price", "item_total", "total_amount", "discount"):
        return "correct" if abs(l - p) < 1e-6 else "incorrect"
    return "correct" if l == p else "incorrect"


def align_items(label_items: Sequence[Dict[str, Any]], pred_items: Sequence[Dict[str, Any]],
                min_score: float = 0.5) -> List[Tuple[Optional[int], Optional[int]]]:
    """One-to-one greedy alignment of predicted to labelled items.

    score = accent-sensitive name similarity (+0.25 when item totals are equal).  Alignment
    only decides WHICH items are compared; each compared field is still judged on its value.
    Returns (label_idx, pred_idx) pairs; unmatched items have None on the other side.
    """
    cands = []
    for i, li in enumerate(label_items):
        ln = normalize_text(li.get("item_name"), casefold=True)
        lt = normalize_amount(li.get("item_total"))
        for j, pj in enumerate(pred_items):
            pn = normalize_text(pj.get("item_name"), casefold=True)
            sc = difflib.SequenceMatcher(None, ln, pn).ratio() if ln and pn else 0.0
            pt = normalize_amount(pj.get("item_total"))
            if lt is not None and pt is not None and abs(lt - pt) < 1e-6:
                sc += 0.25
            if sc >= min_score:
                cands.append((sc, -abs(i - j), i, j))
    cands.sort(reverse=True)
    used_l, used_p, pairs = set(), set(), []
    for sc, _, i, j in cands:
        if i in used_l or j in used_p:
            continue
        used_l.add(i)
        used_p.add(j)
        pairs.append((i, j))
    pairs += [(i, None) for i in range(len(label_items)) if i not in used_l]
    pairs += [(None, j) for j in range(len(pred_items)) if j not in used_p]
    return sorted(pairs, key=lambda t: (t[0] if t[0] is not None else 10**6, t[1] if t[1] is not None else 10**6))


_ITEM_KEY = {"item_name": "item_name", "item_quantity": "quantity", "item_unit_price": "unit_price",
             "item_total": "item_total"}


def compare_receipt(label: Dict[str, Any], pred: Dict[str, Any]) -> Dict[str, Any]:
    """Outcome lists per field for one receipt, plus whole-item-list exact match."""
    out: Dict[str, List[str]] = {f: [] for f in ALL_FIELDS}
    for f in SCALAR_FIELDS:
        o = compare_value(f, label.get(f), pred.get(f))
        if o:
            out[f].append(o)
    l_items, p_items = label.get("items") or [], pred.get("items") or []
    pairs = align_items(l_items, p_items)
    all_items_exact = True
    for i, j in pairs:
        for f, key in _ITEM_KEY.items():
            lv = l_items[i].get(key) if i is not None else None
            pv = p_items[j].get(key) if j is not None else None
            if i is None:  # predicted item with no counterpart
                o = "spurious" if _norm(f, pv) is not None else None
            elif j is None:  # labelled item that was not found
                o = "missing" if _norm(f, lv) is not None else None
            else:
                o = compare_value(f, lv, pv)
            if o:
                out[f].append(o)
            if o in ("incorrect", "missing", "spurious"):
                all_items_exact = False
    return {"outcomes": out, "items_exact": (all_items_exact if (l_items or p_items) else None),
            "n_label_items": len(l_items), "n_pred_items": len(p_items)}


# --------------------------------------------------------------------------- #
# Aggregation
# --------------------------------------------------------------------------- #
def _div(a: float, b: float) -> Optional[float]:
    return (a / b) if b else None


def field_metrics(per_receipt: Sequence[Dict[str, List[str]]]) -> pd.DataFrame:
    """Counts and precision / recall / F1 / exact-match for every field.

      precision = correct / (correct + incorrect + spurious)   # of what was predicted
      recall    = correct / (correct + incorrect + missing)    # of what was labelled
      exact_match_accuracy = correct / labelled instances      # (= recall for single-value fields)

    A wrong value counts as one incorrect prediction (hurts both precision and recall).
    ``None`` means "undefined" (no predictions / no labels), never 0.
    """
    rows = []
    for f in ALL_FIELDS:
        c = {o: sum(r.get(f, []).count(o) for r in per_receipt) for o in OUTCOMES}
        labelled = c["correct"] + c["incorrect"] + c["missing"]
        predicted = c["correct"] + c["incorrect"] + c["spurious"]
        p, r_ = _div(c["correct"], predicted), _div(c["correct"], labelled)
        if labelled + predicted == 0:
            f1 = None  # nothing labelled and nothing predicted: undefined
        elif c["correct"] == 0:
            f1 = 0.0
        else:
            f1 = 2 * p * r_ / (p + r_)
        rows.append({"field": f, "n_labeled": labelled, "n_predicted": predicted, **c,
                     "precision": p, "recall": r_, "f1": f1, "exact_match_accuracy": _div(c["correct"], labelled)})
    return pd.DataFrame(rows)


@dataclass
class ReceiptResult:
    image_id: str
    status: str  # "ok" | "error"
    error: Optional[str]
    processing_time_s: Optional[float]
    cer: Optional[Dict[str, Any]]
    wer: Optional[Dict[str, Any]]
    comparison: Dict[str, Any]
    needs_review: Optional[bool] = None


def evaluate_records(records: pd.DataFrame, process_fn: Callable[[str, str], Dict[str, Any]],
                     annotations: Callable[[str], Dict[str, Any]]) -> List[ReceiptResult]:
    """Run ``process_fn(image_path, image_id)`` on every record and score it.

    A receipt whose processing failed is scored with an EMPTY prediction (all fields
    missing, empty text) -- failures lower recall instead of silently vanishing.
    """
    results: List[ReceiptResult] = []
    for rec in records.itertuples(index=False):
        ann = annotations(rec.annotation_path)
        label = ann["labels"]
        gt_text = ann.get("ground_truth_text")
        try:
            pred = process_fn(rec.image_path, rec.image_id)
        except Exception as exc:  # last-resort guard: evaluation must finish
            pred = {"meta": {"status": "error", "error": f"{type(exc).__name__}: {exc}", "processing_time_s": None}}
        meta = pred.get("meta", {})
        ok = meta.get("status") == "ok"
        hyp_text = pred.get("ocr_text", "") if ok else ""
        results.append(ReceiptResult(
            image_id=rec.image_id, status="ok" if ok else "error", error=meta.get("error"),
            processing_time_s=meta.get("processing_time_s"),
            cer=cer(gt_text, hyp_text) if gt_text else None,
            wer=wer(gt_text, hyp_text) if gt_text else None,
            comparison=compare_receipt(label, pred if ok else {}),
            needs_review=(pred.get("review", {}) or {}).get("needs_review") if ok else None))
    return results


def summarize(results: Sequence[ReceiptResult]) -> Dict[str, Any]:
    n = len(results)
    ok = [r for r in results if r.status == "ok"]
    times = [r.processing_time_s for r in ok if r.processing_time_s is not None]
    with_text = [r for r in results if r.cer is not None]

    def agg(key: str) -> Dict[str, Any]:
        if not with_text:
            return {"micro": None, "macro_mean": None, "n_receipts": 0}
        errs = sum(getattr(r, key)["errors"] for r in with_text)
        ref = sum(getattr(r, key)["ref_len"] for r in with_text)
        per = [getattr(r, key)["rate"] for r in with_text if getattr(r, key)["rate"] is not None]
        return {"micro": _div(errs, ref), "macro_mean": statistics.fmean(per) if per else None,
                "substitutions": sum(getattr(r, key)["substitutions"] for r in with_text),
                "deletions": sum(getattr(r, key)["deletions"] for r in with_text),
                "insertions": sum(getattr(r, key)["insertions"] for r in with_text),
                "reference_length": ref, "n_receipts": len(with_text)}

    exact = [r.comparison["items_exact"] for r in results if r.comparison["items_exact"] is not None]
    return {
        "n_evaluated": n, "n_successful": len(ok), "n_failed": n - len(ok),
        "cer": agg("cer"), "wer": agg("wer"),
        "items_list_exact_match": {"correct": int(sum(exact)), "n": len(exact), "accuracy": _div(sum(exact), len(exact))},
        "needs_review": {"flagged": int(sum(1 for r in ok if r.needs_review)), "of": len(ok)},
        "processing_time_s": {"mean": statistics.fmean(times) if times else None,
                              "median": statistics.median(times) if times else None,
                              "min": min(times) if times else None, "max": max(times) if times else None},
    }


def per_receipt_table(results: Sequence[ReceiptResult]) -> pd.DataFrame:
    rows = []
    for r in results:
        row: Dict[str, Any] = {"image_id": r.image_id, "status": r.status, "error": r.error,
                               "processing_time_s": r.processing_time_s,
                               "cer": r.cer["rate"] if r.cer else None, "wer": r.wer["rate"] if r.wer else None,
                               "needs_review": r.needs_review}
        for f in ALL_FIELDS:
            o = r.comparison["outcomes"][f]
            row[f] = ",".join(o) if o else ""
        rows.append(row)
    return pd.DataFrame(rows)


def format_report(summary: Dict[str, Any], fields: pd.DataFrame, header: str = "") -> str:
    """Readable text version of the report (also printed by the CLI)."""
    def pct(x):
        return "  n/a " if x is None else f"{100 * x:5.1f}%"

    lines = []
    if header:
        lines += [header, ""]
    ds = summary.get("dataset", {})
    lines += [f"Split: {ds.get('split')}   receipts in split: {ds.get('n_in_split')}   "
              f"evaluated: {summary['n_evaluated']}   processed OK: {summary['n_successful']}   "
              f"failed: {summary['n_failed']}"]
    for key, name in (("cer", "CER"), ("wer", "WER")):
        a = summary[key]
        if a.get("n_receipts"):
            lines.append(f"{name}: corpus-level {pct(a['micro'])} | mean per receipt {pct(a['macro_mean'])} "
                         f"(S={a['substitutions']} D={a['deletions']} I={a['insertions']} / {a['reference_length']} ref units, "
                         f"{a['n_receipts']} receipts with reference text)")
        else:
            lines.append(f"{name}: n/a (no ground_truth_text available)")
    t = summary["processing_time_s"]
    if t["mean"] is not None:
        lines.append(f"Processing time per receipt: mean {t['mean']:.2f}s | median {t['median']:.2f}s | "
                     f"min {t['min']:.2f}s | max {t['max']:.2f}s")
    lines.append(f"Items list exact match: {summary['items_list_exact_match']['correct']}/{summary['items_list_exact_match']['n']}"
                 f"   flagged for manual review: {summary['needs_review']['flagged']}/{summary['needs_review']['of']}")
    lines.append("")
    tbl = fields.copy()
    for c in ("precision", "recall", "f1", "exact_match_accuracy"):
        tbl[c] = tbl[c].map(lambda v: "n/a" if v is None or pd.isna(v) else f"{100 * v:.1f}%")
    lines.append(tbl.to_string(index=False))
    for w in summary.get("warnings", []):
        lines.append(f"WARNING: {w}")
    return "\n".join(lines)


def save_report(out_dir: Path, tag: str, summary: Dict[str, Any], fields: pd.DataFrame,
                per_receipt: pd.DataFrame) -> Dict[str, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = {"summary": out_dir / f"{tag}_summary.json", "fields": out_dir / f"{tag}_field_metrics.csv",
             "per_receipt": out_dir / f"{tag}_per_receipt.csv"}
    with open(paths["summary"], "w", encoding="utf-8") as f:
        json.dump(to_jsonable({**summary, "field_metrics": fields.to_dict(orient="records")}), f,
                  ensure_ascii=False, indent=2)
    fields.to_csv(paths["fields"], index=False, encoding="utf-8")
    per_receipt.to_csv(paths["per_receipt"], index=False, encoding="utf-8")
    return paths
