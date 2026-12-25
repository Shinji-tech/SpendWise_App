"""Central configuration for the Vietnamese receipt OCR module.

All tunable values live here so that preprocessing / extraction settings can be
compared on the *validation* split without touching the code.  Defaults are
conservative and have NOT been tuned on any dataset.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field, replace
import os
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

PROJECT_ROOT = Path(__file__).resolve().parent.parent


# --------------------------------------------------------------------------- #
# Paths
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class DatasetPaths:
    """Where a dataset's images, annotations and split file live."""

    name: str
    images_dir: Path
    annotations_dir: Path
    splits_file: Path


REAL_DATASET = DatasetPaths(
    name="real",
    images_dir=PROJECT_ROOT / "data" / "receipts",
    annotations_dir=PROJECT_ROOT / "data" / "annotations",
    splits_file=PROJECT_ROOT / "data" / "splits.csv",
)

# Synthetic samples: ONLY for exercising code paths.  Never evidence of OCR accuracy.
SAMPLE_DATASET = DatasetPaths(
    name="sample",
    images_dir=PROJECT_ROOT / "data" / "sample" / "images",
    annotations_dir=PROJECT_ROOT / "data" / "sample" / "annotations",
    splits_file=PROJECT_ROOT / "data" / "sample" / "splits.csv",
)

DATASETS = {"real": REAL_DATASET, "sample": SAMPLE_DATASET}

PREDICTIONS_DIR = PROJECT_ROOT / "results" / "predictions"
REPORTS_DIR = PROJECT_ROOT / "results" / "reports"
VISUALIZATIONS_DIR = PROJECT_ROOT / "results" / "visualizations"

IMAGE_EXTENSIONS = (".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff", ".webp")

SPLIT_NAMES = ("development", "validation", "test")


# --------------------------------------------------------------------------- #
# Preprocessing
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class PreprocessConfig:
    """Each step is independently switchable so methods can be compared.

    Thresholding and aggressive denoising can erase thin Vietnamese diacritics
    on thermal-paper receipts, so they are OFF by default.
    """

    # Resize: upscale narrow images, downscale huge ones (aspect ratio kept).
    resize: bool = True
    min_width: int = 800
    max_side: int = 3000

    # "none" | "gray"  (gray is written back as 3 channels; PaddleOCR expects BGR)
    grayscale: bool = False

    # "none" | "gaussian" | "median" | "nlmeans"
    denoise: str = "none"

    # "none" | "clahe"  (applied to luminance only)
    contrast: str = "none"
    clahe_clip_limit: float = 2.0
    clahe_tile_grid: int = 8

    # "none" | "otsu" | "adaptive"
    threshold: str = "none"

    # Small-angle skew correction (projection-profile search).
    deskew: bool = True
    max_skew_deg: float = 10.0
    min_skew_deg: float = 0.3

    # Quality diagnostics (used for review flags, never to alter the image).
    blur_threshold: float = 60.0  # Laplacian variance at normalised width
    low_res_width: int = 500

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


PREPROCESS_PRESETS: Dict[str, PreprocessConfig] = {
    # Raw image, nothing applied (baseline for comparisons).
    "none": PreprocessConfig(resize=False, deskew=False),
    # Default: resize + deskew only.
    "light": PreprocessConfig(),
    # Light + contrast enhancement on luminance.
    "clahe": PreprocessConfig(contrast="clahe"),
    # Grayscale + mild denoise + CLAHE.
    "gray_clahe": PreprocessConfig(grayscale=True, denoise="gaussian", contrast="clahe"),
    # Everything; expect diacritic damage on some receipts -- compare on validation only.
    "aggressive": PreprocessConfig(
        grayscale=True, denoise="nlmeans", contrast="clahe", threshold="adaptive"
    ),
}
DEFAULT_PREPROCESS_PRESET = "light"


# --------------------------------------------------------------------------- #
# OCR engine (PaddleOCR 3.x API)
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class OCRConfig:
    """Arguments forwarded to ``paddleocr.PaddleOCR`` (3.x API).

    ``lang="vi"`` with ``ocr_version=None`` lets PaddleOCR 3.7 choose its default
    Vietnamese pipeline (PP-OCRv6 medium det + rec at the time of writing).  The
    engine's ``verify_vietnamese_support`` must be run to confirm that the
    downloaded recognition model's dictionary really contains Vietnamese
    characters -- the language code alone is not proof.
    """

    lang: str = "vi"
    ocr_version: Optional[str] = None
    use_doc_orientation_classify: bool = False  # enable for 90/180 degree photos
    use_doc_unwarping: bool = False  # can distort digits; compare on validation first
    use_textline_orientation: bool = False
    text_det_limit_side_len: Optional[int] = None
    text_det_limit_type: Optional[str] = None
    # Keep every recognised line; low scores are flagged for review, not dropped.
    text_rec_score_thresh: float = 0.0
    # Paddle's CPU oneDNN back-end crashes on some installs (Colab, paddle 3.x) with
    # "ConvertPirAttribute2RuntimeAttribute not support ...".  Off = slightly slower but reliable.
    enable_mkldnn: bool = False
    # Pass-through for engine-specific options, e.g. {"enable_mkldnn": False}
    extra_kwargs: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class VietOCRConfig:
    """PaddleOCR text DETECTION (language independent) + VietOCR text RECOGNITION (Vietnamese).

    Used when none of PaddleOCR's own recognisers can write all Vietnamese letters.  VietOCR is a
    pretrained Vietnamese line recogniser; nothing is trained here.
    """

    # any PaddleOCR text-detection model name; override with the OCR_DET_MODEL environment variable (e.g. PP-OCRv6_medium_det)
    det_model_name: str = field(default_factory=lambda: os.environ.get("OCR_DET_MODEL", "PP-OCRv6_small_det"))
    det_limit_side_len: Optional[int] = None
    det_limit_type: Optional[str] = None
    det_box_thresh: Optional[float] = None
    vietocr_model: str = field(default_factory=lambda: os.environ.get("OCR_VIETOCR_MODEL", "vgg_transformer"))   # or "vgg_seq2seq" (faster, less accurate)
    device: Optional[str] = None                  # None = "cuda:0" if available else "cpu"
    enable_mkldnn: bool = False                   # see OCRConfig.enable_mkldnn (oneDNN crash on Colab CPU)
    min_box_side_px: int = 4                      # ignore detections thinner than this

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


# Vietnamese characters the recognition dictionary must contain.
VIETNAMESE_REQUIRED_CHARS = (
    "àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ"
    "ÀÁẢÃẠĂẰẮẲẴẶÂẦẤẨẪẬÈÉẺẼẸÊỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌÔỒỐỔỖỘƠỜỚỞỠỢÙÚỦŨỤƯỪỨỬỮỰỲÝỶỸỴĐ"
)


# --------------------------------------------------------------------------- #
# Extraction / validation
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class ExtractionConfig:
    # Fields whose source OCR confidence is below this are flagged for review.
    low_confidence_threshold: float = 0.80
    # Boxes whose vertical centres differ by <= factor * median line height share a row.
    row_merge_tolerance: float = 0.6
    # How many leading rows are searched for the merchant name.
    merchant_search_rows: int = 8
    # If a line shows a price but no quantity, do NOT assume 1 unless enabled.
    assume_quantity_one_when_missing: bool = False
    currency: str = "VND"


@dataclass(frozen=True)
class ValidationConfig:
    # Two amounts "approximately match" if they differ by <= max(abs, rel * reference).
    abs_tolerance_vnd: float = 500.0
    rel_tolerance: float = 0.005
    earliest_plausible_year: int = 2000


# --------------------------------------------------------------------------- #
# Dataset split
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class SplitConfig:
    ratios: Tuple[float, float, float] = (0.70, 0.15, 0.15)  # development / validation / test
    seed: int = 42
    # Below this many receipts per evaluated split, results are flagged as unreliable.
    min_reliable_receipts: int = 30


def with_overrides(cfg, **changes):
    """Return a copy of a frozen config with some fields changed."""
    return replace(cfg, **changes)
