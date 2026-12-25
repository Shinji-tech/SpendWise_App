"""End-to-end pipeline: image -> preprocess -> OCR -> extract -> validate -> JSON dict.

``ReceiptPipeline.process_image`` / ``process_array`` never raise for bad input or a
broken OCR backend: they return a result dict with ``meta.status == "error"`` so a
batch run (or a future FastAPI endpoint) keeps going.  The returned dict is plain
JSON-serialisable data.
"""
from __future__ import annotations

import time
from datetime import date
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np

from config.settings import (DEFAULT_PREPROCESS_PRESET, PREPROCESS_PRESETS, ExtractionConfig, PreprocessConfig,
                             ValidationConfig)
from src.data_validation import validate_receipt
from src.image_preprocessing import ImageLoadError, ensure_bgr, load_image, preprocess
from src.information_extraction import build_review_flags, extract_receipt, rows_to_text
from src.ocr_engine import OCREngine, OCRUnavailableError
from src.utils import get_logger, to_jsonable

log = get_logger(__name__)

OUTPUT_FIELDS = ("merchant_name", "receipt_date", "receipt_time", "receipt_number", "items", "subtotal",
                 "discount", "tax", "total_amount", "payment_method", "currency")


def empty_result(image_name: Optional[str], error: str, elapsed: Optional[float] = None) -> Dict[str, Any]:
    """Schema-complete result for a receipt that could not be processed."""
    res: Dict[str, Any] = {k: None for k in OUTPUT_FIELDS}
    res.update(items=[], currency="VND", raw_text=[], ocr_text="", confidence={},
               review={"needs_review": True, "flags": [{"field": "receipt", "reason": "processing_failed",
                                                        "detail": error}]},
               validation={"passed": False, "issues": [], "checks_run": []},
               meta={"image": image_name, "status": "error", "error": error, "processing_time_s": elapsed})
    return res


class ReceiptPipeline:
    def __init__(self, engine: OCREngine, preprocess_cfg: Optional[PreprocessConfig] = None,
                 extraction_cfg: Optional[ExtractionConfig] = None,
                 validation_cfg: Optional[ValidationConfig] = None):
        self.engine = engine
        self.pre_cfg = preprocess_cfg or PREPROCESS_PRESETS[DEFAULT_PREPROCESS_PRESET]
        self.ext_cfg = extraction_cfg or ExtractionConfig()
        self.val_cfg = validation_cfg or ValidationConfig()

    # -- public API ---------------------------------------------------------
    def process_image(self, path: str | Path, image_id: Optional[str] = None,
                      today: Optional[date] = None) -> Dict[str, Any]:
        t0 = time.perf_counter()
        p = Path(path)
        try:
            image = load_image(p)
        except ImageLoadError as exc:
            return empty_result(p.name, str(exc), time.perf_counter() - t0)
        return self._run(image, p.name, image_id or p.stem, t0, today)

    def process_array(self, image: np.ndarray, image_id: str = "array", today: Optional[date] = None,
                      preview: bool = False) -> Dict[str, Any]:
        t0 = time.perf_counter()
        try:
            bgr = ensure_bgr(image)
        except ImageLoadError as exc:
            return empty_result(image_id, str(exc), time.perf_counter() - t0)
        return self._run(bgr, image_id, image_id, t0, today, preview)

    # -- internals ----------------------------------------------------------
    def _run(self, image: np.ndarray, name: str, image_id: str, t0: float, today: Optional[date],
             preview: bool = False) -> Dict[str, Any]:
        try:
            pre = preprocess(image, self.pre_cfg)  # `image` itself is never modified
            lines = self.engine.recognize(pre.image, image_id=image_id)
        except OCRUnavailableError as exc:
            return empty_result(name, f"OCR unavailable: {exc}", time.perf_counter() - t0)
        except Exception as exc:  # corrupt data, backend crash, ...
            log.exception("OCR failed for %s", name)
            return empty_result(name, f"{type(exc).__name__}: {exc}", time.perf_counter() - t0)

        try:
            ext = extract_receipt(lines, self.ext_cfg, today)
            validation = validate_receipt(ext.fields, self.val_cfg, today)
            flags = build_review_flags(ext.fields, ext.confidence, self.ext_cfg, pre.quality["flags"])
            for issue in validation["issues"]:
                if issue["severity"] == "error":
                    flags.append({"field": ", ".join(issue["fields"]) or "receipt", "reason": "validation_failed",
                                  "detail": issue["message"]})
        except Exception as exc:
            log.exception("Extraction failed for %s", name)
            return empty_result(name, f"extraction failed: {type(exc).__name__}: {exc}", time.perf_counter() - t0)

        result: Dict[str, Any] = {k: ext.fields.get(k) for k in OUTPUT_FIELDS}
        result["raw_text"] = [l.to_dict() for l in lines]  # original OCR output, untouched
        result["ocr_text"] = rows_to_text(ext.rows)
        result["confidence"] = ext.confidence
        result["review"] = {"needs_review": bool(flags), "flags": flags}
        result["validation"] = validation
        result["meta"] = {
            "image": name, "status": "ok", "error": None,
            "processing_time_s": round(time.perf_counter() - t0, 4),
            "n_ocr_lines": len(lines),
            "preprocess": {"applied": pre.applied, "quality": pre.quality, "info": pre.info},
            "ocr": self.engine.describe(),
            "extraction_notes": ext.notes,
        }
        if preview:   # the exact picture the boxes in raw_text belong to (after resize / deskew), small enough to send back
            import base64
            import cv2
            h, w = pre.image.shape[:2]; s = min(1.0, 1100.0 / max(w, 1))
            small = cv2.resize(pre.image, (max(1, int(w * s)), max(1, int(h * s))), interpolation=cv2.INTER_AREA) if s < 1 else pre.image
            ok, buf = cv2.imencode(".jpg", small, [cv2.IMWRITE_JPEG_QUALITY, 80])
            if ok:
                result["preview"] = {"frame_width": int(w), "frame_height": int(h),
                                     "image": "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")}
        return to_jsonable(result)
