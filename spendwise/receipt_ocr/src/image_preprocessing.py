"""Image loading and configurable preprocessing for receipt photos.

Principles
----------
* The original array is never modified; every step works on a copy.
* Every step is optional and driven by ``PreprocessConfig`` so presets can be
  compared on the validation split.  Nothing is applied "just because".
* Output is always 3-channel BGR uint8 (what PaddleOCR expects), even after
  grayscale / thresholding.
* Thresholding and strong denoising can erase thin Vietnamese diacritics or
  turn "6" into "8" on thermal paper, so they are OFF in the default preset.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError

from config.settings import PreprocessConfig


class ImageLoadError(Exception):
    """Raised for unreadable / unsupported / degenerate images."""


# --------------------------------------------------------------------------- #
# Loading
# --------------------------------------------------------------------------- #
def load_image(path: str | Path, min_side: int = 32) -> np.ndarray:
    """Load an image as BGR uint8.

    Uses Pillow (handles Unicode paths and applies the EXIF orientation tag, so
    phone photos are upright) instead of ``cv2.imread``.
    """
    p = Path(path)
    if not p.is_file():
        raise ImageLoadError(f"File not found: {p}")
    try:
        with Image.open(p) as im:
            im = ImageOps.exif_transpose(im)
            if getattr(im, "n_frames", 1) > 1:
                im.seek(0)
            if im.mode in ("RGBA", "LA", "P"):
                rgba = im.convert("RGBA")
                bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
                im = Image.alpha_composite(bg, rgba)
            rgb = np.asarray(im.convert("RGB"))
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError) as exc:
        raise ImageLoadError(f"Cannot read image {p.name}: {exc}") from exc
    bgr = np.ascontiguousarray(rgb[:, :, ::-1])
    if min(bgr.shape[:2]) < min_side:
        raise ImageLoadError(f"Image too small ({bgr.shape[1]}x{bgr.shape[0]}): {p.name}")
    return bgr


def ensure_bgr(image: np.ndarray) -> np.ndarray:
    """Accept gray / BGRA / BGR arrays and return BGR uint8 (a new array)."""
    if image is None or not isinstance(image, np.ndarray) or image.ndim not in (2, 3):
        raise ImageLoadError("Expected a 2-D or 3-D numpy image array")
    img = image
    if img.dtype != np.uint8:
        img = np.clip(img, 0, 255).astype(np.uint8)
    if img.ndim == 2:
        return cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    if img.shape[2] == 4:
        return cv2.cvtColor(img, cv2.COLOR_BGRA2BGR)
    if img.shape[2] == 1:
        return cv2.cvtColor(img[:, :, 0], cv2.COLOR_GRAY2BGR)
    return img.copy()


# --------------------------------------------------------------------------- #
# Quality diagnostics (flags only; never change pixels)
# --------------------------------------------------------------------------- #
def assess_quality(image: np.ndarray, cfg: PreprocessConfig) -> Dict[str, Any]:
    """Cheap blur / resolution / contrast checks used for manual-review flags."""
    h, w = image.shape[:2]
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    scale = 800.0 / w  # normalise width so blur score is comparable across sizes
    g = cv2.resize(gray, (800, max(1, int(round(h * scale)))), interpolation=cv2.INTER_AREA)
    blur = float(cv2.Laplacian(g, cv2.CV_64F).var())
    contrast = float(gray.std())
    flags: List[str] = []
    if blur < cfg.blur_threshold:
        flags.append("blurry")
    if w < cfg.low_res_width:
        flags.append("low_resolution")
    if contrast < 25:
        flags.append("low_contrast")
    if w > h * 1.3:
        flags.append("landscape_possibly_rotated")
    return {"width": int(w), "height": int(h), "blur_score": round(blur, 2),
            "contrast_std": round(contrast, 2), "flags": flags}


# --------------------------------------------------------------------------- #
# Individual steps
# --------------------------------------------------------------------------- #
def resize_image(image: np.ndarray, min_width: int, max_side: int) -> Tuple[np.ndarray, float]:
    """Upscale narrow images (cubic) / downscale huge ones (area). Returns (img, scale)."""
    h, w = image.shape[:2]
    scale = 1.0
    if w < min_width:
        scale = min_width / w
    elif max(h, w) > max_side:
        scale = max_side / max(h, w)
    if abs(scale - 1.0) < 1e-6:
        return image, 1.0
    interp = cv2.INTER_CUBIC if scale > 1 else cv2.INTER_AREA
    return cv2.resize(image, (int(round(w * scale)), int(round(h * scale))), interpolation=interp), scale


def to_gray3(image: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY), cv2.COLOR_GRAY2BGR)


def denoise_image(image: np.ndarray, method: str) -> np.ndarray:
    if method == "gaussian":
        return cv2.GaussianBlur(image, (3, 3), 0)
    if method == "median":
        return cv2.medianBlur(image, 3)
    if method == "nlmeans":
        # low strength: h=5 keeps thin diacritics better than the default 10
        return cv2.fastNlMeansDenoisingColored(image, None, 5, 5, 7, 21)
    raise ValueError(f"Unknown denoise method: {method!r}")


def enhance_contrast(image: np.ndarray, clip_limit: float, tile_grid: int) -> np.ndarray:
    """CLAHE on the L channel only, so colour/hue (stamps, logos) is untouched."""
    lab = cv2.cvtColor(image, cv2.COLOR_BGR2LAB)
    clahe = cv2.createCLAHE(clipLimit=clip_limit, tileGridSize=(tile_grid, tile_grid))
    lab[:, :, 0] = clahe.apply(lab[:, :, 0])
    return cv2.cvtColor(lab, cv2.COLOR_LAB2BGR)


def threshold_image(image: np.ndarray, method: str) -> np.ndarray:
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    if method == "otsu":
        _, bw = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    elif method == "adaptive":
        # large block + small C: keeps strokes thick enough to retain diacritics
        bw = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                   cv2.THRESH_BINARY, 31, 15)
    else:
        raise ValueError(f"Unknown threshold method: {method!r}")
    return cv2.cvtColor(bw, cv2.COLOR_GRAY2BGR)


def estimate_skew_angle(image: np.ndarray, max_angle: float = 10.0, step: float = 0.5) -> float:
    """Projection-profile skew estimate in degrees (positive = text rotated
    counter-clockwise, i.e. needs a clockwise correction is NOT assumed -- use
    ``rotate_image(img, angle)`` with the returned value directly).

    Searches angles in [-max_angle, +max_angle] and picks the one that makes row
    sums of the ink mask most "peaky" (text lines aligned with the rows).
    """
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape
    scale = 600.0 / max(h, w) if max(h, w) > 600 else 1.0
    if scale != 1.0:
        gray = cv2.resize(gray, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    # ink = dark pixels (works for dark text on light paper, the receipt norm)
    _, ink = cv2.threshold(cv2.GaussianBlur(gray, (3, 3), 0), 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    if ink.sum() < 255 * 50:  # essentially blank
        return 0.0
    hh, ww = ink.shape
    centre = (ww / 2.0, hh / 2.0)
    best_angle, best_score = 0.0, -1.0
    for a in np.arange(-max_angle, max_angle + 1e-9, step):
        m = cv2.getRotationMatrix2D(centre, float(a), 1.0)
        rot = cv2.warpAffine(ink, m, (ww, hh), flags=cv2.INTER_NEAREST, borderValue=0)
        profile = rot.sum(axis=1).astype(np.float64)
        score = float(np.var(np.diff(profile)))  # sharp row transitions == aligned lines
        if score > best_score:
            best_angle, best_score = float(a), score
    return best_angle


def rotate_image(image: np.ndarray, angle: float) -> np.ndarray:
    """Rotate about the centre, enlarging the canvas so no content is cropped,
    filling with the border's median colour (paper colour, not black)."""
    h, w = image.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2.0, h / 2.0), angle, 1.0)
    cos, sin = abs(m[0, 0]), abs(m[0, 1])
    nw, nh = int(round(h * sin + w * cos)), int(round(h * cos + w * sin))
    m[0, 2] += nw / 2.0 - w / 2.0
    m[1, 2] += nh / 2.0 - h / 2.0
    border = np.concatenate([image[0], image[-1], image[:, 0], image[:, -1]])
    fill = tuple(int(v) for v in np.median(border, axis=0))
    return cv2.warpAffine(image, m, (nw, nh), flags=cv2.INTER_CUBIC,
                          borderMode=cv2.BORDER_CONSTANT, borderValue=fill)


# --------------------------------------------------------------------------- #
# Orchestration
# --------------------------------------------------------------------------- #
@dataclass
class PreprocessResult:
    image: np.ndarray
    applied: List[str] = field(default_factory=list)
    quality: Dict[str, Any] = field(default_factory=dict)
    info: Dict[str, Any] = field(default_factory=dict)


def preprocess(image: np.ndarray, cfg: Optional[PreprocessConfig] = None) -> PreprocessResult:
    """Apply the configured steps in a fixed, safe order.

    Order: resize -> deskew -> gray -> denoise -> contrast -> threshold.
    (Geometry first, so later filters operate at final resolution; threshold
    last because it is destructive.)  The input array is left untouched.
    """
    cfg = cfg or PreprocessConfig()
    original_view = ensure_bgr(image)  # copy
    img = original_view
    quality = assess_quality(img, cfg)
    applied: List[str] = []
    info: Dict[str, Any] = {}

    if cfg.resize:
        img, scale = resize_image(img, cfg.min_width, cfg.max_side)
        if scale != 1.0:
            applied.append(f"resize x{scale:.2f}")
            info["resize_scale"] = round(scale, 4)

    if cfg.deskew:
        angle = estimate_skew_angle(img, cfg.max_skew_deg)
        info["skew_angle_deg"] = round(angle, 2)
        if abs(angle) >= cfg.min_skew_deg:
            img = rotate_image(img, angle)
            applied.append(f"deskew {angle:+.1f}deg")

    if cfg.grayscale:
        img = to_gray3(img)
        applied.append("grayscale")

    if cfg.denoise != "none":
        img = denoise_image(img, cfg.denoise)
        applied.append(f"denoise:{cfg.denoise}")

    if cfg.contrast == "clahe":
        img = enhance_contrast(img, cfg.clahe_clip_limit, cfg.clahe_tile_grid)
        applied.append("clahe")
    elif cfg.contrast != "none":
        raise ValueError(f"Unknown contrast method: {cfg.contrast!r}")

    if cfg.threshold != "none":
        img = threshold_image(img, cfg.threshold)
        applied.append(f"threshold:{cfg.threshold}")

    return PreprocessResult(image=img, applied=applied, quality=quality, info=info)
