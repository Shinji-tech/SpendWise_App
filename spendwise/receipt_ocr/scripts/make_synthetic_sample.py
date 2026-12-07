"""Generate a SYNTHETIC Vietnamese receipt sample for testing code paths only.

!!  Everything produced here is fake  !!
  * Merchants are fictional.  Images are rendered with PIL, not photographed.
  * ``ocr_fixtures/*.json`` are SIMULATED OCR outputs (exact text positions from the
    renderer + random, seeded OCR-like errors).  They are NOT produced by PaddleOCR.
  * Any metric computed from these files tests the extraction / evaluation CODE.  It is
    NOT evidence of real-world Vietnamese OCR accuracy.

Usage:  python scripts/make_synthetic_sample.py
"""
from __future__ import annotations

import json
import random
import sys
import unicodedata
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Dict, List, Tuple

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

OUT = ROOT / "data" / "sample"
FONT_PATH = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
W, M, LINE_H = 576, 24, 30
SEED = 20261121
SYNTH_NOTE = "(Mẫu tổng hợp - không phải hóa đơn thật)"


def fmt(n: int) -> str:
    return f"{n:,}".replace(",", ".")


# A cell: (text, align, x, size)  align: l (x = left) | r (x = right edge) | c (centred)
Cell = Tuple[str, str, float, int]


def L(t, x=M, s=19) -> Cell: return (t, "l", x, s)
def R(t, x=W - M, s=19) -> Cell: return (t, "r", x, s)
def C(t, s=19) -> Cell: return (t, "c", W / 2, s)


# --------------------------------------------------------------------------- #
# Product catalogue (fictional shops, real-looking Vietnamese goods)
# --------------------------------------------------------------------------- #
GROCERY = [("Sữa tươi không đường", 15000), ("Bánh mì sandwich", 22500), ("Nước suối 500ml", 5000),
           ("Mì gói hảo hảo", 4500), ("Trứng gà (vỉ 10)", 32000), ("Dầu ăn Tường An 1L", 54000),
           ("Gạo thơm ST25 5kg", 125000), ("Nước mắm Nam Ngư", 38000), ("Rau muống bó", 8000)]
DRINKS = [("Cà phê sữa đá", 29000), ("Bạc xỉu", 32000), ("Trà đào cam sả", 45000), ("Cà phê đen", 25000),
          ("Bánh croissant", 35000), ("Trà sữa trân châu", 42000)]
PHARMACY = [("Paracetamol 500mg", 12000), ("Vitamin C 1000mg", 85000), ("Khẩu trang y tế (hộp)", 40000),
            ("Nước muối sinh lý", 9000), ("Siro ho thảo dược", 65000), ("Băng cá nhân", 15000)]
DISHES = [("Cua rang me", 285000), ("Tôm nướng muối ớt", 220000), ("Canh chua cá lóc", 120000),
          ("Rau muống xào tỏi", 60000), ("Cơm chiên hải sản", 95000), ("Nước ngọt lon", 20000)]
SNACKS = [("Snack khoai tây", 12000), ("Sữa chua uống", 8000), ("Bánh gạo One One", 15000),
          ("Nước tăng lực", 12000), ("Kẹo bạc hà", 5000), ("Sandwich trứng", 24000)]


def pick(rng: random.Random, catalogue, n: int, max_qty=3):
    items = rng.sample(catalogue, n)
    return [(name, price, rng.randint(1, max_qty)) for name, price in items]


# --------------------------------------------------------------------------- #
# Templates:  each returns (rows, labels, gt_row_texts follow from rows)
# --------------------------------------------------------------------------- #
def base_labels(**kw) -> Dict[str, Any]:
    lab = {"merchant_name": None, "receipt_date": None, "receipt_time": None, "receipt_number": None, "items": [],
           "subtotal": None, "discount": None, "tax": None, "total_amount": None, "payment_method": None}
    lab.update(kw)
    return lab


def tpl_supermarket(rng, d: date, hhmm: str, no: int):
    name = "SIÊU THỊ MINH AN"
    items = pick(rng, GROCERY, rng.randint(3, 5))
    sub = sum(p * q for _, p, q in items)
    disc = rng.choice([0, 5000, 10000])
    tax = round((sub - disc) * 0.08)
    total = sub - disc + tax
    cash = (total // 10000 + 1) * 10000
    rows: List[List[Cell]] = [
        [C(name, 26)], [L("Địa chỉ: 25 Lê Lợi, Q.1, TP.HCM")], [L("ĐT: 0283.822.1234")], [C("HÓA ĐƠN BÁN LẺ")],
        [L(f"Số HĐ: {no:08d}")], [L(f"Ngày: {d:%d/%m/%Y} {hhmm}")],
        [L("STT Tên hàng"), R("SL", 330), R("Đơn giá", 440), R("T.Tiền")]]
    for i, (n, p, q) in enumerate(items, 1):
        rows.append([L(f"{i}. {n[:22]}"), R(str(q), 330), R(fmt(p), 440), R(fmt(p * q))])
    rows += [[L("Cộng tiền hàng"), R(fmt(sub))]]
    if disc:
        rows.append([L("Giảm giá"), R("-" + fmt(disc))])
    rows += [[L("VAT 8%"), R(fmt(tax))], [L("TỔNG THANH TOÁN", s=22), R(fmt(total), s=22)],
             [L("Tiền mặt"), R(fmt(cash))], [L("Tiền thừa"), R(fmt(cash - total))], [C("Cảm ơn quý khách")]]
    lab = base_labels(merchant_name=name, receipt_date=d.isoformat(), receipt_time=hhmm, receipt_number=f"{no:08d}",
                      items=[{"item_name": n[:22], "quantity": q, "unit_price": p, "item_total": p * q} for n, p, q in items],
                      subtotal=sub, discount=disc, tax=tax, total_amount=total, payment_method="Cash")
    return rows, lab


def tpl_coffee(rng, d: date, hhmm: str, no: int):
    name = "CÀ PHÊ NHÀ MÌNH"
    items = pick(rng, DRINKS, rng.randint(2, 4), 2)
    total = sum(p * q for _, p, q in items)
    rows: List[List[Cell]] = [[C(name, 26)], [C("123 Trần Hưng Đạo, Q.5, TP.HCM")], [L(f"Ngày {d:%d/%m/%Y}   Giờ: {hhmm}")],
                              [L("Bàn 05"), R("Thu ngân: Lan")]]
    for n, p, q in items:
        rows.append([L(str(q)), L(n, 70), R(fmt(p * q))])
    rows += [[L("TỔNG CỘNG", s=22), R(fmt(total), s=22)], [L("Thanh toán: Chuyển khoản")], [C("Hẹn gặp lại!")]]
    lab = base_labels(merchant_name=name, receipt_date=d.isoformat(), receipt_time=hhmm,
                      items=[{"item_name": n, "quantity": q, "unit_price": None, "item_total": p * q} for n, p, q in items],
                      total_amount=total, payment_method="Bank transfer")
    return rows, lab


def tpl_pharmacy(rng, d: date, hhmm: str, no: int):
    name = "NHÀ THUỐC HƯƠNG LAN"
    items = pick(rng, PHARMACY, rng.randint(2, 3))
    sub = sum(p * q for _, p, q in items)
    disc = rng.choice([0, 0, 3000])
    total = sub - disc
    rows: List[List[Cell]] = [[C(name, 26)], [L("ĐC: 88 Nguyễn Huệ, Q.1, TP.HCM")], [C("PHIẾU BÁN HÀNG")],
                              [L(f"Ngày {d.day:02d} tháng {d.month:02d} năm {d.year}  {hhmm}")]]
    for n, p, q in items:
        rows.append([L(n[:30])])
        rows.append([L(f"{q} x {fmt(p)}", 60), R(fmt(p * q))])
    rows.append([L("Tổng tiền hàng"), R(fmt(sub))])
    if disc:
        rows.append([L("Chiết khấu"), R(fmt(disc))])
    rows += [[L("Thanh toán", s=22), R(fmt(total), s=22)], [L("Hình thức: Thẻ Visa")], [C("Chúc mau khỏe!")]]
    lab = base_labels(merchant_name=name, receipt_date=d.isoformat(), receipt_time=hhmm,
                      items=[{"item_name": n[:30], "quantity": q, "unit_price": p, "item_total": p * q} for n, p, q in items],
                      subtotal=sub, discount=disc, total_amount=total, payment_method="Card")
    return rows, lab


def tpl_restaurant(rng, d: date, hhmm: str, no: int):
    name = "NHÀ HÀNG BIỂN XANH"
    items = pick(rng, DISHES, rng.randint(3, 4), 2)
    sub = sum(p * q for _, p, q in items)
    disc = round(sub * 0.1 / 1000) * 1000
    total = sub - disc
    rows: List[List[Cell]] = [
        [C(name, 26)], [C("12 Võ Văn Tần, Q.3, TP.HCM")], [L(f"Bill No: B{no:06d}")], [L(f"Ngày: {d:%d-%m-%Y} {hhmm}")],
        [L("Tên món"), R("SL", 340), R("Đơn giá", 450), R("Thành tiền")]]
    for n, p, q in items:
        rows.append([L(n[:20]), R(str(q), 340), R(fmt(p), 450), R(fmt(p * q))])
    rows += [[L("Tạm tính"), R(fmt(sub))], [L("Khuyến mãi 10%"), R(fmt(disc))],
             [L("Tổng cộng", s=22), R(fmt(total), s=22)], [L("Thanh toán: Ví MoMo")]]
    lab = base_labels(merchant_name=name, receipt_date=d.isoformat(), receipt_time=hhmm, receipt_number=f"B{no:06d}",
                      items=[{"item_name": n[:20], "quantity": q, "unit_price": p, "item_total": p * q} for n, p, q in items],
                      subtotal=sub, discount=disc, total_amount=total, payment_method="E-wallet")
    return rows, lab


def tpl_convenience(rng, d: date, hhmm: str, no: int):
    name = "CỬA HÀNG TIỆN LỢI SAO MAI"
    items = pick(rng, SNACKS, rng.randint(2, 4), 1)
    total = sum(p for _, p, _ in items)
    rows: List[List[Cell]] = [[C(name, 24)], [C("Hotline: 1900 1234")], [L(f"{d:%d/%m/%Y} {hhmm}")]]
    for n, p, _ in items:
        rows.append([L(n[:24]), R(fmt(p) + "đ")])
    rows += [[L("Tổng cộng:", s=22), R(fmt(total) + "đ", s=22)], [L("Tiền mặt")], [C("Xin cảm ơn!")]]
    lab = base_labels(merchant_name=name, receipt_date=d.isoformat(), receipt_time=hhmm,
                      items=[{"item_name": n[:24], "quantity": None, "unit_price": None, "item_total": p} for n, p, _ in items],
                      total_amount=total, payment_method="Cash")
    return rows, lab


def tpl_market(rng, d: date, hhmm: str, no: int):
    name = "SIÊU THỊ BÌNH DÂN"
    items = pick(rng, GROCERY, rng.randint(3, 4))
    sub = sum(p * q for _, p, q in items)
    rows: List[List[Cell]] = [[C(name, 26)], [L("Địa chỉ: 5 Hai Bà Trưng, Hà Nội")], [L(f"Số: {no:07d}")],
                              [L(f"Ngày in: {d:%d.%m.%Y}  {hhmm}")]]
    for n, p, q in items:
        rows.append([L(n[:22]), L(f"{q} x {fmt(p)}", 330), R(fmt(p * q))])
    rows += [[L("TỔNG CỘNG", s=22), R(fmt(sub), s=22)], [L("Tiền khách đưa"), R(fmt((sub // 50000 + 1) * 50000))],
             [L("Tiền thối"), R(fmt((sub // 50000 + 1) * 50000 - sub))], [C("Cảm ơn quý khách")]]
    lab = base_labels(merchant_name=name, receipt_date=d.isoformat(), receipt_time=hhmm, receipt_number=f"{no:07d}",
                      items=[{"item_name": n[:22], "quantity": q, "unit_price": p, "item_total": p * q} for n, p, q in items],
                      total_amount=sub, payment_method=None)
    return rows, lab


TEMPLATES = {"minhan_supermarket": tpl_supermarket, "nhamnh_coffee": tpl_coffee, "huonglan_pharmacy": tpl_pharmacy,
             "bienxanh_restaurant": tpl_restaurant, "saomai_convenience": tpl_convenience,
             "binhdan_market": tpl_market}


# --------------------------------------------------------------------------- #
# Rendering + simulated OCR
# --------------------------------------------------------------------------- #
_LOOKALIKE = {"0": "O", "1": "l", "5": "S", "8": "B", "ê": "e", "ơ": "o", "ư": "u", "ạ": "a", "ế": "ê", "ố": "ô"}


def strip_marks(word: str) -> str:
    s = unicodedata.normalize("NFD", word)
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return s.replace("đ", "d").replace("Đ", "D")


def corrupt(text: str, rng: random.Random, allow_digits: bool) -> Tuple[str, bool]:
    """One OCR-like error.  Digits in amounts are corrupted only rarely (allow_digits)."""
    has_digit = any(c.isdigit() for c in text)
    kind = rng.choice(["marks", "lookalike", "drop"] if not has_digit or not allow_digits else ["digit"])
    words = text.split(" ")
    if kind == "marks" and any(not w.isascii() for w in words):
        idx = [i for i, w in enumerate(words) if not w.isascii()]
        i = rng.choice(idx)
        words[i] = strip_marks(words[i])
        return " ".join(words), True
    if kind == "lookalike":
        idx = [i for i, c in enumerate(text) if c in _LOOKALIKE and not c.isdigit()]
        if idx:
            i = rng.choice(idx)
            return text[:i] + _LOOKALIKE[text[i]] + text[i + 1:], True
    if kind == "drop" and len(text) > 5:
        i = rng.randrange(1, len(text) - 1)
        return text[:i] + text[i + 1:], True
    if kind == "digit":
        idx = [i for i, c in enumerate(text) if c.isdigit()]
        i = rng.choice(idx)
        return text[:i] + str((int(text[i]) + 1) % 10) + text[i + 1:], True
    return text, False


def render(rows: List[List[Cell]], rng: random.Random) -> Tuple[Image.Image, List[Dict[str, Any]], List[str]]:
    height = 40 + LINE_H * (len(rows) + 2)
    img = Image.new("RGB", (W, height), (250, 248, 243))
    draw = ImageDraw.Draw(img)
    fonts: Dict[int, ImageFont.FreeTypeFont] = {}
    cells_out: List[Dict[str, Any]] = []
    gt_rows: List[str] = []
    all_rows = rows + [[C(SYNTH_NOTE, 14)]]
    for r, cells in enumerate(all_rows):
        y = 22 + r * LINE_H
        gt_parts = []
        for text, align, x, size in sorted(cells, key=lambda c: c[2] if c[1] == "l" else (W if c[1] == "r" else W / 2)):
            f = fonts.setdefault(size, ImageFont.truetype(FONT_PATH, size))
            bb = draw.textbbox((0, 0), text, font=f)
            tw = bb[2] - bb[0]
            x0 = x if align == "l" else (x - tw if align == "r" else x - tw / 2)
            draw.text((x0 - bb[0], y - bb[1]), text, font=f, fill=(35, 35, 40))
            box = [[x0, y], [x0 + tw, y], [x0 + tw, y + (bb[3] - bb[1])], [x0, y + (bb[3] - bb[1])]]
            cells_out.append({"text": text, "box": box, "row": r})
            gt_parts.append(text)
        gt_rows.append("  ".join(gt_parts))
    return img, cells_out, gt_rows


def simulate_ocr(cells: List[Dict[str, Any]], rng: random.Random, error_rate=0.10) -> List[Dict[str, Any]]:
    lines = []
    for c in cells:
        text, bad = c["text"], False
        if rng.random() < error_rate:
            text, bad = corrupt(c["text"], rng, allow_digits=rng.random() < 0.15)
        score = rng.uniform(0.55, 0.88) if bad else rng.uniform(0.93, 0.995)
        lines.append({"text": text, "score": round(score, 4),
                      "box": [[round(x, 1), round(y, 1)] for x, y in c["box"]]})
    return lines


def main() -> None:
    rng = random.Random(SEED)
    for sub in ("images", "annotations", "ocr_fixtures"):
        (OUT / sub).mkdir(parents=True, exist_ok=True)
    n = 0
    start = date(2026, 9, 1)
    for gi, (group, tpl) in enumerate(TEMPLATES.items()):
        for k in range(2):  # two receipts per merchant template
            n += 1
            d = start + timedelta(days=rng.randint(0, 60))
            hhmm = f"{rng.randint(7, 21):02d}:{rng.choice(range(0, 60, 1)):02d}"
            rows, labels = tpl(rng, d, hhmm, 1000 + n * 37)
            img, cells, gt_rows = render(rows, rng)
            rid = f"synthetic_{n:02d}_{group}"
            img.save(OUT / "images" / f"{rid}.png")
            ann = {"image": f"{rid}.png", "merchant_group": group, "source": "SYNTHETIC - rendered by "
                   "scripts/make_synthetic_sample.py (fictional merchant, not a real receipt)",
                   "synthetic": True, "ground_truth_text": gt_rows, "labels": labels}
            (OUT / "annotations" / f"{rid}.json").write_text(json.dumps(ann, ensure_ascii=False, indent=2), encoding="utf-8")
            fixture = {"SIMULATED_OCR": True, "note": "Random OCR-like errors injected into the true text. "
                       "NOT PaddleOCR output.", "lines": simulate_ocr(cells, rng)}
            (OUT / "ocr_fixtures" / f"{rid}.json").write_text(json.dumps(fixture, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "README_SYNTHETIC.md").write_text(
        "# SYNTHETIC sample - code-path testing only\n\n"
        "All files here were generated by `scripts/make_synthetic_sample.py` (fictional merchants, rendered images).\n"
        "`ocr_fixtures/` holds SIMULATED OCR output with injected errors - it is **not** PaddleOCR output.\n"
        "Metrics computed on this folder verify that the extraction/evaluation code runs and is arithmetically\n"
        "correct. They say **nothing** about real-world Vietnamese receipt OCR accuracy.\n", encoding="utf-8")
    print(f"Wrote {n} synthetic receipts to {OUT}")


if __name__ == "__main__":
    main()
