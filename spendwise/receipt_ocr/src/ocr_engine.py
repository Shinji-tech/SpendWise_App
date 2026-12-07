"""OCR engines.

``PaddleOCREngine`` wraps the **PaddleOCR 3.x** pipeline API
(``PaddleOCR(lang=...)`` + ``.predict(ndarray)``).  Do not mix with the 2.x API
(``.ocr(img, cls=True)``, ``use_angle_cls``, ``show_log``) -- it is not used here.

``ReplayOCREngine`` replays pre-recorded OCR lines from JSON.  It exists so the
extraction/evaluation code can be tested without model weights.  Anything it
produces is NOT evidence of PaddleOCR accuracy.
"""
from __future__ import annotations

import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Protocol, Sequence

import numpy as np

from config.settings import OCRConfig, VIETNAMESE_REQUIRED_CHARS
from src.utils import get_logger, read_json

log = get_logger(__name__)


class OCRUnavailableError(RuntimeError):
    """The OCR backend could not be created (missing package or model weights)."""


# --------------------------------------------------------------------------- #
# Data model
# --------------------------------------------------------------------------- #
@dataclass
class OCRLine:
    """One recognised text line with its quadrilateral (4x2, image pixels)."""

    text: str
    score: float
    box: List[List[float]]

    @property
    def xs(self) -> List[float]:
        return [p[0] for p in self.box]

    @property
    def ys(self) -> List[float]:
        return [p[1] for p in self.box]

    @property
    def x_left(self) -> float:
        return min(self.xs)

    @property
    def x_right(self) -> float:
        return max(self.xs)

    @property
    def y_center(self) -> float:
        return float(np.mean(self.ys))

    @property
    def height(self) -> float:
        return max(self.ys) - min(self.ys)

    def to_dict(self) -> Dict[str, Any]:
        return {"text": self.text, "score": round(float(self.score), 4),
                "box": [[round(float(x), 1), round(float(y), 1)] for x, y in self.box]}

    @staticmethod
    def from_dict(d: Dict[str, Any]) -> "OCRLine":
        return OCRLine(str(d["text"]), float(d.get("score", 1.0)), [list(map(float, p)) for p in d["box"]])


class OCREngine(Protocol):
    name: str

    def recognize(self, image_bgr: np.ndarray, image_id: Optional[str] = None) -> List[OCRLine]: ...

    def describe(self) -> Dict[str, Any]: ...


# --------------------------------------------------------------------------- #
# Model-name resolution and Vietnamese verification
# --------------------------------------------------------------------------- #
def resolve_model_names(lang: str, ocr_version: Optional[str] = None) -> Dict[str, Optional[str]]:
    """Ask the installed PaddleOCR which detection/recognition models it will use
    for ``lang`` -- no download, no model load.  Returns {} if it cannot tell."""
    try:
        from paddleocr._pipelines.ocr import PaddleOCR as _P  # private API: wrapped in try

        det, rec = _P._get_ocr_model_names(None, lang, ocr_version)  # type: ignore[arg-type]
        return {"det": det, "rec": rec}
    except Exception as exc:  # pragma: no cover - depends on paddleocr internals
        log.debug("Could not resolve model names offline: %s", exc)
        return {}


def paddlex_cache_dir() -> Path:
    """Where PaddleX stores downloaded models (honours PADDLE_PDX_CACHE_HOME)."""
    base = os.environ.get("PADDLE_PDX_CACHE_HOME")
    return (Path(base) if base else Path.home() / ".paddlex") / "official_models"


def find_rec_model_dir(rec_model_name: Optional[str], explicit_dir: Optional[str] = None) -> Optional[Path]:
    if explicit_dir:
        p = Path(explicit_dir)
        return p if p.is_dir() else None
    if rec_model_name:
        p = paddlex_cache_dir() / rec_model_name
        return p if p.is_dir() else None
    return None


def read_character_dict(model_dir: Path) -> List[str]:
    """Read the recognition model's character dictionary.

    1. PaddleOCR 3.x layout: ``inference.yml`` -> ``PostProcess.character_dict`` (a list).
    2. Fallback: a plain-text dictionary file in the model folder (one character per line).
    If neither works, the error lists what IS in the folder so the layout can be diagnosed.
    """
    import yaml

    for fname in ("inference.yml", "inference.yaml"):
        f = model_dir / fname
        if f.is_file():
            with open(f, "r", encoding="utf-8") as fh:
                cfg = yaml.safe_load(fh) or {}
            chars = (cfg.get("PostProcess") or {}).get("character_dict") if isinstance(cfg, dict) else None
            if chars:
                return [str(c) for c in chars]
    for f in sorted(model_dir.glob("*.txt")):
        lines = [ln.rstrip("\r\n") for ln in f.read_text(encoding="utf-8", errors="ignore").splitlines()]
        lines = [ln for ln in lines if ln != ""]
        if len(lines) >= 50 and sum(len(ln) == 1 for ln in lines) / len(lines) > 0.9:
            return lines
    listing = ", ".join(sorted(p.name for p in model_dir.iterdir())) or "(empty)"
    raise ValueError(f"no character dictionary found in {model_dir}; files there: {listing}")


def verify_vietnamese_support(
    lang: str = "vi",
    ocr_version: Optional[str] = None,
    rec_model_dir: Optional[str] = None,
) -> Dict[str, Any]:
    """Check that the recognition model's dictionary covers Vietnamese.

    A language code is NOT proof: multilingual recognisers share one dictionary.
    This reads the real dictionary and reports exactly which of the 134
    Vietnamese letters are missing.  ``status`` is one of:
      * ``"supported"``    all Vietnamese letters present
      * ``"partial"``      some missing (``missing_chars`` lists them)
      * ``"unverified"``   model not downloaded / dictionary unreadable
    """
    names = resolve_model_names(lang, ocr_version)
    rec_name = names.get("rec")
    report: Dict[str, Any] = {"lang": lang, "ocr_version": ocr_version, "det_model": names.get("det"),
                              "rec_model": rec_name, "status": "unverified", "dict_size": None,
                              "missing_chars": None, "required_chars": len(set(VIETNAMESE_REQUIRED_CHARS)),
                              "detail": ""}
    mdir = find_rec_model_dir(rec_name, rec_model_dir)
    if mdir is None:
        report["detail"] = (f"Recognition model '{rec_name}' is not downloaded "
                            f"(looked in {paddlex_cache_dir()}); cannot inspect its dictionary.")
        return report
    try:
        chars = set(read_character_dict(mdir))
    except Exception as exc:
        report["detail"] = f"Could not read dictionary: {exc}"
        return report
    required = set(VIETNAMESE_REQUIRED_CHARS)
    missing = sorted(required - chars)
    report.update(dict_size=len(chars), missing_chars=missing, model_dir=str(mdir),
                  status="supported" if not missing else "partial",
                  detail="all Vietnamese letters are in the dictionary" if not missing
                  else f"{len(missing)}/{len(required)} Vietnamese letters missing from dictionary")
    return report


# Which PaddleOCR "versions" to try for Vietnamese.  None = whatever the installed PaddleOCR picks by default.
CANDIDATE_OCR_VERSIONS = (None, "PP-OCRv5", "PP-OCRv3")


def _load_models(cfg: OCRConfig) -> None:
    """Instantiate the pipeline so PaddleX downloads the models for ``cfg`` (default loader)."""
    PaddleOCREngine(cfg)._build()


def compare_vietnamese_models(lang: str = "vi", versions=CANDIDATE_OCR_VERSIONS, load=_load_models,
                              verify=verify_vietnamese_support) -> List[Dict[str, Any]]:
    """Download and dictionary-check every candidate recognition model for ``lang``.

    Candidates that resolve to the same recognition model are checked once.  A candidate that cannot be
    loaded is reported (status ``"unverified"``) instead of aborting the comparison.
    """
    rows: List[Dict[str, Any]] = []
    seen = set()
    for ver in versions:
        names = resolve_model_names(lang, ver)
        rec = names.get("rec")
        if ver is not None and not rec:
            continue  # this PaddleOCR version has no model for the language
        if rec in seen:
            continue
        seen.add(rec)
        row: Dict[str, Any] = {"ocr_version": ver, "det_model": names.get("det"), "rec_model": rec}
        try:
            load(OCRConfig(lang=lang, ocr_version=ver))
            rep = verify(lang, ver, None)
        except Exception as exc:  # download / init failure for this candidate only
            rep = {"status": "unverified", "dict_size": None, "missing_chars": None,
                   "required_chars": len(set(VIETNAMESE_REQUIRED_CHARS)),
                   "detail": f"{type(exc).__name__}: {str(exc).splitlines()[-1] if str(exc) else exc}"}
        row.update(status=rep["status"], dict_size=rep["dict_size"], missing=rep["missing_chars"],
                   required=rep["required_chars"], detail=rep.get("detail", ""))
        rows.append(row)
    return rows


def pick_best_model(rows: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Best candidate = fewest missing Vietnamese letters; ``None`` if none could be verified."""
    verified = [r for r in rows if r["status"] in ("supported", "partial")]
    if not verified:
        return None
    return min(verified, key=lambda r: len(r["missing"]))


# --------------------------------------------------------------------------- #
# PaddleOCR 3.x engine
# --------------------------------------------------------------------------- #
def parse_paddle_result(res: Any) -> List[OCRLine]:
    """Convert one PaddleOCR 3.x result object into ``OCRLine`` s.

    The result behaves like a dict with ``rec_texts``, ``rec_scores`` and
    ``rec_polys`` (``dt_polys`` as a fallback).  If ``use_doc_orientation_classify``
    / ``use_doc_unwarping`` are enabled, coordinates refer to the *corrected*
    image, not the one passed in.
    """
    try:
        data = res["res"] if "res" in res else res  # .json form nests under "res"
    except TypeError:
        data = res
    texts = list(data["rec_texts"])
    scores = list(data["rec_scores"])
    polys = data.get("rec_polys")
    if polys is None or len(polys) != len(texts):
        polys = data.get("dt_polys")
    lines: List[OCRLine] = []
    for i, text in enumerate(texts):
        if not str(text).strip():
            continue
        poly = np.asarray(polys[i], dtype=float).reshape(-1, 2).tolist() if polys is not None and i < len(polys) else None
        if poly is None or len(poly) < 4:
            continue
        lines.append(OCRLine(str(text), float(scores[i]) if i < len(scores) else 0.0, poly[:4]))
    return lines


class PaddleOCREngine:
    """Lazy wrapper: the (heavy) model loads on first use."""

    name = "paddleocr"

    def __init__(self, config: Optional[OCRConfig] = None):
        self.config = config or OCRConfig()
        self._ocr = None
        self._init_error: Optional[OCRUnavailableError] = None  # remembered so a batch fails fast
        self.model_names: Dict[str, Optional[str]] = {}
        self._vi_report: Optional[Dict[str, Any]] = None

    def vietnamese_report(self) -> Dict[str, Any]:
        """Dictionary check of the model this engine uses (call after the model is downloaded)."""
        if self._vi_report is None or self._vi_report.get("status") == "unverified":
            self._vi_report = verify_vietnamese_support(self.config.lang, self.config.ocr_version)
        return self._vi_report

    def _build(self):
        if self._init_error is not None:
            raise self._init_error
        try:
            self._build_once()
        except OCRUnavailableError as exc:
            self._init_error = exc
            raise
        return self._ocr

    def _build_once(self):
        try:
            import paddleocr
            from paddleocr import PaddleOCR
        except Exception as exc:
            raise OCRUnavailableError(f"paddleocr is not importable: {exc}") from exc
        c = self.config
        kwargs: Dict[str, Any] = dict(
            lang=c.lang,
            use_doc_orientation_classify=c.use_doc_orientation_classify,
            use_doc_unwarping=c.use_doc_unwarping,
            use_textline_orientation=c.use_textline_orientation,
            text_rec_score_thresh=c.text_rec_score_thresh,
            enable_mkldnn=c.enable_mkldnn,
        )
        if c.ocr_version:
            kwargs["ocr_version"] = c.ocr_version
        if c.text_det_limit_side_len:
            kwargs["text_det_limit_side_len"] = c.text_det_limit_side_len
            kwargs["text_det_limit_type"] = c.text_det_limit_type or "max"
        kwargs.update(c.extra_kwargs)
        self.model_names = resolve_model_names(c.lang, c.ocr_version)
        log.info("Loading PaddleOCR %s (lang=%s, models=%s)", paddleocr.__version__, c.lang, self.model_names)
        try:
            self._ocr = PaddleOCR(**kwargs)
        except Exception as exc:
            raise OCRUnavailableError(
                "PaddleOCR could not be initialised -- most likely the model weights could not be "
                f"downloaded (needs internet access to Hugging Face / ModelScope / BOS / AI Studio). "
                f"Underlying error: {type(exc).__name__}: {str(exc).splitlines()[-1] if str(exc) else exc}"
            ) from exc
        rep = self.vietnamese_report()
        if rep["status"] == "partial":
            log.warning("The recognition model '%s' cannot output %d of %d Vietnamese letters (e.g. %s): accents will "
                        "be lost or replaced.  Choose another model (python main.py check-env --compare-models).",
                        rep.get("rec_model"), len(rep["missing_chars"]), rep["required_chars"],
                        "".join(rep["missing_chars"][:8]))
        return self._ocr

    def recognize(self, image_bgr: np.ndarray, image_id: Optional[str] = None) -> List[OCRLine]:
        ocr = self._ocr or self._build()
        results = ocr.predict(image_bgr)
        if not results:
            return []
        return parse_paddle_result(results[0])

    def describe(self) -> Dict[str, Any]:
        try:
            import paddleocr
            ver = paddleocr.__version__
        except Exception:
            ver = None
        vi = None
        if self._vi_report is not None:
            vi = {"status": self._vi_report["status"],
                  "missing_letters": len(self._vi_report["missing_chars"] or []) if self._vi_report["missing_chars"] is not None else None,
                  "required_letters": self._vi_report["required_chars"]}
        return {"engine": self.name, "paddleocr_version": ver, "config": self.config.to_dict(),
                "models": self.model_names or resolve_model_names(self.config.lang, self.config.ocr_version),
                "vietnamese_support": vi}


# --------------------------------------------------------------------------- #
# Replay engine (tests / synthetic demo ONLY)
# --------------------------------------------------------------------------- #
class ReplayOCREngine:
    """Returns recorded OCR lines keyed by image id (file stem).

    Fixture files: ``<dir>/<image_id>.json`` -> {"lines": [{text, score, box}, ...]}.
    Used to exercise extraction/evaluation without model weights.  Results are
    labelled ``simulated`` in ``describe()`` so reports can never be mistaken
    for real OCR measurements.
    """

    name = "replay"

    def __init__(self, fixtures_dir: str | Path):
        self.fixtures_dir = Path(fixtures_dir)

    def recognize(self, image_bgr: np.ndarray, image_id: Optional[str] = None) -> List[OCRLine]:
        if not image_id:
            raise OCRUnavailableError("ReplayOCREngine needs image_id")
        f = self.fixtures_dir / f"{Path(image_id).stem}.json"
        if not f.is_file():
            raise OCRUnavailableError(f"No replay fixture for {image_id} in {self.fixtures_dir}")
        return [OCRLine.from_dict(d) for d in read_json(f)["lines"]]

    def describe(self) -> Dict[str, Any]:
        return {"engine": self.name, "simulated": True, "fixtures_dir": str(self.fixtures_dir),
                "warning": "Recorded/simulated OCR lines. NOT a measurement of PaddleOCR."}
