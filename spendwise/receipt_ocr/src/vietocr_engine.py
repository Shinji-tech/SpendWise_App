"""OCR engine = PaddleOCR text detection + VietOCR (Vietnamese) text recognition.

Why: the character dictionaries of PaddleOCR's own recognisers (PP-OCRv6 / PP-OCRv5 latin / PP-OCRv3 latin)
were checked and each lacks ~90-100 of the 134 Vietnamese letters (``python main.py check-env --compare-models``).
Text *detection* does not depend on the language, so PaddleOCR keeps finding the text lines and VietOCR
(a pretrained Vietnamese line recogniser) reads each cropped line.  Nothing is trained or fine-tuned.

Install (VietOCR pins very old dependencies, so install it without them)::

    pip install --no-deps vietocr==0.3.13
    pip install einops gdown requests tqdm pyyaml torch torchvision

The VietOCR config and weights are downloaded from ``vocr.vn`` on first use.
"""
from __future__ import annotations

import os

from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np
from PIL import Image

from config.settings import VIETNAMESE_REQUIRED_CHARS, VietOCRConfig
from src.ocr_engine import OCRLine, OCRUnavailableError
from src.utils import get_logger

log = get_logger(__name__)

INSTALL_HINT = ("pip install --no-deps vietocr==0.3.13  &&  pip install einops gdown requests tqdm pyyaml torch torchvision")

Detector = Callable[[np.ndarray], List[Tuple[Any, float]]]            # BGR image -> [(polygon, score)]
Recognizer = Callable[..., Tuple[List[str], List[float]]]             # predict_batch(pil_images, return_prob=True)


# --------------------------------------------------------------------------- geometry / parsing
def order_points(pts: np.ndarray) -> np.ndarray:
    """Return the 4 points as top-left, top-right, bottom-right, bottom-left."""
    pts = np.asarray(pts, dtype=np.float32).reshape(-1, 2)[:4]
    s, d = pts.sum(axis=1), np.diff(pts, axis=1).ravel()
    return np.array([pts[np.argmin(s)], pts[np.argmin(d)], pts[np.argmax(s)], pts[np.argmax(d)]], dtype=np.float32)


def crop_quad(image_bgr: np.ndarray, poly: Any, min_side: int = 4) -> Optional[np.ndarray]:
    """Perspective-correct crop of one detected text line, or ``None`` if it is degenerate."""
    pts = np.asarray(poly, dtype=np.float32).reshape(-1, 2)
    if len(pts) < 4:
        return None
    tl, tr, br, bl = order_points(pts)
    w = int(round(max(np.linalg.norm(tr - tl), np.linalg.norm(br - bl))))
    h = int(round(max(np.linalg.norm(bl - tl), np.linalg.norm(br - tr))))
    if w < min_side or h < min_side:
        return None
    dst = np.array([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]], dtype=np.float32)
    m = cv2.getPerspectiveTransform(np.array([tl, tr, br, bl], dtype=np.float32), dst)
    return cv2.warpPerspective(image_bgr, m, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


def parse_det_result(res: Any) -> List[Tuple[List[List[float]], float]]:
    """PaddleOCR 3.x ``TextDetection`` result -> ``[(4-point polygon, score), ...]``."""
    try:
        data = res["res"] if "res" in res else res
    except TypeError:
        data = res
    polys = data.get("dt_polys")
    scores = data.get("dt_scores")
    out: List[Tuple[List[List[float]], float]] = []
    if polys is None:
        return out
    for i, p in enumerate(polys):
        arr = np.asarray(p, dtype=float).reshape(-1, 2)
        if len(arr) < 4:
            continue
        out.append((arr[:4].tolist(), float(scores[i]) if scores is not None and i < len(scores) else 0.0))
    return out


def vocab_report(vocab_chars: Sequence[str], model_name: str) -> Dict[str, Any]:
    """Same schema as ``ocr_engine.verify_vietnamese_support`` but for VietOCR's vocabulary."""
    chars = set(str(vocab_chars))
    required = set(VIETNAMESE_REQUIRED_CHARS)
    missing = sorted(required - chars)
    return {"lang": "vi", "det_model": None, "rec_model": f"vietocr/{model_name}",
            "status": "supported" if not missing else "partial", "dict_size": len(chars), "missing_chars": missing,
            "required_chars": len(required),
            "detail": "all Vietnamese letters are in the vocabulary" if not missing
            else f"{len(missing)}/{len(required)} Vietnamese letters missing from the vocabulary"}


# --------------------------------------------------------------------------- default (real) back-ends
def _default_detector(cfg: VietOCRConfig) -> Detector:
    try:
        from paddleocr import TextDetection
    except Exception as exc:
        raise OCRUnavailableError(f"paddleocr is not importable: {exc}") from exc
    kwargs: Dict[str, Any] = {"model_name": cfg.det_model_name, "enable_mkldnn": cfg.enable_mkldnn}
    if cfg.det_limit_side_len:
        kwargs.update(limit_side_len=cfg.det_limit_side_len, limit_type=cfg.det_limit_type or "max")
    if cfg.det_box_thresh is not None:
        kwargs["box_thresh"] = cfg.det_box_thresh
    # PaddleX can fetch weights from several hosts (PADDLE_PDX_MODEL_SOURCE).  Try the configured one first, then the
    # others, so one blocked host does not stop the service.
    first = os.environ.get("PADDLE_PDX_MODEL_SOURCE")
    sources = [first] + [x for x in ("huggingface", "bos") if x != first]
    errors: List[str] = []
    model = None
    for source in sources:
        if source:
            os.environ["PADDLE_PDX_MODEL_SOURCE"] = source
        try:
            model = TextDetection(**kwargs)
            break
        except Exception as exc:
            errors.append(f"[{source or 'default source'}] {type(exc).__name__}: "
                          f"{str(exc).splitlines()[-1] if str(exc) else exc}")
    if model is None:
        if first is None:
            os.environ.pop("PADDLE_PDX_MODEL_SOURCE", None)
        raise OCRUnavailableError(
            f"PaddleOCR text-detection model '{cfg.det_model_name}' could not be loaded (download blocked?). "
            + " | ".join(errors))

    def detect(image_bgr: np.ndarray):
        out = model.predict(image_bgr)
        return parse_det_result(out[0]) if out else []

    return detect


def _default_recognizer(cfg: VietOCRConfig) -> Tuple[Recognizer, str]:
    try:
        import torch
        from vietocr.tool.config import Cfg
        from vietocr.tool.predictor import Predictor
    except Exception as exc:
        raise OCRUnavailableError(f"VietOCR is not installed or not importable ({type(exc).__name__}: {exc}). "
                                  f"Install it with:  {INSTALL_HINT}") from exc
    try:
        config = Cfg.load_config_from_name(cfg.vietocr_model)
        config["cnn"]["pretrained"] = False            # the VietOCR weights below already contain the backbone
        config["device"] = cfg.device or ("cuda:0" if torch.cuda.is_available() else "cpu")
        config["predictor"]["beamsearch"] = False
        predictor = Predictor(config)
    except Exception as exc:
        raise OCRUnavailableError(
            f"VietOCR '{cfg.vietocr_model}' could not be initialised -- its config and weights are downloaded from "
            f"vocr.vn, which may be unreachable. {type(exc).__name__}: {str(exc).splitlines()[-1] if str(exc) else exc}"
        ) from exc
    return predictor.predict_batch, str(config["vocab"])


# --------------------------------------------------------------------------- engine
class PaddleVietOCREngine:
    """Lazy engine with the same interface as ``PaddleOCREngine`` (``recognize`` / ``describe`` / ``vietnamese_report``)."""

    name = "paddle_vietocr"

    def __init__(self, config: Optional[VietOCRConfig] = None,
                 detector_factory: Callable[[VietOCRConfig], Detector] = _default_detector,
                 recognizer_factory: Callable[[VietOCRConfig], Tuple[Recognizer, str]] = _default_recognizer):
        self.config = config or VietOCRConfig()
        self._detector_factory, self._recognizer_factory = detector_factory, recognizer_factory
        self._detect: Optional[Detector] = None
        self._recognize: Optional[Recognizer] = None
        self._vocab: Optional[str] = None
        self._init_error: Optional[OCRUnavailableError] = None  # remembered so a batch fails fast
        self._vi_report: Optional[Dict[str, Any]] = None

    @property
    def _ocr(self):  # truthy once built (mirrors PaddleOCREngine)
        return self._recognize

    def _build(self):
        if self._init_error is not None:
            raise self._init_error
        if self._detect is not None and self._recognize is not None:
            return self
        try:
            self._detect = self._detector_factory(self.config)
            self._recognize, self._vocab = self._recognizer_factory(self.config)
        except OCRUnavailableError as exc:
            self._init_error = exc
            raise
        rep = self.vietnamese_report()
        log.info("Loaded detection '%s' + VietOCR '%s' (vocabulary: %s)", self.config.det_model_name,
                 self.config.vietocr_model, rep["status"])
        if rep["status"] == "partial":
            log.warning("The VietOCR vocabulary misses %d Vietnamese letters: %s", len(rep["missing_chars"]),
                        "".join(rep["missing_chars"]))
        return self

    def vietnamese_report(self) -> Dict[str, Any]:
        if self._vocab is None:
            return {"lang": "vi", "det_model": self.config.det_model_name, "rec_model": f"vietocr/{self.config.vietocr_model}",
                    "status": "unverified", "dict_size": None, "missing_chars": None,
                    "required_chars": len(set(VIETNAMESE_REQUIRED_CHARS)),
                    "detail": "VietOCR is not loaded yet; its vocabulary can only be read after loading"}
        if self._vi_report is None:
            self._vi_report = vocab_report(self._vocab, self.config.vietocr_model)
            self._vi_report["det_model"] = self.config.det_model_name
        return self._vi_report

    def recognize(self, image_bgr: np.ndarray, image_id: Optional[str] = None) -> List[OCRLine]:
        self._build()
        detections = self._detect(image_bgr)  # type: ignore[misc]
        crops: List[Image.Image] = []
        kept: List[Tuple[List[List[float]], float]] = []
        for poly, det_score in detections:
            crop = crop_quad(image_bgr, poly, self.config.min_box_side_px)
            if crop is None:
                continue
            crops.append(Image.fromarray(cv2.cvtColor(crop, cv2.COLOR_BGR2RGB)))
            kept.append((poly, det_score))
        if not crops:
            return []
        texts, probs = self._recognize(crops, return_prob=True)  # type: ignore[misc]
        lines: List[OCRLine] = []
        for (poly, _), text, prob in zip(kept, texts, probs):
            text = str(text).strip()
            if text:
                lines.append(OCRLine(text, float(prob), poly))
        return lines

    def describe(self) -> Dict[str, Any]:
        try:
            import paddleocr
            ver = paddleocr.__version__
        except Exception:
            ver = None
        vi = None
        if self._vocab is not None:
            rep = self.vietnamese_report()
            vi = {"status": rep["status"], "missing_letters": len(rep["missing_chars"] or []),
                  "required_letters": rep["required_chars"]}
        return {"engine": self.name, "paddleocr_version": ver, "config": self.config.to_dict(),
                "models": {"det": self.config.det_model_name, "rec": f"vietocr/{self.config.vietocr_model}"},
                "vietnamese_support": vi, "confidence_note": "line confidence = VietOCR mean per-character probability"}
