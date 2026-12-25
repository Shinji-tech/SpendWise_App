"""Tests for Vietnamese parsing helpers, field extraction and validation (no OCR model required)."""
import copy
from datetime import date

import pytest

from config.settings import ExtractionConfig, ValidationConfig
from src.data_validation import validate_receipt
from src.information_extraction import (build_review_flags, extract_receipt, parse_item_row)
from src.utils import find_amounts, find_dates, find_times, fold, normalize_date, parse_amount, parse_quantity
from tests.helpers import SUPERMARKET_ROWS, make_lines, one_per_row

TODAY = date(2026, 11, 21)


# --------------------------------------------------------------------------- numbers
@pytest.mark.parametrize("token,expected", [
    ("15.000", 15000), ("15,000", 15000), ("15000", 15000), ("1.234.567", 1234567),
    ("15.000đ", 15000), ("15.000 ₫", 15000), ("15.000VND", 15000), ("15.000 VNĐ", 15000),
    ("1.234,5", 1234.5), ("1,234.50", 1234.5), ("99,5", 99.5), ("0,5", 0.5),
    ("15 000đ", 15000),
])
def test_parse_amount(token, expected):
    assert parse_amount(token) == pytest.approx(expected)


def test_parse_amount_rejects_non_numbers():
    assert parse_amount("abc") is None
    assert parse_amount("") is None


def test_parse_quantity_allows_fractions_for_weighed_goods():
    assert parse_quantity("2") == 2
    assert parse_quantity("0,35") == pytest.approx(0.35)
    assert parse_quantity("1.5") == pytest.approx(1.5)
    assert parse_quantity("abc") is None


def test_find_amounts_ignores_phone_barcode_date_time_and_percent():
    text = "ĐT 0901234567 MV 8934673123456 20/11/2026 14:30 VAT 8% Tổng 50.000đ"
    amounts = find_amounts(text)
    assert [a.value for a in amounts if not a.percent] == [50000.0]


def test_find_amounts_keeps_both_prices_and_marks_currency():
    amounts = find_amounts("Sữa 2 15.000 30.000đ")
    assert [a.value for a in amounts if a.has_separator] == [15000.0, 30000.0]
    assert amounts[-1].has_currency


# --------------------------------------------------------------------------- dates / times
@pytest.mark.parametrize("text,iso", [
    ("20/11/2026", "2026-11-20"), ("20-11-2026", "2026-11-20"), ("20.11.2026", "2026-11-20"),
    ("20/11/26", "2026-11-20"), ("2026-11-20", "2026-11-20"), ("5/1/2026", "2026-01-05"),
    ("Ngày 20 tháng 11 năm 2026", "2026-11-20"), ("ngay 3 thang 2 nam 2026", "2026-02-03"),
])
def test_find_dates_vietnamese_formats_are_day_first(text, iso):
    assert find_dates(text)[0].iso == iso


def test_find_dates_rejects_impossible_dates():
    assert find_dates("31/02/2026") == []
    assert normalize_date("không có ngày") is None


@pytest.mark.parametrize("text,hhmm", [("14:30", "14:30"), ("14h30", "14:30"), ("9:05:44", "09:05"), ("Giờ: 23:59", "23:59")])
def test_find_times(text, hhmm):
    assert find_times(text)[0][0] == hhmm


def test_fold_is_for_matching_only():
    assert fold("Tổng cộng") == "tong cong"
    assert fold("ĐƠN GIÁ") == "don gia"


# --------------------------------------------------------------------------- item rows
def test_parse_item_row_qty_unit_total():
    p = parse_item_row("Sữa tươi không đường 2 15.000 30.000")
    assert (p.name, p.quantity, p.unit_price, p.item_total) == ("Sữa tươi không đường", 2, 15000, 30000)


def test_parse_item_row_compact_multiplication_and_currency():
    p = parse_item_row("Cà phê sữa 2x25.000 50.000đ")
    assert (p.name, p.quantity, p.unit_price, p.item_total) == ("Cà phê sữa", 2, 25000, 50000)


def test_parse_item_row_strips_product_code_and_line_number():
    p = parse_item_row("1. 8934673 Bánh mì sandwich 1 22.000 22.000")
    assert p.name == "Bánh mì sandwich" and p.item_total == 22000


def test_parse_item_row_without_price_returns_none():
    assert parse_item_row("Cảm ơn quý khách") is None


# --------------------------------------------------------------------------- whole receipt
def test_extract_full_supermarket_receipt_preserves_diacritics():
    res = extract_receipt(make_lines(SUPERMARKET_ROWS, heights={0: 36}), today=TODAY)
    f = res.fields
    assert f["merchant_name"] == "SIÊU THỊ MINH AN"
    assert f["receipt_date"] == "2026-11-20" and f["receipt_time"] == "14:30"
    assert f["receipt_number"] == "0012345"
    assert f["subtotal"] == 52000 and f["discount"] == 2000 and f["total_amount"] == 50000
    assert f["payment_method"] == "Cash" and f["currency"] == "VND"
    names = [i["item_name"] for i in f["items"]]
    assert names == ["Sữa tươi không đường", "Bánh mì sandwich"]
    first = f["items"][0]
    assert (first["quantity"], first["unit_price"], first["item_total"]) == (2, 15000, 30000)


def test_tender_and_change_are_never_the_total():
    res = extract_receipt(make_lines(SUPERMARKET_ROWS), today=TODAY)
    assert res.fields["total_amount"] not in (100000, 50000 + 50000)
    assert res.fields["total_amount"] == 50000


@pytest.mark.parametrize("tender_label", ["Tiền khách trả", "Khách đưa", "Tiền thừa", "Tiền khách đưa"])
def test_cash_tendered_row_wins_over_nothing_but_never_over_the_bill(tender_label):
    """'Tiền khách trả' also looks like a 'total' keyword ('khách trả'); it must be treated as tender."""
    rows = [["CỬA HÀNG A"], ["Sữa", ("2", 300), ("15.000", 380), ("30.000", 500)],
            ["Tổng thanh toán", ("30.000", 500)], [tender_label, ("100.000", 500)]]
    assert extract_receipt(make_lines(rows), today=TODAY).fields["total_amount"] == 30000


def test_phone_number_and_receipt_id_are_not_prices():
    res = extract_receipt(make_lines(SUPERMARKET_ROWS), today=TODAY)
    values = {v for i in res.fields["items"] for v in (i["unit_price"], i["item_total"])}
    assert 901234567 not in values and 12345 not in values


def test_accent_free_ocr_still_extracts_but_text_is_not_invented():
    rows = [["CUA HANG TIEN LOI"], ["Ngay: 05/03/2026"], ["Sua tuoi", ("2", 300), ("15.000", 380), ("30.000", 500)],
            ["Tong cong", ("30.000", 500)]]
    res = extract_receipt(make_lines(rows), today=TODAY)
    assert res.fields["total_amount"] == 30000 and res.fields["receipt_date"] == "2026-03-05"
    assert res.fields["items"][0]["item_name"] == "Sua tuoi"  # NOT re-accented


def test_missing_fields_are_none_not_invented():
    res = extract_receipt(one_per_row(["Cảm ơn quý khách", "Hẹn gặp lại"]), today=TODAY)
    f = res.fields
    assert f["receipt_date"] is None and f["receipt_time"] is None and f["total_amount"] is None
    assert f["payment_method"] is None and f["subtotal"] is None and f["tax"] is None
    assert f["items"] == []


def test_quantity_not_assumed_to_be_one():
    rows = [["QUÁN CÀ PHÊ XANH"], ["Cà phê đen", ("25.000", 500)], ["Tổng cộng", ("25.000", 500)]]
    res = extract_receipt(make_lines(rows), ExtractionConfig(), today=TODAY)
    assert res.fields["items"][0]["quantity"] is None
    res2 = extract_receipt(make_lines(rows), ExtractionConfig(assume_quantity_one_when_missing=True), today=TODAY)
    assert res2.fields["items"][0]["quantity"] == 1


def test_empty_input_does_not_crash():
    res = extract_receipt([], today=TODAY)
    assert res.fields["items"] == [] and res.fields["total_amount"] is None and res.notes


@pytest.mark.parametrize("pay_row,label", [
    ("Thanh toán: Chuyển khoản", "Bank transfer"), ("Hình thức: Ví MoMo", "E-wallet"),
    ("Thanh toán bằng thẻ Visa", "Card"), ("Thanh toán: Tiền mặt", "Cash"),
])
def test_payment_method_detection(pay_row, label):
    res = extract_receipt(make_lines([["Cà phê", ("25.000", 500)], ["Tổng cộng", ("25.000", 500)], [pay_row]]), today=TODAY)
    assert res.fields["payment_method"] == label


def test_expiry_date_is_not_the_receipt_date():
    # No "Ngày:" label on the real date, so only the expiry exclusion keeps HSD (printed first) from winning.
    rows = [["CỬA HÀNG A"], ["Sữa HSD: 01/01/2030"], ["20/11/2026 14:30"], ["Tổng cộng", ("10.000", 500)]]
    assert extract_receipt(make_lines(rows), today=TODAY).fields["receipt_date"] == "2026-11-20"


# --------------------------------------------------------------------------- review flags
def test_low_confidence_and_missing_fields_are_flagged_for_review():
    rows = [["SIÊU THỊ MINH AN"], ["Ngày: 20/11/2026"], ["Sữa", ("2", 300), ("15.000", 380), ("30.000", 500, 0.40)],
            ["Tổng cộng", ("30.000", 500, 0.35)]]
    res = extract_receipt(make_lines(rows), today=TODAY)
    flags = build_review_flags(res.fields, res.confidence, ExtractionConfig())
    reasons = {(f["field"], f["reason"]) for f in flags}
    assert ("total_amount", "low_confidence") in reasons
    assert any(f["field"].startswith("items[") and f["reason"] == "low_confidence" for f in flags)
    empty = extract_receipt([], today=TODAY)
    missing = {(f["field"], f["reason"]) for f in build_review_flags(empty.fields, empty.confidence, ExtractionConfig())}
    assert {("merchant_name", "missing"), ("receipt_date", "missing"), ("total_amount", "missing")} <= missing


def test_image_quality_flags_are_passed_through():
    flags = build_review_flags({"merchant_name": "A", "receipt_date": "2026-01-01", "total_amount": 1, "items": [{}]},
                               {}, ExtractionConfig(), ["blurry"])
    assert any(f["reason"] == "blurry" for f in flags)


# --------------------------------------------------------------------------- validation
def good_receipt():
    return {"items": [{"item_name": "A", "quantity": 2, "unit_price": 15000, "item_total": 30000},
                      {"item_name": "B", "quantity": 1, "unit_price": 22000, "item_total": 22000}],
            "subtotal": 52000, "discount": 2000, "tax": None, "total_amount": 50000,
            "receipt_date": "2026-11-20", "receipt_time": "14:30"}


def test_validation_passes_for_consistent_receipt():
    v = validate_receipt(good_receipt(), today=TODAY)
    assert v["passed"] and v["issues"] == []
    assert {"item_arithmetic", "items_vs_subtotal", "subtotal_to_total"} <= set(v["checks_run"])


def test_validation_reports_but_never_changes_values():
    bad = good_receipt()
    bad["items"][1]["item_total"] = 23000  # OCR misread
    snapshot = copy.deepcopy(bad)
    v = validate_receipt(bad, today=TODAY)
    assert not v["passed"]
    assert {i["code"] for i in v["issues"]} >= {"items_vs_subtotal"}
    assert bad == snapshot, "validation must not 'fix' recognised values"
    from src.data_validation import _m
    assert _m(1000000) == "1.000.000" and _m(190000) == "190.000"  # readable VND, never '1e+06'


def test_validation_flags_wrong_item_arithmetic():
    bad = good_receipt()
    bad["items"][0]["item_total"] = 31000
    assert "item_arithmetic" in {i["code"] for i in validate_receipt(bad, today=TODAY)["issues"]}


def test_validation_tolerance_is_configurable():
    r = good_receipt()
    r["total_amount"] = 50300  # 300 VND off: within default 500 tolerance
    assert validate_receipt(r, today=TODAY)["passed"]
    assert not validate_receipt(r, ValidationConfig(abs_tolerance_vnd=0, rel_tolerance=0), TODAY)["passed"]


def test_validation_skips_checks_without_data():
    v = validate_receipt({"items": [], "total_amount": 50000}, today=TODAY)
    assert v["passed"] and "items_vs_subtotal" not in v["checks_run"]
    assert validate_receipt({}, today=TODAY)["passed"]


def test_validation_date_checks():
    r = good_receipt()
    r["receipt_date"] = "2027-05-01"
    assert "date_in_future" in {i["code"] for i in validate_receipt(r, today=TODAY)["issues"]}
    r["receipt_date"] = "1990-05-01"
    assert "date_too_old" in {i["code"] for i in validate_receipt(r, today=TODAY)["issues"]}
    r["receipt_date"] = "not-a-date"
    assert "date_invalid" in {i["code"] for i in validate_receipt(r, today=TODAY)["issues"]}


# --------------------------------------------------------------------------- table receipt (regression)
# "PHIEU TAM TINH" (a title containing "tam tinh") used to end the item section before it began,
# and "Com bo sot tieu" was dropped because "sot" looked like the "So" (number) label.
CARI_ROWS = [
    ["Cari Trương"], ["Số 2b, Tạ Hiện, Hoàn Kiếm, Hà Nội"], ["0936816363"], ["PHIẾU TẠM TÍNH"], ["Số: 1817004519"],
    ["Ngày: 16/08/2018 (10:26 CH - 11:44 CH)"], ["Bàn: 21"], ["Thu ngân: thungan1"],
    [("#", 20), ("Tên hàng", 100), ("SL", 300), ("Đơn giá", 380), ("TT", 500)],
    [("1", 20), ("Bia tươi", 100), ("5", 300), ("30.000", 380), ("150.000", 500)],
    [("2", 20), ("Cơm bò sốt", 100), ("1", 300), ("65.000", 380), ("65.000", 500)],
    [("tiêu", 100)],
    [("3", 20), ("Nem rán thịt", 100), ("1", 300), ("65.000", 380), ("65.000", 500)],
    [("4", 20), ("Khoai tây chiên", 100), ("1", 300), ("60.000", 380), ("60.000", 500)],
    [("5", 20), ("coke", 100), ("1", 300), ("20.000", 380), ("20.000", 500)],
    [("6", 20), ("weed", 100), ("1", 300), ("150.000", 380), ("150.000", 500)],
    ["Tổng thanh toán", ("510.000đ", 500)], ["Còn phải thu", ("510.000đ", 500)],
    ["Vui lòng kiểm tra nội dung trước khi thanh toán!"],
]


def _cari():
    return extract_receipt(make_lines(CARI_ROWS), today=date(2026, 12, 23)).fields


def test_table_receipt_reads_every_item_with_qty_and_prices():
    f = _cari()
    assert [(i["item_name"], i["quantity"], i["unit_price"], i["item_total"]) for i in f["items"]] == [
        ("Bia tươi", 5, 30000, 150000),
        ("Cơm bò sốt tiêu", 1, 65000, 65000),  # name wrapped onto a second line
        ("Nem rán thịt", 1, 65000, 65000),
        ("Khoai tây chiên", 1, 60000, 60000),
        ("coke", 1, 20000, 20000),
        ("weed", 1, 150000, 150000),
    ]
    assert sum(i["item_total"] for i in f["items"]) == f["total_amount"] == 510000
    assert (f["merchant_name"], f["receipt_date"], f["receipt_number"]) == ("Cari Trương", "2018-08-16", "1817004519")


def test_title_line_with_tam_tinh_is_not_a_subtotal():
    f = _cari()
    assert f["subtotal"] is None


def test_table_borders_read_as_pipes_do_not_break_items():
    rows = [[(c[0] if i == 0 else c[0], c[1]) if isinstance(c, tuple) else c for i, c in enumerate(r)] for r in CARI_ROWS]
    rows = [r if not (isinstance(r[0], tuple) and r[0][0].isdigit()) else [("|", 0)] + r + [("|", 560)] for r in rows]
    f = extract_receipt(make_lines(rows), today=date(2026, 12, 23)).fields
    assert len(f["items"]) == 6 and f["items"][0]["item_name"] == "Bia tươi"


def test_dish_names_starting_with_so_are_not_receipt_numbers():
    f = extract_receipt(make_lines([["Quán Ăn Ngon"], ["Ngày: 01/12/2026"],
                                    ["Tên món", ("SL", 300), ("Đơn giá", 380), ("TT", 500)],
                                    ["Sò điệp nướng", ("1", 300), ("80.000", 380), ("80.000", 500)],
                                    ["Sốt bơ", ("2", 300), ("10.000", 380), ("20.000", 500)],
                                    ["Tổng cộng", ("100.000", 500)]]), today=date(2026, 12, 23)).fields
    assert [i["item_name"] for i in f["items"]] == ["Sò điệp nướng", "Sốt bơ"]
