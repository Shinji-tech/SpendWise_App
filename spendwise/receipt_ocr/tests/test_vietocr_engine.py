"""Tests for the PaddleOCR-detection + VietOCR-recognition engine (stand-in back-ends, no weights needed)."""
import sys

import cv2
import numpy as np
import pytest
from PIL import Image

import main as cli
from config.settings import VIETNAMESE_REQUIRED_CHARS, VietOCRConfig
from src import vietocr_engine as ve
from src.ocr_engine import OCRUnavailableError
from src.pipeline import ReceiptPipeline
from tests.helpers import SUPERMARKET_ROWS, make_lines

FULL_VOCAB = "".join(sorted(set(VIETNAMESE_REQUIRED_CHARS))) + "abcdefghijklmnopqrstuvwxyz0123456789 .,:/-"


# --------------------------------------------------------------------------- geometry
def test_crop_quad_axis_aligned_regardless_of_point_order():
    img = np.zeros((200, 300, 3), np.uint8)
    img[40:60, 50:150] = 255
    quad = [[149, 59], [50, 40], [149, 40], [50, 59]]          # shuffled order
    crop = ve.crop_quad(img, quad)
    assert crop is not None and abs(crop.shape[1] - 100) <= 2 and abs(crop.shape[0] - 20) <= 2
    assert (crop > 250).mean() > 0.95


def test_crop_quad_straightens_a_rotated_line():
    img = np.zeros((300, 400, 3), np.uint8)
    rect = cv2.boxPoints(((200, 150), (160, 24), 12.0))            # 160x24 box rotated by 12 degrees
    cv2.fillPoly(img, [rect.astype(np.int32)], (255, 255, 255))
    crop = ve.crop_quad(img, rect)
    assert crop.shape[1] > crop.shape[0] * 5                          # wide, horizontal strip
    assert (crop > 200).mean() > 0.9                                  # almost all text-box pixels, little background


def test_crop_quad_rejects_degenerate_boxes():
    img = np.zeros((100, 100, 3), np.uint8)
    assert ve.crop_quad(img, [[10, 10], [60, 10], [60, 12], [10, 12]], min_side=4) is None   # 2 px tall
    assert ve.crop_quad(img, [[10, 10], [20, 10], [20, 20]]) is None                          # 3 points


def test_parse_det_result_layouts():
    polys = [np.array([[0, 0], [10, 0], [10, 5], [0, 5]]), np.array([[1, 1], [2, 1], [2, 2]])]   # 2nd has 3 points
    out = ve.parse_det_result({"dt_polys": polys, "dt_scores": [0.9, 0.8]})
    assert len(out) == 1 and out[0][1] == pytest.approx(0.9)
    assert ve.parse_det_result({"res": {"dt_polys": polys[:1], "dt_scores": [0.5]}})[0][1] == 0.5
    assert ve.parse_det_result({}) == []


# --------------------------------------------------------------------------- vocabulary check
def test_vocab_report_supported_and_partial():
    assert ve.vocab_report(FULL_VOCAB, "vgg_transformer")["status"] == "supported"
    rep = ve.vocab_report(FULL_VOCAB.replace("ạ", "").replace("Ữ", ""), "vgg_transformer")
    assert rep["status"] == "partial" and set(rep["missing_chars"]) == {"ạ", "Ữ"}


# --------------------------------------------------------------------------- engine
class Spy:
    def __init__(self, texts, probs):
        self.texts, self.probs, self.calls = texts, probs, []

    def __call__(self, images, return_prob=False):
        self.calls.append((list(images), return_prob))
        return self.texts, self.probs


def make_engine(polys, texts, probs, vocab=FULL_VOCAB):
    spy = Spy(texts, probs)
    eng = ve.PaddleVietOCREngine(VietOCRConfig(),
                                 detector_factory=lambda cfg: (lambda img: [(p, 0.9) for p in polys]),
                                 recognizer_factory=lambda cfg: (spy, vocab))
    return eng, spy


def box(x, y, w=120, h=20):
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]


def test_engine_reads_every_line_keeps_diacritics_and_drops_empty_text():
    eng, spy = make_engine([box(10, 10), box(10, 50), box(10, 90), [[0, 0], [2, 0], [2, 2], [0, 2]]],
                           ["  Sữa tươi không đường ", "", "Tổng cộng 50.000"], [0.97, 0.5, 0.91])
    img = np.full((200, 300, 3), 255, np.uint8)
    lines = eng.recognize(img)
    assert [l.text for l in lines] == ["Sữa tươi không đường", "Tổng cộng 50.000"]
    assert [l.score for l in lines] == pytest.approx([0.97, 0.91]) and len(lines[0].box) == 4
    images, want_prob = spy.calls[0]
    assert want_prob is True and len(images) == 3 and all(isinstance(i, Image.Image) for i in images)  # tiny box skipped


def test_engine_with_no_detections_never_calls_the_recogniser():
    eng, spy = make_engine([], [], [])
    assert eng.recognize(np.full((50, 50, 3), 255, np.uint8)) == [] and spy.calls == []


def test_vietnamese_report_unverified_until_loaded_then_checked():
    eng, _ = make_engine([], [], [])
    assert eng.vietnamese_report()["status"] == "unverified" and eng.describe()["vietnamese_support"] is None
    eng._build()
    assert eng.vietnamese_report()["status"] == "supported"
    assert eng.describe()["vietnamese_support"] == {"status": "supported", "missing_letters": 0, "required_letters": 134}
    partial, _ = make_engine([], [], [], vocab="abc")
    partial._build()
    assert partial.vietnamese_report()["status"] == "partial"


def test_missing_vietocr_gives_an_install_hint_and_fails_fast(monkeypatch):
    for name in ("vietocr", "vietocr.tool", "vietocr.tool.config", "vietocr.tool.predictor"):
        monkeypatch.setitem(sys.modules, name, None)             # makes `import vietocr...` raise ImportError
    calls = []
    eng = ve.PaddleVietOCREngine(detector_factory=lambda cfg: calls.append("det") or (lambda img: []))
    with pytest.raises(OCRUnavailableError) as first:
        eng._build()
    assert "pip install --no-deps vietocr" in str(first.value)
    with pytest.raises(OCRUnavailableError):
        eng.recognize(np.zeros((20, 20, 3), np.uint8))           # remembered error: no second load attempt
    assert calls == ["det"]


def test_pipeline_end_to_end_through_the_vietocr_engine():
    """Detector + recogniser stand-ins -> engine -> preprocessing -> extraction -> validation -> JSON."""
    rows = make_lines(SUPERMARKET_ROWS, heights={0: 36})
    boxes = [l.box for l in rows]
    eng, _ = make_engine(boxes, [l.text for l in rows], [0.96] * len(rows))
    res = ReceiptPipeline(eng).process_array(np.full((900, 1000, 3), 255, np.uint8), "viet")
    assert res["meta"]["status"] == "ok"
    assert res["merchant_name"] == "SIÊU THỊ MINH AN" and res["total_amount"] == 50000
    assert res["receipt_date"] == "2026-11-20" and [i["item_name"] for i in res["items"]][0] == "Sữa tươi không đường"
    assert res["meta"]["ocr"]["vietnamese_support"]["status"] == "supported"
    assert res["meta"]["ocr"]["engine"] == "paddle_vietocr"


# --------------------------------------------------------------------------- CLI wiring
def test_make_engine_selects_vietocr_without_loading_it():
    eng = cli.make_engine("paddle_vietocr", "real", cli.OCRConfig())
    assert isinstance(eng, ve.PaddleVietOCREngine) and eng._recognize is None


@pytest.mark.parametrize("vocab,code,word", [(FULL_VOCAB, 0, "SUPPORTED"), ("abc", 3, "PARTIAL")])
def test_check_env_vietocr_exit_codes(monkeypatch, capsys, vocab, code, word):
    eng, _ = make_engine([], [], [], vocab=vocab)
    monkeypatch.setattr(cli, "make_engine", lambda *a, **k: eng)

    class A: engine = "paddle_vietocr"; compare_models = False; load_model = True; rec_model_dir = None; ocr_version = None
    assert cli.cmd_check_env(A()) == code and word in capsys.readouterr().out


def test_check_env_vietocr_reports_load_failure(monkeypatch, capsys):
    class Broken:
        def _build(self): raise OCRUnavailableError("vocr.vn unreachable")
    monkeypatch.setattr(cli, "make_engine", lambda *a, **k: Broken())

    class A: engine = "paddle_vietocr"; compare_models = False; load_model = True; rec_model_dir = None; ocr_version = None
    assert cli.cmd_check_env(A()) == 1
    out = capsys.readouterr().out
    assert "vocr.vn unreachable" in out and "pip install --no-deps vietocr" in out


# --- oneDNN crash on Colab CPU: both PaddleOCR entry points must be built with enable_mkldnn=False --------------
def _fake_paddleocr(monkeypatch, name, seen):
    import types

    class Fake:
        def __init__(self, **kwargs):
            seen.update(kwargs)

        def predict(self, img):
            return []

    mod = types.ModuleType("paddleocr")
    mod.__version__ = "0.0-test"
    setattr(mod, name, Fake)
    monkeypatch.setitem(sys.modules, "paddleocr", mod)


def test_text_detector_is_built_without_onednn(monkeypatch):
    from src.vietocr_engine import _default_detector
    seen = {}
    _fake_paddleocr(monkeypatch, "TextDetection", seen)
    _default_detector(VietOCRConfig())
    assert seen["enable_mkldnn"] is False


def test_text_detector_onednn_can_be_switched_on(monkeypatch):
    from src.vietocr_engine import _default_detector
    seen = {}
    _fake_paddleocr(monkeypatch, "TextDetection", seen)
    _default_detector(VietOCRConfig(enable_mkldnn=True))
    assert seen["enable_mkldnn"] is True


def test_text_detector_explains_windows_pagefile_exhaustion(monkeypatch):
    import types

    class Broken:
        def __init__(self, **kwargs):
            raise ImportError("DLL load failed: The paging file is too small for this operation to complete.")

    mod = types.ModuleType("paddleocr")
    mod.TextDetection = Broken
    monkeypatch.setitem(sys.modules, "paddleocr", mod)

    with pytest.raises(OCRUnavailableError, match="Increase the Windows paging file"):
        ve._default_detector(VietOCRConfig())


def test_full_paddleocr_pipeline_is_built_without_onednn(monkeypatch):
    from config.settings import OCRConfig
    from src.ocr_engine import PaddleOCREngine
    seen = {}
    _fake_paddleocr(monkeypatch, "PaddleOCR", seen)
    monkeypatch.setattr("src.ocr_engine.resolve_model_names", lambda *a, **k: {})
    monkeypatch.setattr(PaddleOCREngine, "vietnamese_report", lambda self: {"status": "supported"})
    PaddleOCREngine(OCRConfig())._build()
    assert seen["enable_mkldnn"] is False
