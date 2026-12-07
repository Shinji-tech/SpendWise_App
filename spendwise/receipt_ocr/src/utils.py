"""Shared helpers: text normalisation, Vietnamese number/date parsing, JSON/IO.

Design rule: *output* text is never accent-stripped.  ``fold()`` exists only for
keyword matching (OCR frequently drops diacritics, so "Tổng cộng" must also match
"Tong cong"); recognised text itself is always preserved as-is.
"""
from __future__ import annotations

import json
import logging
import re
import unicodedata
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any, Iterable, List, Optional, Sequence, Tuple, Union

import numpy as np

PathLike = Union[str, Path]

# --------------------------------------------------------------------------- #
# Text normalisation
# --------------------------------------------------------------------------- #
_WS_RE = re.compile(r"\s+")


def nfc(text: str) -> str:
    """Unicode NFC.  Vietnamese is often produced decomposed (NFD) by some tools;
    comparing NFC vs NFD would otherwise look like recognition errors."""
    return unicodedata.normalize("NFC", text or "")


def collapse_ws(text: str) -> str:
    return _WS_RE.sub(" ", text or "").strip()


def normalize_text(text: Optional[str], casefold: bool = False) -> str:
    """NFC + whitespace collapse (+ optional case folding).  Keeps diacritics."""
    out = collapse_ws(nfc(text or ""))
    return out.casefold() if casefold else out


def fold(text: Optional[str], collapse: bool = True) -> str:
    """Lower-case, accent-free form used ONLY for keyword matching.

    With ``collapse=False`` whitespace is kept, and for NFC input the result has
    the same length as the input, so match offsets can be mapped back onto the
    original string.
    """
    s = nfc(text or "")
    s = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = s.replace("đ", "d").replace("Đ", "D")
    return (collapse_ws(s) if collapse else s).lower()


# --------------------------------------------------------------------------- #
# Money
# --------------------------------------------------------------------------- #
_CUR_AFTER = r"(?:[đĐ₫]|vn[đĐdD]\b|\bd\b|\bđ\b)"
_AMOUNT_RE = re.compile(
    r"(?P<num>"
    r"\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?"  # 1.234.567 | 1,234,567.50
    r"|\d{1,3}(?:[  ]\d{3})+(?=\s*" + _CUR_AFTER + r")"  # 15 000đ (space grouping, only with currency)
    r"|\d+(?:[.,]\d{1,2})?"  # 15000 | 15,5
    r")"
    r"(?:\s*(?P<cur>" + _CUR_AFTER + r"))?",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class Amount:
    value: float
    raw: str
    start: int
    end: int
    has_currency: bool
    has_separator: bool
    negative: bool = False
    percent: bool = False


def parse_amount(token: str) -> Optional[Union[int, float]]:
    """Parse one numeric token written in Vietnamese or English style.

    Rules (VND has no minor unit, so '.' / ',' followed by exactly three digits
    is a thousands separator):
      * both '.' and ',' present -> the LAST one is the decimal mark iff it is
        followed by 1-2 digits; otherwise both are thousands marks.
      * one kind, several times  -> thousands separator.
      * one kind, once           -> thousands iff exactly 3 digits follow.
    Returns int when integral, float otherwise, None if unparsable.
    """
    if token is None:
        return None
    s = re.sub(r"[đĐ₫]|vn[đĐdD]|\bd\b", "", token, flags=re.IGNORECASE)
    s = s.replace(" ", " ").strip()
    s = re.sub(r"(?<=\d) (?=\d{3}\b)", "", s)  # '15 000' -> '15000'
    s = re.sub(r"[^\d.,]", "", s)
    if not s or not re.search(r"\d", s):
        return None
    has_dot, has_comma = "." in s, "," in s
    try:
        if has_dot and has_comma:
            last = max(s.rfind("."), s.rfind(","))
            frac = s[last + 1:]
            if 1 <= len(frac) <= 2:
                int_part = re.sub(r"[.,]", "", s[:last])
                num = float(f"{int_part}.{frac}")
            else:
                num = float(re.sub(r"[.,]", "", s))
        elif has_dot or has_comma:
            sep = "." if has_dot else ","
            parts = s.split(sep)
            if len(parts) > 2:
                num = float("".join(parts))
            elif len(parts[1]) == 3:
                num = float("".join(parts))
            else:
                num = float(f"{parts[0] or '0'}.{parts[1]}")
        else:
            num = float(s)
    except ValueError:
        return None
    return int(num) if float(num).is_integer() else num


def find_amounts(text: str) -> List[Amount]:
    """Find money-like numbers in ``text``, excluding dates, times, codes, phone
    numbers and percentages.  Conservative on purpose: a missed amount is flagged
    for review; a wrongly-accepted ID would silently corrupt the total."""
    out: List[Amount] = []
    for m in _AMOUNT_RE.finditer(text):
        num, cur = m.group("num"), m.group("cur")
        start, end = m.start("num"), m.end()
        prev = text[start - 1] if start > 0 else " "
        nxt = text[end] if end < len(text) else " "
        # part of a date / time / code / longer number
        if prev.isalnum() or prev in "/:.,+#_":
            continue
        if nxt.isalnum() or nxt in "/:_":
            continue
        digits = re.sub(r"\D", "", num)
        int_part = re.split(r"[.,]", num)[0]
        has_sep = bool(re.search(r"[.,\u00a0 ]\d{3}(?!\d)", num))  # thousands grouping only ("1,5" is a decimal)
        if len(digits) >= 8 and not has_sep:  # barcode / phone / long id
            continue
        if len(int_part.replace(" ", "")) > 1 and int_part.startswith("0"):  # 0901..., 007
            continue
        percent = nxt == "%" or text[end:end + 2].strip().startswith("%")
        value = parse_amount(num)
        if value is None:
            continue
        negative = False
        j = start - 1
        while j >= 0 and text[j] == " ":
            j -= 1
        if j >= 0 and text[j] in "-−–(" and (j == 0 or not text[j - 1].isalnum()):
            negative = True
        out.append(Amount(float(value), num, start, end, bool(cur), has_sep, negative, percent))
    return out


_QTY_RE = re.compile(r"(?<![\w.,/:])(\d{1,3}(?:[.,]\d{1,3})?)(?![\w.,/:%])")


def parse_quantity(token: str) -> Optional[Union[int, float]]:
    """Quantities may be fractional (weighed goods).  '.' and ',' are both
    treated as decimal marks here, because a quantity of 1,000+ is implausible."""
    m = re.fullmatch(r"\s*(\d{1,4})(?:[.,](\d{1,3}))?\s*", token or "")
    if not m:
        return None
    val = float(f"{m.group(1)}.{m.group(2)}") if m.group(2) else float(m.group(1))
    return int(val) if val.is_integer() else val


# --------------------------------------------------------------------------- #
# Dates and times  (Vietnamese convention: day first)
# --------------------------------------------------------------------------- #
_DATE_PATTERNS = [
    # 2026-11-20 / 2026/11/20
    (re.compile(r"(?<![\d])(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?![\d])"), "ymd"),
    # 20/11/2026, 20-11-2026, 20.11.2026, 20/11/26
    (re.compile(r"(?<![\d])(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?![\d])"), "dmy"),
    # Ngày 20 tháng 11 năm 2026
    (re.compile(r"ng[aàáảãạ]y\s*(\d{1,2})\s*th[aáàảãạ]ng\s*(\d{1,2})\s*n[aăâ]m\s*(\d{4})", re.I), "dmy"),
]
_TIME_RE = re.compile(r"(?<![\d.])([01]?\d|2[0-3])\s*[:h]\s*([0-5]\d)(?:\s*[:']\s*([0-5]\d))?(?![\d])", re.I)


@dataclass(frozen=True)
class DateMatch:
    iso: str
    raw: str
    start: int
    end: int


def _make_date(y: int, m: int, d: int, earliest_year: int = 2000, latest: Optional[date] = None) -> Optional[date]:
    if y < 100:
        y += 2000
    try:
        dt = date(y, m, d)
    except ValueError:
        return None
    if dt.year < earliest_year:
        return None
    if latest is not None and dt > latest:
        return None
    return dt


def find_dates(text: str, earliest_year: int = 2000, latest: Optional[date] = None) -> List[DateMatch]:
    out: List[DateMatch] = []
    for pat, order in _DATE_PATTERNS:
        for m in pat.finditer(text):
            a, b, c = (int(g) for g in m.groups())
            dt = _make_date(a, b, c, earliest_year, latest) if order == "ymd" else _make_date(c, b, a, earliest_year, latest)
            if dt is not None:
                out.append(DateMatch(dt.isoformat(), m.group(0), m.start(), m.end()))
    out.sort(key=lambda d: d.start)
    dedup: List[DateMatch] = []
    for d in out:  # drop overlaps (same span matched by two patterns)
        if not dedup or d.start >= dedup[-1].end:
            dedup.append(d)
    return dedup


def find_times(text: str) -> List[Tuple[str, int, int]]:
    """Return (HH:MM, start, end).  Seconds, if present, are dropped."""
    return [(f"{int(m.group(1)):02d}:{m.group(2)}", m.start(), m.end()) for m in _TIME_RE.finditer(text)]


def normalize_date(value: Any) -> Optional[str]:
    """Any supported date spelling -> ISO ``YYYY-MM-DD`` (None if unparsable)."""
    if value is None:
        return None
    hits = find_dates(str(value), earliest_year=1900)
    return hits[0].iso if hits else None


def normalize_amount(value: Any) -> Optional[float]:
    """Amount (number or '15.000đ' string) -> float; never rounds."""
    if value is None or value == "":
        return None
    if isinstance(value, (int, float, np.integer, np.floating)):
        return float(value)
    parsed = parse_amount(str(value))
    return None if parsed is None else float(parsed)


# --------------------------------------------------------------------------- #
# IO / misc
# --------------------------------------------------------------------------- #
def to_jsonable(obj: Any) -> Any:
    """Make numpy / Path / dataclass-ish values JSON serialisable."""
    if isinstance(obj, dict):
        return {str(k): to_jsonable(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple, set)):
        return [to_jsonable(v) for v in obj]
    if isinstance(obj, np.ndarray):
        return to_jsonable(obj.tolist())
    if isinstance(obj, np.integer):
        return int(obj)
    if isinstance(obj, np.floating):
        f = float(obj)
        return None if np.isnan(f) or np.isinf(f) else f
    if isinstance(obj, float):
        return None if (obj != obj or obj in (float("inf"), float("-inf"))) else obj
    if isinstance(obj, Path):
        return str(obj)
    return obj


def write_json(path: PathLike, data: Any) -> Path:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(to_jsonable(data), f, ensure_ascii=False, indent=2)  # keep Vietnamese readable
    return p


def read_json(path: PathLike) -> Any:
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def list_images(directory: PathLike, extensions: Iterable[str]) -> List[Path]:
    d = Path(directory)
    if not d.is_dir():
        return []
    exts = {e.lower() for e in extensions}
    return sorted(p for p in d.iterdir() if p.is_file() and p.suffix.lower() in exts)


def get_logger(name: str = "receipt_ocr", level: int = logging.INFO) -> logging.Logger:
    logger = logging.getLogger(name)
    if not logger.handlers:
        h = logging.StreamHandler()
        h.setFormatter(logging.Formatter("%(levelname)s %(name)s: %(message)s"))
        logger.addHandler(h)
        logger.setLevel(level)
    return logger


def safe_mean(values: Sequence[Optional[float]]) -> Optional[float]:
    vals = [float(v) for v in values if v is not None]
    return float(np.mean(vals)) if vals else None
