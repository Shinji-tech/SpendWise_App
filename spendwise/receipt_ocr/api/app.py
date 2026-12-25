"""FastAPI service around ReceiptPipeline.

Run from the project folder:

    uvicorn api.app:app --reload --port 8000        then open  http://localhost:8000

Endpoints
    GET  /                       test page (upload a receipt, review and edit the result)
    GET  /api/health             engine state: not_loaded | loading | ready | error (+ Vietnamese support check)
    POST /api/receipts/ocr       multipart field "file" -> the pipeline's JSON result
    POST /api/receipts/example   multipart "file" + "corrected" (+ "ocr_output"), "consent=true"
                                 -> stores a user-confirmed example under data/corrections/ (LOCAL TEST ONLY)

Settings (environment variables)
    OCR_ENGINE          paddle_vietocr (default) | paddle
    OCR_PRELOAD         1 (default) loads the models in the background at start-up; 0 loads on first request
    OCR_ALLOW_PARTIAL   0 (default). If the model cannot write all Vietnamese letters the service refuses to
                        run (same safeguard as `main.py evaluate`); 1 overrides it
    MAX_UPLOAD_MB       10
    CORS_ORIGINS        comma separated, default http://localhost:3000 (your Next.js dev server)
    OCR_API_KEY         when set, POST /api/receipts/ocr needs the header "x-api-key: <this value>" (or
                        "Authorization: Bearer <this value>"), and the test page at / is switched off.
                        ALWAYS set it when the service is reachable from the internet.
    ENABLE_EXAMPLES     0 (default). 1 turns on POST /api/receipts/example (writes files; local testing only)
"""
from __future__ import annotations

import hmac
import json
import logging
import os
import threading
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Optional

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from starlette.concurrency import run_in_threadpool

from config.settings import OCRConfig
from src.pipeline import OUTPUT_FIELDS, ReceiptPipeline

log = logging.getLogger("api")

ROOT = Path(__file__).resolve().parent.parent
STATIC = Path(__file__).resolve().parent / "static"
CORRECTIONS_DIR = ROOT / "data" / "corrections"
EDITABLE_FIELDS = tuple(OUTPUT_FIELDS)          # what a user may correct; raw OCR text/boxes are not user data
_IMAGE_MAGIC = ((b"\xff\xd8\xff", ".jpg"), (b"\x89PNG\r\n\x1a\n", ".png"), (b"RIFF", ".webp"), (b"BM", ".bmp"))


# --------------------------------------------------------------------------- engine holder
class EngineHolder:
    """Loads the OCR models once (they are big), reports their state, and serialises use.

    Paddle / torch predictors are not safe to call from several threads at once, so ``run`` holds a lock.
    """

    def __init__(self, factory: Callable[[], Any], allow_partial: bool = False):
        self._factory = factory
        self._allow_partial = allow_partial
        self._state_lock = threading.Lock()
        self._run_lock = threading.Lock()
        self.state = "not_loaded"
        self.error: Optional[str] = None
        self.info: Dict[str, Any] = {}
        self.pipeline: Optional[ReceiptPipeline] = None

    def load(self) -> None:
        with self._state_lock:
            if self.state in ("ready", "loading"):
                return
            self.state, self.error = "loading", None
        try:
            engine = self._factory()
            if hasattr(engine, "_build"):
                engine._build()                         # download / load the weights now, not on the first photo
            report = engine.vietnamese_report() if hasattr(engine, "vietnamese_report") else None
            if report and report["status"] == "partial" and not self._allow_partial:
                raise RuntimeError(
                    f"REFUSED: the recognition model '{report.get('rec_model')}' cannot output "
                    f"{len(report['missing_chars'])} of {report['required_chars']} Vietnamese letters, so accents "
                    "would be lost. Use OCR_ENGINE=paddle_vietocr (set OCR_ALLOW_PARTIAL=1 to override).")
            self.pipeline = ReceiptPipeline(engine)
            self.info = {"engine": engine.describe(), "vietnamese_support": report}
            self.state = "ready"
        except Exception as exc:                        # reported by /api/health, never crashes the server
            log.exception("OCR engine failed to load")
            self.state, self.error = "error", f"{type(exc).__name__}: {exc}"

    def run(self, image: np.ndarray, image_id: str, preview: bool = False) -> Dict[str, Any]:
        if self.state in ("not_loaded", "error"):      # first use, or retry after a failed load
            self.state = "not_loaded"
            self.load()
        if self.state != "ready" or self.pipeline is None:
            raise EngineNotReady(self.state, self.error)
        with self._run_lock:
            return self.pipeline.process_array(image, image_id, preview=preview)

    def health(self) -> Dict[str, Any]:
        return {"state": self.state, "error": self.error, **self.info}


class EngineNotReady(Exception):
    def __init__(self, state: str, error: Optional[str]):
        super().__init__(error or f"OCR engine is {state}")
        self.state, self.error = state, error


def default_factory():
    from main import make_engine                       # same factory as the command-line tool
    return make_engine(os.environ.get("OCR_ENGINE", "paddle_vietocr"), "real", OCRConfig())


# --------------------------------------------------------------------------- helpers
def _sniff_ext(data: bytes) -> Optional[str]:
    for magic, ext in _IMAGE_MAGIC:
        if data.startswith(magic):
            return ext if ext != ".webp" or data[8:12] == b"WEBP" else None
    return None


async def _read_image(file: UploadFile, max_bytes: int):
    data = await file.read(max_bytes + 1)
    if not data:
        raise HTTPException(400, "The uploaded file is empty.")
    if len(data) > max_bytes:
        raise HTTPException(413, f"The image is larger than {max_bytes // (1024 * 1024)} MB.")
    ext = _sniff_ext(data)
    arr = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR) if ext else None
    if arr is None:
        raise HTTPException(415, "Not a readable image. Upload a JPG, PNG, WEBP or BMP photo.")
    return data, ext, arr


# --------------------------------------------------------------------------- app
def create_app(engine_factory: Optional[Callable[[], Any]] = None, corrections_dir: Optional[Path] = None,
               preload: Optional[bool] = None, api_key: Optional[str] = None, examples: Optional[bool] = None) -> FastAPI:
    holder = EngineHolder(engine_factory or default_factory,
                          allow_partial=os.environ.get("OCR_ALLOW_PARTIAL", "0") == "1")
    out_dir = Path(corrections_dir) if corrections_dir else CORRECTIONS_DIR
    max_bytes = int(float(os.environ.get("MAX_UPLOAD_MB", "10")) * 1024 * 1024)
    do_preload = preload if preload is not None else os.environ.get("OCR_PRELOAD", "1") != "0"

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        if do_preload:
            threading.Thread(target=holder.load, name="ocr-preload", daemon=True).start()
        yield

    api_key = os.environ.get("OCR_API_KEY", "") if api_key is None else api_key
    examples_on = (os.environ.get("ENABLE_EXAMPLES", "0") == "1") if examples is None else examples

    def check_key(request: Request) -> None:
        """401 unless the caller knows the shared secret (only when OCR_API_KEY is set)."""
        if not api_key:
            return
        given = request.headers.get("x-api-key") or ""
        auth = request.headers.get("authorization") or ""
        if not given and auth.lower().startswith("bearer "):
            given = auth[7:].strip()
        if not hmac.compare_digest(given.encode(), api_key.encode()):
            raise HTTPException(401, "Missing or wrong API key.")

    app = FastAPI(title="Vietnamese receipt OCR", version="0.1", lifespan=lifespan,
                  docs_url=None if api_key else "/docs", redoc_url=None, openapi_url=None if api_key else "/openapi.json")
    app.state.holder = holder
    origins = [o.strip() for o in os.environ.get("CORS_ORIGINS", "http://localhost:3000").split(",") if o.strip()]
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["GET", "POST"], allow_headers=["*"])

    @app.get("/", include_in_schema=False)
    def index():
        # The page is static HTML with no data in it.  When a key is set it shows a key box, and reading a receipt
        # still needs that key, so serving the page publicly leaks nothing.
        return FileResponse(STATIC / "index.html")

    @app.get("/api/health")
    def health(wait: int = Query(0, ge=0, le=60)):
        """Engine state.  ``?wait=N`` also starts loading the models and waits up to N seconds for them (a serverless
        host only gives the container CPU while a request is open, so a waiting request is what lets it load)."""
        if wait and holder.state != "ready":
            if holder.state in ("not_loaded", "error"):
                threading.Thread(target=holder.load, name="ocr-warmup", daemon=True).start()
            deadline = time.monotonic() + wait
            time.sleep(0.2)
            while holder.state in ("not_loaded", "loading") and time.monotonic() < deadline:
                time.sleep(0.25)
        return holder.health()

    @app.post("/api/receipts/ocr")
    async def ocr(request: Request, file: UploadFile = File(...), preview: int = 0):
        """Read one receipt photo. Values are suggestions: the user must confirm them."""
        check_key(request)
        _, _, arr = await _read_image(file, max_bytes)
        name = Path(file.filename or "upload").name[:120]
        try:
            return await run_in_threadpool(holder.run, arr, name, bool(preview))
        except EngineNotReady as exc:
            return JSONResponse(status_code=503, content={
                "detail": "The OCR engine is not ready." if exc.state == "loading" else
                          f"The OCR engine could not be loaded: {exc.error}",
                "state": exc.state})

    @app.post("/api/receipts/example")
    async def save_example(request: Request, file: UploadFile = File(...), corrected: str = Form(...),
                           consent: str = Form("false"), ocr_output: Optional[str] = Form(None)):
        """Store a photo plus the values the user confirmed, to build a labelled training/test set.

        Local test implementation (files under data/corrections/). Only with explicit consent.
        """
        if not examples_on:
            raise HTTPException(404, "Not found.")      # disabled unless ENABLE_EXAMPLES=1
        check_key(request)
        if consent.strip().lower() != "true":
            raise HTTPException(400, "Saving requires the user's consent (consent=true).")
        try:
            values = json.loads(corrected)
            model_out = json.loads(ocr_output) if ocr_output else None
        except json.JSONDecodeError:
            raise HTTPException(400, "'corrected' and 'ocr_output' must be valid JSON.")
        if not isinstance(values, dict):
            raise HTTPException(400, "'corrected' must be a JSON object.")
        data, ext, _ = await _read_image(file, max_bytes)
        example_id = uuid.uuid4().hex[:12]
        folder = out_dir / example_id
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"receipt{ext}").write_bytes(data)
        record = {"example_id": example_id, "saved_at": datetime.now(timezone.utc).isoformat(),
                  "source": "user_confirmed_via_api", "label_status": "user_confirmed_unreviewed",
                  "merchant_group": None, **{k: values.get(k) for k in EDITABLE_FIELDS}}
        (folder / "corrected.json").write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
        if model_out is not None:
            (folder / "ocr_output.json").write_text(json.dumps(model_out, ensure_ascii=False), encoding="utf-8")
        return {"saved": True, "example_id": example_id, "folder": str(folder.relative_to(ROOT))
                if folder.is_relative_to(ROOT) else str(folder)}

    return app


app = create_app()
