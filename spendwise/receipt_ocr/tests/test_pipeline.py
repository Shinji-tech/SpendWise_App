"""Pipeline, OCR-engine plumbing and Vietnamese-dictionary verification tests (no model weights needed)."""
import json
from pathlib import Path

import numpy as np
import pytest
import yaml
from PIL import Image

from config.settings import VIETNAMESE_REQUIRED_CHARS
from src import ocr_engine as oe
from src.ocr_engine import OCRLine, OCRUnavailableError, ReplayOCREngine, parse_paddle_result
from src.pipeline import ReceiptPipeline
from tests.helpers import SUPERMARKET_ROWS, make_lines

SAMPLE = Path(__file__).resolve().parent.parent / "data" / "sample"


class FakeEngine:
    name = "fake"

    def __init__(self, lines=None, exc=None):
        self.lines, self.exc = lines or [], exc

    def recognize(self, image_bgr, image_id=None):
        if self.exc:
            raise self.exc
        return self.lines

    def describe(self):
        return {"engine": self.name}


@pytest.fixture
def image_file(tmp_path):
    p = tmp_path / "r.png"
    Image.new("RGB", (600, 800), "white").save(p)
    return p


# --------------------------------------------------------------------------- pipeline
def test_pipeline_output_schema_json_and_diacritics(image_file):
    pipe = ReceiptPipeline(FakeEngine(make_lines(SUPERMARKET_ROWS)))
    res = pipe.process_image(image_file)
    assert res["meta"]["status"] == "ok"
    for key in ("merchant_name", "receipt_date", "receipt_time", "receipt_number", "items", "subtotal", "discount",
                "tax", "total_amount", "payment_method", "currency", "raw_text", "confidence", "review", "validation"):
        assert key in res
    dumped = json.dumps(res, ensure_ascii=False)
    assert json.loads(dumped) == res
    assert "SIÊU THỊ MINH AN" in dumped and "Sữa tươi không đường" in dumped
    assert res["raw_text"][0]["text"] == "SIÊU THỊ MINH AN"  # original OCR preserved, with score and box
    assert "score" in res["raw_text"][0] and "box" in res["raw_text"][0]


def test_pipeline_unreadable_file_returns_error_result_not_exception(tmp_path):
    bad = tmp_path / "x.jpg"
    bad.write_bytes(b"garbage")
    res = ReceiptPipeline(FakeEngine()).process_image(bad)
    assert res["meta"]["status"] == "error" and res["review"]["needs_review"] is True
    assert res["items"] == [] and res["total_amount"] is None
    json.dumps(res)


def test_pipeline_missing_file_and_backend_failures_are_contained(tmp_path, image_file):
    assert ReceiptPipeline(FakeEngine()).process_image(tmp_path / "missing.png")["meta"]["status"] == "error"
    unavailable = ReceiptPipeline(FakeEngine(exc=OCRUnavailableError("no weights"))).process_image(image_file)
    assert unavailable["meta"]["status"] == "error" and "no weights" in unavailable["meta"]["error"]
    crashed = ReceiptPipeline(FakeEngine(exc=RuntimeError("boom"))).process_image(image_file)
    assert crashed["meta"]["status"] == "error" and "boom" in crashed["meta"]["error"]


def test_pipeline_no_text_found_is_flagged_for_review(image_file):
    res = ReceiptPipeline(FakeEngine([])).process_image(image_file)
    assert res["meta"]["status"] == "ok" and res["review"]["needs_review"] is True
    assert res["total_amount"] is None


def test_pipeline_array_input_and_original_untouched():
    img = np.full((500, 400, 3), 255, np.uint8)
    before = img.copy()
    res = ReceiptPipeline(FakeEngine(make_lines(SUPERMARKET_ROWS))).process_array(img, "arr")
    assert res["meta"]["status"] == "ok" and np.array_equal(img, before)
    assert ReceiptPipeline(FakeEngine()).process_array(None)["meta"]["status"] == "error"


def test_low_confidence_lines_flag_the_receipt(image_file):
    low = make_lines(SUPERMARKET_ROWS, default_score=0.30)
    res = ReceiptPipeline(FakeEngine(low)).process_image(image_file)
    assert res["review"]["needs_review"] and any(f["reason"] == "low_confidence" for f in res["review"]["flags"])


def test_replay_engine_on_synthetic_sample_runs_end_to_end():
    img = sorted((SAMPLE / "images").glob("*.png"))[0]
    pipe = ReceiptPipeline(ReplayOCREngine(SAMPLE / "ocr_fixtures"))
    res = pipe.process_image(img)
    assert res["meta"]["status"] == "ok"
    assert res["meta"]["ocr"]["simulated"] is True  # can never be mistaken for real OCR output


def test_replay_engine_without_fixture_is_a_clean_error(image_file, tmp_path):
    res = ReceiptPipeline(ReplayOCREngine(tmp_path)).process_image(image_file)
    assert res["meta"]["status"] == "error"


# --------------------------------------------------------------------------- PaddleOCR 3.x result parsing
def test_parse_paddle_result_3x_dict_layout():
    quad = [[0, 0], [100, 0], [100, 20], [0, 20]]
    res = {"rec_texts": ["Tổng cộng", "  ", "50.000"], "rec_scores": [0.98, 0.5, 0.91], "rec_polys": [quad, quad, quad]}
    lines = parse_paddle_result(res)
    assert [l.text for l in lines] == ["Tổng cộng", "50.000"]  # blank text dropped
    assert lines[0].score == pytest.approx(0.98) and len(lines[0].box) == 4


def test_parse_paddle_result_nested_res_and_dt_polys_fallback():
    quad = np.array([[0, 0], [100, 0], [100, 20], [0, 20]])
    res = {"res": {"rec_texts": ["A1"], "rec_scores": [0.9], "dt_polys": [quad]}}
    assert parse_paddle_result(res)[0].text == "A1"


def test_ocrline_roundtrip():
    l = OCRLine("Sữa", 0.9, [[0, 0], [1, 0], [1, 1], [0, 1]])
    assert OCRLine.from_dict(l.to_dict()).text == "Sữa"


# --------------------------------------------------------------------------- Vietnamese verification
def write_model(tmp_path, chars):
    d = tmp_path / "rec_model"
    d.mkdir()
    (d / "inference.yml").write_text(yaml.safe_dump({"PostProcess": {"character_dict": list(chars)}},
                                                    allow_unicode=True), encoding="utf-8")
    return d


def test_vietnamese_verification_supported(tmp_path):
    d = write_model(tmp_path, set(VIETNAMESE_REQUIRED_CHARS) | set("abc0123456789"))
    rep = oe.verify_vietnamese_support("vi", rec_model_dir=str(d))
    assert rep["status"] == "supported" and rep["missing_chars"] == []


def test_vietnamese_verification_detects_missing_characters(tmp_path):
    chars = set(VIETNAMESE_REQUIRED_CHARS) - {"ữ", "Đ"}
    rep = oe.verify_vietnamese_support("vi", rec_model_dir=str(write_model(tmp_path, chars)))
    assert rep["status"] == "partial" and set(rep["missing_chars"]) == {"ữ", "Đ"}


def test_latin_only_dictionary_is_not_reported_as_vietnamese(tmp_path):
    rep = oe.verify_vietnamese_support("vi", rec_model_dir=str(write_model(tmp_path, "abcdefghijklmnopqrstuvwxyz0123456789")))
    assert rep["status"] == "partial" and len(rep["missing_chars"]) > 100


def test_unverified_when_model_not_downloaded(tmp_path, monkeypatch):
    monkeypatch.setenv("PADDLE_PDX_CACHE_HOME", str(tmp_path))
    rep = oe.verify_vietnamese_support("vi")
    assert rep["status"] == "unverified" and rep["dict_size"] is None  # never claims support it did not check


def test_required_chars_cover_all_vietnamese_letters():
    assert len(set(VIETNAMESE_REQUIRED_CHARS)) == 134  # 67 lower + 67 upper


# --------------------------------------------------------------------------- check-env ordering / dictionary layouts
def test_check_env_loads_model_before_verifying_dictionary(monkeypatch, capsys):
    """Regression: verifying first always reported 'unverified' on a first run, because the
    weights are only downloaded when the pipeline is loaded."""
    import main as cli

    calls = []

    class FakeEngine:
        def __init__(self, cfg): pass
        def _build(self): calls.append("load")
        def describe(self): return {"engine": "fake"}

    def fake_verify(lang, ver, rec_dir):
        calls.append("verify")
        return {"status": "supported", "missing_chars": [], "detail": "ok"}

    monkeypatch.setattr(cli, "PaddleOCREngine", FakeEngine)
    monkeypatch.setattr(cli, "verify_vietnamese_support", fake_verify)

    class A: load_model = True; rec_model_dir = None
    assert cli.cmd_check_env(A()) == 0
    assert calls == ["load", "verify"]
    assert "RESULT: SUPPORTED" in capsys.readouterr().out


def test_dictionary_read_from_plain_text_file_when_yaml_has_none(tmp_path):
    d = tmp_path / "m"
    d.mkdir()
    (d / "inference.yml").write_text("Global:\n  model_name: x\n", encoding="utf-8")
    (d / "vi_dict.txt").write_text("\n".join(set(VIETNAMESE_REQUIRED_CHARS) | set("abcdefghijklmnopqrstuvwxyz0123456789")),
                                   encoding="utf-8")
    assert oe.verify_vietnamese_support("vi", rec_model_dir=str(d))["status"] == "supported"


def test_unreadable_dictionary_error_lists_the_folder_contents(tmp_path):
    d = tmp_path / "m"
    d.mkdir()
    (d / "inference.json").write_text("{}", encoding="utf-8")
    rep = oe.verify_vietnamese_support("vi", rec_model_dir=str(d))
    assert rep["status"] == "unverified" and "inference.json" in rep["detail"]


# --------------------------------------------------------------------------- model comparison
def fake_resolver(monkeypatch, table):
    monkeypatch.setattr(oe, "resolve_model_names", lambda lang, ver=None: table.get(ver, {"det": None, "rec": None}))


def test_compare_checks_each_distinct_model_once_and_contains_failures(monkeypatch):
    fake_resolver(monkeypatch, {None: {"det": "d6", "rec": "rec6"}, "PP-OCRv6": {"det": "d6", "rec": "rec6"},
                                "PP-OCRv5": {"det": "d5", "rec": "rec5"}, "PP-OCRv3": {"det": "d3", "rec": "rec3"}})
    loaded = []

    def load(cfg):
        loaded.append(cfg.ocr_version)
        if cfg.ocr_version == "PP-OCRv3":
            raise RuntimeError("download failed")

    def verify(lang, ver, rec_dir):
        miss = {None: list("ạả"), "PP-OCRv5": []}[ver]
        return {"status": "supported" if not miss else "partial", "dict_size": 99, "missing_chars": miss,
                "required_chars": 134, "detail": ""}

    rows = oe.compare_vietnamese_models("vi", (None, "PP-OCRv6", "PP-OCRv5", "PP-OCRv3"), load=load, verify=verify)
    assert [r["rec_model"] for r in rows] == ["rec6", "rec5", "rec3"]       # rec6 appears once
    assert [r["status"] for r in rows] == ["partial", "supported", "unverified"]
    assert "download failed" in rows[2]["detail"]
    assert loaded == [None, "PP-OCRv5", "PP-OCRv3"]


def test_compare_skips_versions_without_a_model_for_the_language(monkeypatch):
    fake_resolver(monkeypatch, {None: {"det": "d", "rec": "r"}})
    rows = oe.compare_vietnamese_models("vi", (None, "PP-OCRv4"), load=lambda c: None,
                                        verify=lambda *a: {"status": "supported", "dict_size": 1, "missing_chars": [],
                                                           "required_chars": 134})
    assert len(rows) == 1


def row(ver, status, missing):
    return {"ocr_version": ver, "status": status, "missing": missing, "rec_model": f"r_{ver}", "required": 134,
            "dict_size": 1, "detail": ""}


def test_pick_best_prefers_fewest_missing_and_ignores_unverified():
    rows = [row(None, "partial", list("abcd")), row("PP-OCRv5", "partial", list("ab")), row("PP-OCRv3", "unverified", None)]
    assert oe.pick_best_model(rows)["ocr_version"] == "PP-OCRv5"
    assert oe.pick_best_model([row("PP-OCRv3", "unverified", None)]) is None
    assert oe.pick_best_model(rows + [row("PP-OCRv6", "supported", [])])["ocr_version"] == "PP-OCRv6"


def test_check_env_compare_recommends_supported_model(monkeypatch, capsys):
    import main as cli
    monkeypatch.setattr(cli, "compare_vietnamese_models",
                        lambda lang: [row(None, "partial", list("ạả")), row("PP-OCRv5", "supported", [])])

    class A: compare_models = True; load_model = False; rec_model_dir = None; ocr_version = None
    assert cli.cmd_check_env(A()) == 0
    out = capsys.readouterr().out
    assert "use --ocr-version PP-OCRv5" in out and "partial" in out


def test_check_env_compare_is_honest_when_no_model_is_complete(monkeypatch, capsys):
    import main as cli
    monkeypatch.setattr(cli, "compare_vietnamese_models",
                        lambda lang: [row(None, "partial", list("ạả")), row("PP-OCRv5", "partial", list("ạ"))])

    class A: compare_models = True; load_model = False; rec_model_dir = None; ocr_version = None
    assert cli.cmd_check_env(A()) == 3
    assert "NO available model contains every Vietnamese letter" in capsys.readouterr().out


def test_engine_describe_reports_vietnamese_support_status():
    from config.settings import OCRConfig
    eng = oe.PaddleOCREngine(OCRConfig())
    assert eng.describe()["vietnamese_support"] is None        # not loaded yet -> nothing claimed
    eng._vi_report = {"status": "partial", "missing_chars": list("ạả"), "required_chars": 134}
    assert eng.describe()["vietnamese_support"] == {"status": "partial", "missing_letters": 2, "required_letters": 134}
