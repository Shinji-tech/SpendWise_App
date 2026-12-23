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
    app = create_app(lambda: FakeEngine(), corrections_dir=tmp_path / "corr", preload=False,
                     api_key="", examples=True)
    with TestClient(app) as c:
        c.corr = tmp_path / "corr"
        yield c


def upload(client, data, name="r.png", url="/api/receipts/ocr", headers=None, **form):
    return client.post(url, files={"file": (name, data, "application/octet-stream")}, data=form, headers=headers)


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


def test_ocr_api_key_is_required_when_configured(tmp_path):
    app = create_app(lambda: FakeEngine(), corrections_dir=tmp_path, preload=False, api_key="secret")
    with TestClient(app) as c:
        assert upload(c, png_bytes()).status_code == 401
        assert upload(c, png_bytes(), headers={"x-api-key": "wrong"}).status_code == 401
        assert upload(c, png_bytes(), headers={"x-api-key": "secret"}).status_code == 200
        assert c.get("/api/health").json()["state"] == "ready"
        assert "Receipt OCR test" not in c.get("/").text


def test_bearer_api_key_is_accepted(tmp_path):
    app = create_app(lambda: FakeEngine(), corrections_dir=tmp_path, preload=False, api_key="secret")
    with TestClient(app) as c:
        assert upload(c, png_bytes(), headers={"authorization": "Bearer secret"}).status_code == 200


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


def test_save_example_is_disabled_by_default(tmp_path):
    app = create_app(lambda: FakeEngine(), corrections_dir=tmp_path, preload=False, api_key="", examples=False)
    with TestClient(app) as c:
        r = upload(c, png_bytes(), url="/api/receipts/example", corrected="{}", consent="true")
        assert r.status_code == 404 and not list(tmp_path.iterdir())


def test_save_example_requires_api_key_when_enabled(tmp_path):
    app = create_app(lambda: FakeEngine(), corrections_dir=tmp_path, preload=False,
                     api_key="secret", examples=True)
    with TestClient(app) as c:
        kwargs = {"url": "/api/receipts/example", "corrected": "{}", "consent": "true"}
        assert upload(c, png_bytes(), **kwargs).status_code == 401
        assert upload(c, png_bytes(), headers={"x-api-key": "secret"}, **kwargs).status_code == 200


@pytest.mark.parametrize("corrected", ["not json", "[1,2]"])
def test_save_example_rejects_malformed_values(client, corrected):
    r = upload(client, png_bytes(), url="/api/receipts/example", corrected=corrected, consent="true")
    assert r.status_code == 400


def test_save_example_rejects_non_image_even_with_consent(client):
    r = upload(client, b"hello", url="/api/receipts/example", corrected="{}", consent="true")
    assert r.status_code == 415


def test_test_page_is_served(client):
    r = client.get("/")
    assert r.status_code == 200 and "Receipt OCR test" in r.text
