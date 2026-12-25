"""API tests with a stand-in OCR engine (no model weights needed)."""
from __future__ import annotations

import io
import json

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from api.app import create_app
from tests.helpers import SUPERMARKET_ROWS, make_lines


class FakeEngine:
    def __init__(self, status="supported", fail_build=None):
        self._rep = {"status": status, "missing_chars": ["ạ"] if status == "partial" else [],
                     "required_chars": 134, "rec_model": "fake_rec"}
        self._fail = fail_build

    def _build(self):
        if self._fail:
            raise RuntimeError(self._fail)

    def vietnamese_report(self): return self._rep
    def recognize(self, image_bgr, image_id=None): return make_lines(SUPERMARKET_ROWS)
    def describe(self): return {"engine": "fake"}


def png_bytes(size=(300, 400), fmt="PNG"):
    buf = io.BytesIO()
    Image.fromarray(np.full((size[1], size[0], 3), 255, np.uint8)).save(buf, fmt)
    return buf.getvalue()


@pytest.fixture
def client(tmp_path):
    app = create_app(lambda: FakeEngine(), corrections_dir=tmp_path / "corr", preload=False, api_key="", examples=True)
    with TestClient(app) as c:
        c.corr = tmp_path / "corr"
        yield c


def upload(client, data, name="r.png", url="/api/receipts/ocr", **form):
    return client.post(url, files={"file": (name, data, "application/octet-stream")}, data=form)


def test_health_before_and_after_first_use(client):
    assert client.get("/api/health").json()["state"] == "not_loaded"
    assert upload(client, png_bytes()).status_code == 200
    h = client.get("/api/health").json()
    assert h["state"] == "ready" and h["vietnamese_support"]["status"] == "supported"


def test_ocr_returns_the_pipeline_result(client):
    r = upload(client, png_bytes(), name="../../evil/name.png")
    body = r.json()
    assert r.status_code == 200 and body["meta"]["status"] == "ok"
    assert body["total_amount"] == 50000 and body["items"][0]["item_name"] == "Sữa tươi không đường"
    assert body["meta"]["image"] == "name.png"            # client-side path components are dropped


@pytest.mark.parametrize("data,code", [(b"", 400), (b"not an image at all", 415),
                                       (b"\x89PNG\r\n\x1a\n" + b"truncated", 415)])
def test_bad_uploads_are_rejected_clearly(client, data, code):
    assert upload(client, data).status_code == code


def test_oversized_upload_is_rejected(tmp_path, monkeypatch):
    monkeypatch.setenv("MAX_UPLOAD_MB", "0.001")
    app = create_app(lambda: FakeEngine(), corrections_dir=tmp_path, preload=False)
    with TestClient(app) as c:
        noise = np.random.default_rng(0).integers(0, 255, (200, 200, 3), dtype=np.uint8)   # incompressible
        buf = io.BytesIO(); Image.fromarray(noise).save(buf, "PNG")
        assert len(buf.getvalue()) > 1048
        assert upload(c, buf.getvalue()).status_code == 413
        assert upload(c, png_bytes((20, 20))).status_code == 200      # a small one still passes


def test_engine_failure_gives_503_and_health_error_not_a_crash(tmp_path):
    app = create_app(lambda: FakeEngine(fail_build="weights unreachable"), corrections_dir=tmp_path, preload=False)
    with TestClient(app) as c:
        r = upload(c, png_bytes())
        assert r.status_code == 503 and "weights unreachable" in r.json()["detail"]
        h = c.get("/api/health").json()
        assert h["state"] == "error" and "weights unreachable" in h["error"]


def test_partial_vietnamese_model_is_refused(tmp_path):
    app = create_app(lambda: FakeEngine(status="partial"), corrections_dir=tmp_path, preload=False)
    with TestClient(app) as c:
        r = upload(c, png_bytes())
        assert r.status_code == 503 and "REFUSED" in r.json()["detail"]


def test_partial_model_can_be_allowed_explicitly(tmp_path, monkeypatch):
    monkeypatch.setenv("OCR_ALLOW_PARTIAL", "1")
    app = create_app(lambda: FakeEngine(status="partial"), corrections_dir=tmp_path, preload=False)
    with TestClient(app) as c:
        assert upload(c, png_bytes()).status_code == 200
        assert c.get("/api/health").json()["vietnamese_support"]["status"] == "partial"


def test_save_example_requires_consent_and_writes_nothing_without_it(client):
    corrected = json.dumps({"merchant_name": "X", "total_amount": 1})
    r = upload(client, png_bytes(), url="/api/receipts/example", corrected=corrected, consent="false")
    assert r.status_code == 400 and not client.corr.exists()


def test_save_example_with_consent(client):
    corrected = {"merchant_name": "SIÊU THỊ MINH AN", "total_amount": 50000, "items": [], "evil_key": "x"}
    r = upload(client, png_bytes(), url="/api/receipts/example", corrected=json.dumps(corrected),
               consent="true", ocr_output=json.dumps({"a": 1}))
    assert r.status_code == 200 and r.json()["saved"]
    folder = next(client.corr.iterdir())
    saved = json.loads((folder / "corrected.json").read_text(encoding="utf-8"))
    assert saved["merchant_name"] == "SIÊU THỊ MINH AN" and saved["total_amount"] == 50000
    assert "evil_key" not in saved and saved["label_status"] == "user_confirmed_unreviewed"
    assert (folder / "receipt.png").exists() and (folder / "ocr_output.json").exists()


@pytest.mark.parametrize("corrected", ["not json", "[1,2]"])
def test_save_example_rejects_malformed_values(client, corrected):
    r = upload(client, png_bytes(), url="/api/receipts/example", corrected=corrected, consent="true")
    assert r.status_code == 400


def test_save_example_rejects_non_image_even_with_consent(client):
    r = upload(client, b"hello", url="/api/receipts/example", corrected="{}", consent="true")
    assert r.status_code == 415


def test_test_page_is_served(client):
    r = client.get("/")
    assert r.status_code == 200 and "SpendWise receipt reader" in r.text and "Detected layout" in r.text


# --------------------------------------------------------------------------- shared secret (public deployment)
@pytest.fixture
def locked(tmp_path):
    app = create_app(lambda: FakeEngine(), corrections_dir=tmp_path / "corr", preload=False, api_key="s3cret", examples=False)
    with TestClient(app) as c:
        yield c


def test_key_is_required_when_configured(locked):
    assert upload(locked, png_bytes()).status_code == 401
    r = locked.post("/api/receipts/ocr", files={"file": ("r.png", png_bytes(), "image/png")}, headers={"x-api-key": "wrong"})
    assert r.status_code == 401


def test_right_key_works_as_header_or_bearer(locked):
    f = {"file": ("r.png", png_bytes(), "image/png")}
    assert locked.post("/api/receipts/ocr", files=f, headers={"x-api-key": "s3cret"}).status_code == 200
    f = {"file": ("r.png", png_bytes(), "image/png")}
    assert locked.post("/api/receipts/ocr", files=f, headers={"Authorization": "Bearer s3cret"}).status_code == 200


def test_locked_service_hides_the_test_page_docs_and_examples(locked):
    page = locked.get("/")                                          # the page itself is public; reading a receipt is not
    assert page.status_code == 200 and "text/html" in page.headers["content-type"] and "x-api-key" in page.text.lower()
    assert locked.get("/docs").status_code == 404 and locked.get("/openapi.json").status_code == 404
    assert locked.get("/api/health").status_code == 200            # health stays open so the app can show "starting up"
    r = locked.post("/api/receipts/example", files={"file": ("r.png", png_bytes(), "image/png")},
                    data={"corrected": "{}", "consent": "true"}, headers={"x-api-key": "s3cret"})
    assert r.status_code == 404


def test_examples_are_off_unless_enabled(tmp_path):
    app = create_app(lambda: FakeEngine(), corrections_dir=tmp_path / "corr", preload=False, api_key="", examples=False)
    with TestClient(app) as c:
        r = upload(c, png_bytes(), url="/api/receipts/example", corrected="{}", consent="true")
        assert r.status_code == 404 and not (tmp_path / "corr").exists()


def test_health_wait_loads_the_models_and_returns_when_ready(tmp_path):
    app = create_app(lambda: FakeEngine(), corrections_dir=tmp_path / "corr", preload=False, api_key="", examples=False)
    with TestClient(app) as c:
        assert c.get("/api/health").json()["state"] == "not_loaded"
        assert c.get("/api/health?wait=10").json()["state"] == "ready"   # woke it up and waited


def test_health_wait_reports_a_failed_load_instead_of_hanging(tmp_path):
    app = create_app(lambda: FakeEngine(fail_build="boom"), corrections_dir=tmp_path / "corr", preload=False,
                     api_key="", examples=False)
    with TestClient(app) as c:
        body = c.get("/api/health?wait=10").json()
        assert body["state"] == "error" and "boom" in body["error"]


def test_health_wait_is_capped(client):
    assert client.get("/api/health?wait=100000").status_code == 422


def test_preview_option_returns_the_frame_the_boxes_belong_to(tmp_path):
    from fastapi.testclient import TestClient
    app = create_app(lambda: FakeEngine(), corrections_dir=tmp_path / "corr", preload=False, api_key="", examples=False)
    c = TestClient(app)
    plain = c.post("/api/receipts/ocr", files={"file": ("r.png", png_bytes(), "image/png")}).json()
    assert "preview" not in plain
    res = c.post("/api/receipts/ocr?preview=1", files={"file": ("r.png", png_bytes(), "image/png")}).json()
    pv = res["preview"]
    assert pv["image"].startswith("data:image/jpeg;base64,") and pv["frame_width"] > 0 and pv["frame_height"] > 0
    assert all(len(l["box"]) == 4 for l in res["raw_text"])


def test_default_models_are_the_requested_pair(monkeypatch):
    from config.settings import VietOCRConfig
    monkeypatch.delenv("OCR_DET_MODEL", raising=False)
    monkeypatch.delenv("OCR_VIETOCR_MODEL", raising=False)
    cfg = VietOCRConfig()
    assert cfg.det_model_name == "PP-OCRv6_small_det" and cfg.vietocr_model == "vgg_transformer"
    monkeypatch.setenv("OCR_DET_MODEL", "PP-OCRv6_tiny_det")
    assert VietOCRConfig().det_model_name == "PP-OCRv6_tiny_det"
