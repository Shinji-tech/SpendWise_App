"""Rule-based extraction of structured fields from OCR lines (Vietnamese receipts).

Pipeline: OCR lines -> reading-order rows -> row tags (keywords) -> field finders.

Principles
----------
* Output text keeps its diacritics.  Keyword matching is done on an accent-free
  *folded* copy, because OCR often drops diacritics ("Tong cong" == "Tổng cộng").
* Never invent: a field that cannot be identified is ``None``.  Quantity is not
  assumed to be 1 unless ``ExtractionConfig.assume_quantity_one_when_missing``.
* Product codes, phone numbers, barcodes, dates and receipt IDs are filtered out
  of amount candidates (see ``utils.find_amounts``).
* Every extracted field carries the OCR confidence of the row it came from.
* Modular: each field has its own ``_find_*`` function so they can be improved
  or replaced independently.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from config.settings import ExtractionConfig
from src.ocr_engine import OCRLine
from src.utils import (Amount, collapse_ws, find_amounts, find_dates, find_times, fold, nfc,
                       parse_amount, parse_quantity)

# --------------------------------------------------------------------------- #
# Keyword patterns -- all matched against FOLDED (lower-case, accent-free) text
# --------------------------------------------------------------------------- #
def _w(*alts: str) -> re.Pattern:
    return re.compile(r"(?<![a-z0-9])(?:" + "|".join(alts) + r")(?![a-z0-9])")


RE_TENDER = _w(r"tien khach (?:dua|tra)", r"khach dua", r"tien thua", r"tra lai", r"tien thoi",
               r"change", r"cash given", r"tendered", r"tien nhan")
RE_TOTAL_STRONG = _w(r"tong (?:tien )?thanh toan", r"tong cong thanh toan", r"khach (?:phai )?(?:tra|thanh toan)",
                     r"phai (?:thanh toan|thu|tra)", r"so tien (?:phai )?(?:thanh toan|tra)", r"amount due",
                     r"total (?:payment|due|amount)", r"grand total", r"tong (?:tien |cong )?sau (?:khi )?"
                     r"(?:giam|chiet khau|ck|khuyen mai|thue|vat)", r"thanh toan")
RE_TOTAL_WEAK = _w(r"tong cong", r"tong so tien", r"tong tien", r"total", r"tong")
RE_SUBTOTAL = _w(r"tam tinh", r"cong tien hang", r"tong tien hang", r"tong gia tri (?:hang|truoc)", r"tien hang",
                 r"sub ?total", r"thanh tien (?:truoc|chua) thue", r"tong chua thue", r"cong thanh tien")
RE_TAX = _w(r"vat", r"tax", r"thue(?: gtgt| vat| suat)?", r"tien thue", r"tong thue")
RE_TAX_NOTE = _w(r"da (?:bao )?gom", r"bao gom", r"included", r"incl", r"da co")
RE_DISCOUNT = _w(r"giam gia", r"chiet khau", r"khuyen mai", r"giam", r"voucher", r"discount", r"ck", r"km",
                 r"uu dai", r"coupon", r"promotion", r"tiet kiem")
RE_DISCOUNT_TOTAL = _w(r"tong (?:cong )?(?:giam(?: gia)?|chiet khau|khuyen mai|uu dai|ck|tiet kiem)",
                       r"total discount")
RE_PAYMENT_WORD = _w(r"thanh toan", r"hinh thuc", r"phuong thuc", r"pttt", r"payment", r"tra bang", r"thu bang",
                     r"khach tra", r"tien khach")
RE_META = _w(r"dia chi", r"d/c", r"dc", r"dt", r"sdt", r"tel", r"hotline", r"phone", r"fax", r"email", r"website",
             r"web", r"mst", r"ma so thue", r"tax code", r"zalo", r"facebook", r"thu ngan", r"nhan vien", r"nv",
             r"cashier", r"quay \d*", r"ban (?:so )?\d+", r"khach hang", r"ma kh", r"the thanh vien", r"diem tich luy",
             r"wifi", r"password", r"pass", r"www\.\S+", r"https?\S*", r"ma so doanh nghiep", r"ma vach",
             r"barcode", r"ky hieu", r"mau so", r"lien \d")
RE_ADDRESS = _w(r"\d+[a-z]?(?:/\d+)*\s+duong", r"phuong", r"huyen", r"thanh pho", r"tp\.?\s*[a-z]+", r"q\.?\s*\d{1,2}", r"quan\s+\d{1,2}",
                r"p\.?\s*\d{1,2}", r"kdc", r"kcn", r"toa nha", r"tang \d+", r"so \d+[a-z]?\s*,", r"\d+[a-z]?/\d+")
RE_TITLE = _w(r"hoa don", r"phieu (?:tam tinh|tinh tien|thanh toan|in tam|ban hang|thu|chi)", r"bill", r"receipt", r"invoice",
              r"gtgt", r"ban le", r"chao mung", r"welcome", r"cam on", r"hen gap lai", r"thank", r"quy khach",
              r"hang da mua", r"duoc doi tra", r"giu lai hoa don")
RE_RECEIPT_NO_LABEL = re.compile(
    r"(?<![a-z0-9])(?:so\s*(?:hd|hoa\s*don|phieu|bill|ct|gd|giao\s*dich)|hoa\s*don\s*so|ma\s*(?:hd|hoa\s*don|don|phieu|gd|giao\s*dich|tra\s*cuu)|"
    r"(?:receipt|bill|invoice|order|trans(?:action)?)\s*(?:no|number|num|#|id)|so(?=\s*[:.#\-]|\s*\d))\s*[:.#\-]*\s*"
    r"(?:\(no\.?\)\s*)?[:.#\-]*\s*"
)
RE_EXPIRY = _w(r"hsd", r"han su dung", r"han dung", r"exp", r"expiry", r"nsx", r"ngay sx", r"san xuat")
RE_DATE_LABEL = _w(r"ngay", r"date", r"thoi gian", r"ngay in", r"time")
RE_VENUE = _w(r"sieu thi", r"cua hang", r"nha hang", r"quan", r"cafe", r"coffee", r"ca phe", r"nha thuoc",
              r"hieu thuoc", r"pharmacy", r"store", r"mart", r"market", r"shop", r"bakery", r"tiem", r"bep",
              r"tra sua", r"lau", r"quan an", r"pharmacity", r"circle k", r"familymart", r"bach hoa")
_HEADER_GROUPS = [
    _w(r"ten hang", r"mat hang", r"san pham", r"ten mon", r"ten sp", r"noi dung", r"dien giai", r"description", r"item",
       r"mon an", r"hang hoa"),
    _w(r"sl", r"so luong", r"qty", r"quantity"),
    _w(r"dvt", r"don vi", r"unit"),
    _w(r"don gia", r"dg", r"d\.gia", r"gia", r"price"),
    _w(r"thanh tien", r"tt", r"t\.tien", r"amount"),
]
_CONNECTORS = {"x", "×", "*", "=", "@"}
_CUR_TOKENS = {"d", "đ", "₫", "vnd", "vnđ", "vnd.", "dong", "đồng"}

# Payment-method detection (folded text) -> canonical label.
# "strong" words are unambiguous anywhere; "weak" words (QR, POS, card...) only count on
# a row that also contains a payment word (e.g. QR codes are also used for e-invoice lookup).
PAYMENT_RULES: List[Tuple[str, re.Pattern, re.Pattern]] = [
    ("Cash", _w(r"tien mat", r"cash"), _w(r"tm")),
    ("E-wallet", _w(r"momo", r"zalo ?pay", r"shopee ?pay", r"viettel ?money", r"vi dien tu", r"e-?wallet", r"vnpay"),
     _w(r"vi")),
    ("Bank transfer", _w(r"chuyen khoan", r"bank transfer", r"vietqr", r"ck ngan hang", r"internet banking"),
     _w(r"qr(?: code| pay)?", r"ck")),
    ("Card", _w(r"visa", r"master ?card", r"jcb", r"napas", r"the (?:tin dung|ghi no|ngan hang|atm|noi dia)",
                r"credit card", r"debit card", r"quet the"), _w(r"card", r"the", r"pos", r"atm")),
]
_RE_METHOD_ROW = _w(r"hinh thuc", r"phuong thuc", r"pttt", r"payment method", r"tra bang", r"thu bang", r"thanh toan bang")


def _is_payment_line(folded: str) -> bool:
    if _RE_METHOD_ROW.search(folded):
        return True
    return any(strong.search(folded) for _, strong, _w2 in PAYMENT_RULES)


# --------------------------------------------------------------------------- #
# Rows
# --------------------------------------------------------------------------- #
@dataclass
class Row:
    index: int
    cells: List[OCRLine]
    text: str
    folded: str
    score: float  # min cell score: conservative
    y: float
    height: float
    tags: set = field(default_factory=set)
    amounts: List[Amount] = field(default_factory=list)

    def has(self, pat: re.Pattern) -> bool:
        return bool(pat.search(self.folded))


def group_rows(lines: Sequence[OCRLine], tolerance: float = 0.6) -> List[Row]:
    """Group OCR boxes into visual rows (top->bottom), cells left->right.

    Boxes whose vertical centres differ by <= tolerance * median box height share
    a row.  Works for upright / lightly-skewed receipts (deskew happens earlier).
    """
    valid = [l for l in lines if l.text and l.text.strip() and len(l.box) >= 4]
    if not valid:
        return []
    med_h = float(np.median([max(l.height, 1.0) for l in valid]))
    ordered = sorted(valid, key=lambda l: l.y_center)
    groups: List[List[OCRLine]] = []
    cur: List[OCRLine] = []
    cur_y = 0.0
    for l in ordered:
        if cur and abs(l.y_center - cur_y) <= tolerance * med_h:
            cur.append(l)
            cur_y = float(np.mean([c.y_center for c in cur]))
        else:
            if cur:
                groups.append(cur)
            cur, cur_y = [l], l.y_center
    if cur:
        groups.append(cur)
    rows: List[Row] = []
    for i, g in enumerate(groups):
        g = sorted(g, key=lambda l: l.x_left)
        parts: List[str] = []
        for k, c in enumerate(g):
            t = nfc(c.text).strip()
            if k > 0:
                gap = c.x_left - g[k - 1].x_right
                parts.append("  " if gap > max(g[k - 1].height, c.height) else " ")
            parts.append(t)
        text = "".join(parts)
        rows.append(Row(index=i, cells=g, text=text, folded=fold(text), score=float(min(c.score for c in g)),
                        y=float(np.mean([c.y_center for c in g])), height=float(np.median([c.height for c in g]))))
    return rows


def rows_to_text(rows: Sequence[Row]) -> str:
    """Reading-order text of the whole receipt (one row per line)."""
    return "\n".join(collapse_ws(r.text) for r in rows)


# --------------------------------------------------------------------------- #
# Token helpers for item rows
# --------------------------------------------------------------------------- #
@dataclass
class Tok:
    raw: str
    kind: str  # "money" | "small" | "connector" | "percent" | "other"
    value: Optional[float] = None


def _classify_token(tok: str) -> Tok:
    t = tok.strip()
    low = t.lower()
    if low in _CONNECTORS:
        return Tok(tok, "connector")
    if low in _CUR_TOKENS:
        return Tok(tok, "connector")
    core = re.sub(r"(?:[đĐ₫]|vn[đĐdD])$", "", t, flags=re.IGNORECASE)
    has_cur = core != t or (len(t) > 1 and t[-1] in "dD" and re.fullmatch(r"[\d.,]+[dD]", t) is not None)
    if has_cur and core == t:
        core = t[:-1]
    core = core.strip("()").lstrip("-−–")
    if re.fullmatch(r"\d[\d.,]*%", core) or core.endswith("%"):
        return Tok(tok, "percent")
    if not re.fullmatch(r"\d[\d.,]*", core):
        return Tok(tok, "other")
    digits = re.sub(r"\D", "", core)
    int_part = re.split(r"[.,]", core)[0]
    if len(digits) >= 8 and not re.search(r"[.,]\d{3}", core):
        return Tok(tok, "other")  # barcode / id
    if len(int_part) > 1 and int_part.startswith("0"):
        return Tok(tok, "other")  # 0901..., 007
    has_group = re.search(r"[.,]\d{3}(?!\d)", core) is not None and int_part != "0"
    if has_cur or has_group or (len(digits) >= 4 and not re.search(r"[.,]\d{1,2}$", core)):
        v = parse_amount(core)
        return Tok(tok, "money", float(v)) if v is not None else Tok(tok, "other")
    q = parse_quantity(core)
    if q is not None:
        return Tok(tok, "small", float(q))
    return Tok(tok, "other")


def _split_row_tokens(text: str) -> List[str]:
    t = re.sub(r"(?<=\d)\s*[xX×*]\s*(?=\d)", " x ", text)  # 2x15.000 -> 2 x 15.000
    t = re.sub(r"(?<=\d)(?=[đĐ₫])", " ", t)
    return t.split()


_CODE_RE = re.compile(r"^(?:[A-Za-z]{0,4}\d{4,}[A-Za-z0-9\-]*|\d{5,}|[A-Za-z]{1,4}-\d{2,})$")
_STT_RE = re.compile(r"^#?\d{1,3}[.):\-]$")


def _clean_name(parts: List[str]) -> Tuple[str, Optional[float]]:
    """Strip numbering / product codes from the left.  Returns (name, ambiguous leading integer)."""
    parts = list(parts)
    lead_int: Optional[float] = None
    while parts:
        p = parts[0]
        if _STT_RE.match(p) or (_CODE_RE.match(p) and any(ch.isdigit() for ch in p)):
            parts.pop(0)
            continue
        break
    if parts and re.fullmatch(r"\d{1,2}", parts[0]) and len(parts) > 1:
        lead_int = float(parts[0])
        parts.pop(0)
    # trailing connector residue
    while parts and parts[-1].lower() in _CONNECTORS | {"-", ":"}:
        parts.pop()
    name = collapse_ws(" ".join(parts))
    return name, lead_int


@dataclass
class ParsedTail:
    name: str
    lead_int: Optional[float]
    quantity: Optional[float]
    unit_price: Optional[float]
    item_total: Optional[float]
    note: str = ""


def parse_item_row(text: str) -> Optional[ParsedTail]:
    """Split an item row into name + numeric tail and assign qty/unit/total.

    Returns None if the row has no money-like number at its tail."""
    toks = _split_row_tokens(re.sub(r"[|¦│\[\]]", " ", text))
    classified = [_classify_token(t) for t in toks]
    # walk back over the numeric tail
    j = len(toks)
    while j > 0 and classified[j - 1].kind in ("money", "small", "connector", "percent"):
        j -= 1
    tail = [c for c in classified[j:] if c.kind in ("money", "small")]
    head = toks[:j]
    # a connector at the very start of the tail belongs to nothing -> ignore
    if not tail or tail[-1].kind != "money":
        return None
    total_tok = tail[-1]
    pre = tail[:-1]
    note = ""
    qty = unit = None
    if len(pre) == 1:
        if pre[0].kind == "small":
            qty = pre[0].value
        else:
            unit = pre[0].value
    elif len(pre) == 2:
        a, b = pre
        if a.kind == "small" and b.kind == "money":
            qty, unit = a.value, b.value
        elif a.kind == "money" and b.kind == "small":
            unit, qty = a.value, b.value
        else:
            note = "ambiguous numeric columns"
    elif len(pre) >= 3:
        a, b = pre[0], pre[1]
        if a.kind == "small" and b.kind == "money":
            qty, unit = a.value, b.value
        note = "extra numeric columns ignored"
    name, lead_int = _clean_name(head)
    return ParsedTail(name, lead_int, qty, unit, total_tok.value, note)


# --------------------------------------------------------------------------- #
# Row tagging
# --------------------------------------------------------------------------- #
def tag_rows(rows: List[Row], cfg: ExtractionConfig) -> None:
    for r in rows:
        f = r.folded
        r.amounts = [a for a in find_amounts(r.text) if not a.percent]
        if find_dates(r.text) or find_times(r.text):
            r.tags.add("datetime")
        if RE_META.search(f) or RE_ADDRESS.search(f):
            r.tags.add("meta")
        if RE_TITLE.search(f):
            r.tags.add("title")
        if RE_RECEIPT_NO_LABEL.search(f):
            r.tags.add("receipt_no")
        if r.has(RE_TENDER):
            r.tags.add("tender")
        elif _is_payment_line(f):
            r.tags.add("payment")  # "Thanh toán tiền mặt ...", "Hình thức thanh toán: ..."
        elif r.has(RE_TOTAL_STRONG):
            r.tags.add("total_strong")
        elif r.has(RE_SUBTOTAL):
            r.tags.add("subtotal")
        elif r.has(RE_TAX) and not r.has(RE_TAX_NOTE) and "meta" not in r.tags:
            r.tags.add("tax")
        elif r.has(RE_DISCOUNT):
            r.tags.add("discount")
        elif r.has(RE_TOTAL_WEAK):
            r.tags.add("total_weak")
        if r.has(RE_DISCOUNT_TOTAL):
            r.tags.add("discount_total")
            r.tags.discard("total_weak")
            r.tags.add("discount")
        if "title" in r.tags and not r.amounts:
            r.tags -= {"subtotal", "total_strong", "total_weak", "tax"}
        # table header: >= 2 column-name groups and no amounts
        hits = sum(1 for g in _HEADER_GROUPS if g.search(f))
        if hits >= 2 and not r.amounts:
            r.tags.add("header")


def _row_money(r: Row) -> List[Amount]:
    return [a for a in r.amounts if a.has_currency or a.has_separator or len(re.sub(r"\D", "", a.raw)) >= 4]


def _amount_for(rows: List[Row], r: Row) -> Optional[Tuple[Amount, Row]]:
    """Rightmost money amount on the row, else on the next amount-only row."""
    m = _row_money(r)
    if m:
        return m[-1], r
    nxt = rows[r.index + 1] if r.index + 1 < len(rows) else None
    if nxt is not None and not re.search(r"[a-zA-ZÀ-ỹ]{3,}", re.sub(r"(?i)vn[đd]|đồng", "", nxt.text)):
        nm = _row_money(nxt)
        if nm:
            return nm[-1], nxt
    return None


# --------------------------------------------------------------------------- #
# Field finders
# --------------------------------------------------------------------------- #
def _find_date(rows: List[Row], cfg: ExtractionConfig, today: Optional[date]):
    cands = []
    for r in rows:
        if r.has(RE_EXPIRY):
            continue
        for d in find_dates(r.text):
            labelled = r.has(RE_DATE_LABEL)
            cands.append((0 if labelled else 1, r.index, d, r))
    if not cands:
        return None, None, None
    cands.sort(key=lambda c: (c[0], c[1]))
    _, _, d, r = cands[0]
    return d.iso, r.score, r


def _find_time(rows: List[Row], date_row: Optional[Row]):
    if date_row is not None:
        t = find_times(date_row.text)
        if t:
            return t[0][0], date_row.score
    for r in rows:
        if r.has(RE_EXPIRY):
            continue
        t = find_times(r.text)
        if t:
            return t[0][0], r.score
    return None, None


def _find_receipt_number(rows: List[Row]):
    for r in rows:
        m = RE_RECEIPT_NO_LABEL.search(r.folded)
        if not m:
            continue
        # fold(collapse=False) keeps offsets aligned with the original text
        orig = nfc(r.text)
        rest = orig[m.end():]
        tm = re.match(r"([A-Za-z0-9][A-Za-z0-9\-/_.]{2,})", rest)
        if not tm:
            continue
        token = tm.group(1).rstrip(".-/_")
        if sum(ch.isdigit() for ch in token) < 3:
            continue
        if find_dates(token):
            continue
        return token, r.score
    return None, None


def _find_merchant(rows: List[Row], cfg: ExtractionConfig):
    heights = [r.height for r in rows if r.height > 0]
    med_h = float(np.median(heights)) if heights else 1.0
    best = None
    for r in rows[: cfg.merchant_search_rows]:
        if r.tags & {"datetime", "meta", "title", "receipt_no", "header", "tender", "total_strong", "total_weak",
                     "subtotal", "tax", "discount", "payment"}:
            continue
        txt = collapse_ws(r.text)
        letters = sum(ch.isalpha() for ch in txt)
        if letters < 2 or letters < 0.5 * len(txt.replace(" ", "")):
            continue
        if _row_money(r) and not r.has(RE_VENUE):
            continue
        score = -0.4 * r.index
        if r.height >= 1.25 * med_h:
            score += 2.0
        if r.has(RE_VENUE):
            score += 1.0
        alpha = [ch for ch in txt if ch.isalpha()]
        if alpha and all(ch.isupper() for ch in alpha):
            score += 0.5
        if best is None or score > best[0]:
            best = (score, txt, r.score)
    return (best[1], best[2]) if best else (None, None)


def _item_section_start(rows: List[Row]) -> int:
    """Index of the first row after the table header ("Ten hang | SL | Don gia | TT"), else 0."""
    for r in rows:
        if "header" in r.tags:
            return r.index + 1
    return 0


def _item_section_end(rows: List[Row], start: int = 0) -> int:
    for r in rows[start:]:
        if r.tags & {"total_strong", "total_weak", "subtotal", "tax", "tender", "payment"} and "header" not in r.tags:
            return r.index
    return len(rows)


def _find_items(rows: List[Row], cfg: ExtractionConfig, start: int, end: int, notes: List[str]) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    lead_ints: List[Optional[float]] = []
    pending: Optional[Row] = None
    skip_tags = {"datetime", "meta", "title", "receipt_no", "header", "discount", "payment"}
    last_item_row = -1
    for r in rows[start:end]:
        if r.tags & skip_tags:
            pending = None
            continue
        parsed = parse_item_row(r.text)
        letters = sum(ch.isalpha() for ch in (parsed.name if parsed else r.text))
        if parsed is None:
            has_letters = sum(ch.isalpha() for ch in r.text) >= 3
            pending = r if has_letters and len(r.text) <= 80 else None
            continue
        name = parsed.name
        conf = r.score
        if letters >= 2 and pending is not None and items and pending.index == last_item_row + 1:
            # "Com bo sot" / "tieu": the name wrapped onto a second line under the previous item
            items[-1]["item_name"] = collapse_ws(f"{items[-1]['item_name']} {pending.text}")[:100]
            items[-1]["confidence"] = round(min(items[-1]["confidence"], pending.score), 4)
            pending = None
        if letters < 2 and pending is not None:  # two-line item: name above, numbers below
            name = collapse_ws(pending.text)
            name, _ = _clean_name(name.split())
            conf = min(conf, pending.score)
        elif letters < 2:
            pending = None
            continue
        pending = None
        qty = parsed.quantity
        lead = parsed.lead_int
        if qty is not None:
            lead = None  # leading integer is a line number
        item = {"item_name": name, "quantity": _num(qty), "unit_price": _num(parsed.unit_price),
                "item_total": _num(parsed.item_total), "confidence": round(conf, 4)}
        if parsed.note:
            notes.append(f"item '{name}': {parsed.note}")
        items.append(item)
        last_item_row = r.index
        lead_ints.append(lead)
    # leading integers: 1,2,3.. in order -> line numbers (dropped); otherwise quantities
    if items and any(l is not None for l in lead_ints):
        seq = [l for l in lead_ints]
        is_stt = len(items) >= 2 and all(l == i + 1 for i, l in enumerate(seq) if l is not None) and \
            sum(l is not None for l in seq) >= 2
        if not is_stt:
            for it, l in zip(items, lead_ints):
                if l is not None and it["quantity"] is None:
                    it["quantity"] = _num(l)
                    notes.append(f"item '{it['item_name']}': quantity taken from leading number (could be a line number)")
    if cfg.assume_quantity_one_when_missing:
        for it in items:
            if it["quantity"] is None and it["unit_price"] is None:
                it["quantity"] = 1
    return items


def _num(v: Optional[float]):
    if v is None:
        return None
    return int(v) if float(v).is_integer() else round(float(v), 3)


def _find_totals(rows: List[Row], notes: List[str]) -> Dict[str, Any]:
    out: Dict[str, Any] = {"subtotal": (None, None), "tax": (None, None), "discount": (None, None),
                           "total_amount": (None, None)}
    # total: strongest label wins; among equals the LAST occurrence (the final figure on the receipt).
    # Payment/tender rows are never used as a fallback: that would pick the cash handed over, not the bill.
    cands = []
    for prio, tag in ((1, "total_strong"), (2, "total_weak")):
        for r in rows:
            if tag in r.tags and "header" not in r.tags:
                got = _amount_for(rows, r)
                if got:
                    cands.append((prio, r.index, got[0], min(r.score, got[1].score)))
    if cands:
        best_prio = min(c[0] for c in cands)
        _, _, amt, sc = [c for c in cands if c[0] == best_prio][-1]
        out["total_amount"] = (_num(amt.value), sc)
    # subtotal: last labelled subtotal
    for r in rows:
        if "subtotal" in r.tags:
            got = _amount_for(rows, r)
            if got:
                out["subtotal"] = (_num(got[0].value), r.score)
    # tax: last tax row with an amount (rate-only rows like "VAT 8%" have no amount)
    for r in rows:
        if "tax" in r.tags:
            got = _amount_for(rows, r)
            if got:
                out["tax"] = (_num(got[0].value), r.score)
    # discount: explicit "total discount" row wins; else sum of discount rows (flagged)
    d_total = [r for r in rows if "discount_total" in r.tags and _amount_for(rows, r)]
    if d_total:
        r = d_total[-1]
        out["discount"] = (_num(_amount_for(rows, r)[0].value), r.score)
    else:
        found = [(r, _amount_for(rows, r)) for r in rows if "discount" in r.tags]
        found = [(r, g) for r, g in found if g]
        if found:
            total = sum(abs(g[0].value) for _, g in found)
            out["discount"] = (_num(total), min(r.score for r, _ in found))
            if len(found) > 1:
                notes.append(f"discount is the sum of {len(found)} discount rows")
    return out


def _find_payment_method(rows: List[Row], notes: List[str]):
    hits: List[Tuple[str, Row, bool]] = []
    for r in rows:
        if r.tags & {"title", "header"}:
            continue
        has_pay_word = r.has(RE_PAYMENT_WORD) or r.has(_RE_METHOD_ROW)
        for label, strong, weak in PAYMENT_RULES:
            if r.has(strong) or (has_pay_word and r.has(weak)):
                if label == "Card" and re.search(r"thanh vien|tich diem|member|loyalty|qua tang|gift", r.folded):
                    continue  # membership / gift cards are not card payments
                hits.append((label, r, has_pay_word))
    if not hits:
        return None, None
    pool = [h for h in hits if h[2]] or hits
    labels: List[str] = []
    for h in pool:
        if h[0] not in labels:
            labels.append(h[0])
    if len(labels) > 1:
        notes.append(f"multiple payment methods detected: {labels}; first one kept")
    first = next(h for h in pool if h[0] == labels[0])
    return labels[0], first[1].score


# --------------------------------------------------------------------------- #
# Orchestration
# --------------------------------------------------------------------------- #
@dataclass
class ExtractionResult:
    fields: Dict[str, Any]
    confidence: Dict[str, Optional[float]]
    notes: List[str]
    rows: List[Row]


def extract_receipt(lines: Sequence[OCRLine], cfg: Optional[ExtractionConfig] = None,
                    today: Optional[date] = None) -> ExtractionResult:
    """OCR lines -> structured receipt fields (+ per-field confidence and notes)."""
    cfg = cfg or ExtractionConfig()
    notes: List[str] = []
    rows = group_rows(lines, cfg.row_merge_tolerance)
    if not rows:
        empty = {k: None for k in ("merchant_name", "receipt_date", "receipt_time", "receipt_number", "subtotal",
                                   "discount", "tax", "total_amount", "payment_method")}
        return ExtractionResult({**empty, "items": [], "currency": cfg.currency},
                                {k: None for k in empty} | {"items": None}, ["no text recognised"], rows)
    tag_rows(rows, cfg)

    date_iso, date_conf, date_row = _find_date(rows, cfg, today)
    time_val, time_conf = _find_time(rows, date_row)
    rno, rno_conf = _find_receipt_number(rows)
    merchant, m_conf = _find_merchant(rows, cfg)
    start = _item_section_start(rows)
    end = _item_section_end(rows, start)
    items = _find_items(rows, cfg, start, end, notes)
    totals = _find_totals(rows, notes)
    pay, pay_conf = _find_payment_method(rows, notes)

    fields: Dict[str, Any] = {
        "merchant_name": merchant, "receipt_date": date_iso, "receipt_time": time_val, "receipt_number": rno,
        "items": items, "subtotal": totals["subtotal"][0], "discount": totals["discount"][0],
        "tax": totals["tax"][0], "total_amount": totals["total_amount"][0], "payment_method": pay,
        "currency": cfg.currency,
    }
    conf: Dict[str, Optional[float]] = {
        "merchant_name": m_conf, "receipt_date": date_conf, "receipt_time": time_conf, "receipt_number": rno_conf,
        "items": float(np.mean([i["confidence"] for i in items])) if items else None,
        "subtotal": totals["subtotal"][1], "discount": totals["discount"][1], "tax": totals["tax"][1],
        "total_amount": totals["total_amount"][1], "payment_method": pay_conf,
    }
    conf = {k: (None if v is None else round(float(v), 4)) for k, v in conf.items()}
    return ExtractionResult(fields, conf, notes, rows)


# Fields that, if missing, make a receipt unusable without human review.
REQUIRED_FIELDS = ("merchant_name", "receipt_date", "total_amount")


def build_review_flags(fields: Dict[str, Any], confidence: Dict[str, Optional[float]],
                       cfg: ExtractionConfig, quality_flags: Sequence[str] = ()) -> List[Dict[str, Any]]:
    """Flags for the (future) human review screen: missing / low-confidence fields."""
    flags: List[Dict[str, Any]] = []
    for f in REQUIRED_FIELDS:
        if fields.get(f) is None:
            flags.append({"field": f, "reason": "missing", "detail": "could not be identified"})
    if not fields.get("items"):
        flags.append({"field": "items", "reason": "missing", "detail": "no item lines identified"})
    for f, c in confidence.items():
        if c is not None and fields.get(f) is not None and c < cfg.low_confidence_threshold:
            flags.append({"field": f, "reason": "low_confidence", "detail": f"OCR confidence {c:.2f} < {cfg.low_confidence_threshold}"})
    for i, it in enumerate(fields.get("items") or []):
        if it.get("confidence") is not None and it["confidence"] < cfg.low_confidence_threshold:
            flags.append({"field": f"items[{i}]", "reason": "low_confidence",
                          "detail": f"OCR confidence {it['confidence']:.2f} < {cfg.low_confidence_threshold}"})
    for q in quality_flags:
        if q in ("blurry", "low_resolution", "low_contrast"):
            flags.append({"field": "image", "reason": q, "detail": "image quality may reduce OCR accuracy"})
    return flags
