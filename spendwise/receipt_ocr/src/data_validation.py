"""Consistency checks on extracted receipt data.

These checks only REPORT.  They never modify, "repair" or re-derive any value --
forcing numbers to add up would hide OCR errors from the user.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any, Dict, List, Optional

from config.settings import ValidationConfig


def _m(x) -> str:
    """Format an amount for messages: 1000000 -> '1.000.000' (Vietnamese thousands dots), never '1e+06'."""
    try:
        x = float(x)
    except (TypeError, ValueError):
        return str(x)
    return f"{int(round(x)):,}".replace(",", ".") if abs(x - round(x)) < 1e-9 else f"{x:,.2f}"


@dataclass
class Issue:
    code: str
    severity: str  # "error" -> needs review ; "warning" -> informational
    message: str
    fields: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {"code": self.code, "severity": self.severity, "message": self.message, "fields": self.fields}


def amounts_close(a: float, b: float, cfg: ValidationConfig) -> bool:
    """Equal within max(absolute VND tolerance, relative tolerance)."""
    return abs(a - b) <= max(cfg.abs_tolerance_vnd, cfg.rel_tolerance * max(abs(a), abs(b)))


def validate_receipt(data: Dict[str, Any], cfg: Optional[ValidationConfig] = None,
                     today: Optional[date] = None) -> Dict[str, Any]:
    """Return ``{"passed": bool, "issues": [...], "checks_run": [...]}``.

    ``passed`` is True when there is no *error*-severity issue.  Checks that lack
    the data they need (e.g. no subtotal) are skipped, not failed -- receipts do
    not always contain every field.
    """
    cfg = cfg or ValidationConfig()
    today = today or date.today()
    issues: List[Issue] = []
    ran: List[str] = []

    items = data.get("items") or []
    subtotal, discount, tax, total = (data.get(k) for k in ("subtotal", "discount", "tax", "total_amount"))
    disc = discount or 0
    item_totals = [i.get("item_total") for i in items]
    have_all_totals = bool(items) and all(t is not None for t in item_totals)
    items_sum = sum(item_totals) if have_all_totals else None

    # 1. per-item arithmetic: quantity * unit_price ~= item_total
    for n, it in enumerate(items):
        q, u, t = it.get("quantity"), it.get("unit_price"), it.get("item_total")
        if q is not None and u is not None and t is not None:
            ran.append("item_arithmetic")
            if not amounts_close(q * u, t, cfg):
                issues.append(Issue("item_arithmetic", "error",
                                    f"item {n + 1} '{it.get('item_name')}': {q} x {_m(u)} = {_m(q * u)}, but item total is {_m(t)}",
                                    [f"items[{n}]"]))

    # 2. item totals vs subtotal / total
    if items_sum is not None and subtotal is not None:
        ran.append("items_vs_subtotal")
        if not amounts_close(items_sum, subtotal, cfg):
            issues.append(Issue("items_vs_subtotal", "error",
                                f"sum of item totals ({_m(items_sum)}) differs from subtotal ({_m(subtotal)})",
                                ["items", "subtotal"]))
    elif items_sum is not None and total is not None and subtotal is None:
        ran.append("items_vs_total")
        # receipts differ on whether item prices include tax / are before discount, so accept the usual variants
        candidates = {total, total + disc}
        if tax:
            candidates |= {total - tax, total + disc - tax}
        if not any(amounts_close(items_sum, c, cfg) for c in candidates):
            issues.append(Issue("items_vs_total", "error",
                                f"sum of item totals ({_m(items_sum)}) does not match total ({_m(total)}) "
                                f"under any of: total, total+discount" + (", minus tax" if tax else ""),
                                ["items", "total_amount"]))

    # 3. subtotal - discount (+ tax) ~= total
    if subtotal is not None and total is not None:
        ran.append("subtotal_to_total")
        variants = {subtotal - disc, subtotal - disc + (tax or 0)}
        if not any(amounts_close(v, total, cfg) for v in variants):
            issues.append(Issue("subtotal_to_total", "error",
                                f"subtotal {_m(subtotal)} - discount {_m(disc)}" + (f" (+ tax {_m(tax)})" if tax else "")
                                + f" does not give total {_m(total)}", ["subtotal", "discount", "tax", "total_amount"]))

    # 4. sanity of single values
    if total is not None:
        ran.append("total_positive")
        if total <= 0:
            issues.append(Issue("total_not_positive", "error", f"total amount is {_m(total)}", ["total_amount"]))
    if discount is not None and subtotal is not None and discount > subtotal:
        issues.append(Issue("discount_exceeds_subtotal", "error", f"discount {_m(discount)} > subtotal {_m(subtotal)}",
                            ["discount", "subtotal"]))
    if total is not None and subtotal is not None and total > subtotal + (tax or 0) + cfg.abs_tolerance_vnd:
        issues.append(Issue("total_exceeds_subtotal", "warning", f"total {_m(total)} is larger than subtotal {_m(subtotal)}"
                            + (f" + tax {_m(tax)}" if tax else ""), ["total_amount", "subtotal"]))

    # 5. date / time plausibility
    d = data.get("receipt_date")
    if d is not None:
        ran.append("date_plausible")
        try:
            y, m, dd = (int(x) for x in str(d).split("-"))
            dt = date(y, m, dd)
            if dt.year < cfg.earliest_plausible_year:
                issues.append(Issue("date_too_old", "error", f"receipt date {d} is before {cfg.earliest_plausible_year}", ["receipt_date"]))
            elif dt > today + timedelta(days=1):
                issues.append(Issue("date_in_future", "error", f"receipt date {d} is in the future", ["receipt_date"]))
        except ValueError:
            issues.append(Issue("date_invalid", "error", f"receipt date '{d}' is not a valid ISO date", ["receipt_date"]))
    t = data.get("receipt_time")
    if t is not None and not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", str(t)):
        issues.append(Issue("time_invalid", "error", f"receipt time '{t}' is not HH:MM", ["receipt_time"]))

    # 6. negative / zero money in items
    for n, it in enumerate(items):
        for key in ("unit_price", "item_total"):
            v = it.get(key)
            if v is not None and v < 0:
                issues.append(Issue("negative_amount", "warning", f"item {n + 1} has negative {key} ({_m(v)})", [f"items[{n}]"]))

    return {"passed": not any(i.severity == "error" for i in issues),
            "issues": [i.to_dict() for i in issues],
            "checks_run": sorted(set(ran))}
