"""Tests for image loading and preprocessing (no OCR model required)."""
import cv2
import numpy as np
import pytest
from PIL import Image

from config.settings import PREPROCESS_PRESETS, PreprocessConfig
from src.image_preprocessing import (ImageLoadError, assess_quality, ensure_bgr, estimate_skew_angle,
                                     load_image, preprocess, resize_image, rotate_image, threshold_image)


def text_image(width=700, height=900, lines=14) -> np.ndarray:
    """White page with dark horizontal text-like lines (BGR)."""
    img = np.full((height, width, 3), 255, np.uint8)
    for i in range(lines):
        cv2.putText(img, f"San pham so {i} 15.000 30.000", (30, 60 + i * 55), cv2.FONT_HERSHEY_SIMPLEX,
                    0.9, (0, 0, 0), 2, cv2.LINE_AA)
    return img


# --------------------------------------------------------------------------- loading
def test_load_missing_file_raises(tmp_path):
    with pytest.raises(ImageLoadError):
        load_image(tmp_path / "nope.jpg")


def test_load_corrupt_file_raises(tmp_path):
    bad = tmp_path / "bad.jpg"
    bad.write_bytes(b"this is not an image")
    with pytest.raises(ImageLoadError):
        load_image(bad)


def test_load_too_small_raises(tmp_path):
    p = tmp_path / "tiny.png"
    Image.new("RGB", (10, 10), "white").save(p)
    with pytest.raises(ImageLoadError):
        load_image(p)


def test_load_returns_bgr_uint8_and_handles_unicode_path(tmp_path):
    p = tmp_path / "hóa đơn.png"  # Vietnamese file name: cv2.imread would fail on some platforms
    Image.new("RGB", (100, 100), (255, 0, 0)).save(p)  # pure red in RGB
    img = load_image(p)
    assert img.dtype == np.uint8 and img.shape == (100, 100, 3)
    assert tuple(img[0, 0]) == (0, 0, 255)  # BGR order


def test_load_transparent_png_composited_on_white(tmp_path):
    p = tmp_path / "t.png"
    Image.new("RGBA", (64, 64), (0, 0, 0, 0)).save(p)
    assert load_image(p).min() == 255


def test_ensure_bgr_variants():
    assert ensure_bgr(np.zeros((40, 40), np.uint8)).shape == (40, 40, 3)
    assert ensure_bgr(np.zeros((40, 40, 4), np.uint8)).shape == (40, 40, 3)
    with pytest.raises(ImageLoadError):
        ensure_bgr(None)


# --------------------------------------------------------------------------- preprocessing
@pytest.mark.parametrize("preset", sorted(PREPROCESS_PRESETS))
def test_every_preset_returns_bgr_uint8_and_keeps_input_unchanged(preset):
    img = text_image()
    before = img.copy()
    res = preprocess(img, PREPROCESS_PRESETS[preset])
    assert res.image.dtype == np.uint8 and res.image.ndim == 3 and res.image.shape[2] == 3
    assert np.array_equal(img, before), "the original image must never be modified"


def test_none_preset_is_identity():
    img = text_image()
    res = preprocess(img, PREPROCESS_PRESETS["none"])
    assert np.array_equal(res.image, img) and res.applied == []


def test_resize_upscales_narrow_and_downscales_huge():
    small = np.full((300, 400, 3), 255, np.uint8)
    out, scale = resize_image(small, min_width=800, max_side=3000)
    assert out.shape[1] == 800 and scale == pytest.approx(2.0)
    huge = np.full((6000, 1000, 3), 255, np.uint8)
    out, scale = resize_image(huge, min_width=800, max_side=3000)
    assert max(out.shape[:2]) == 3000 and scale < 1
    same, scale = resize_image(np.full((900, 900, 3), 255, np.uint8), 800, 3000)
    assert scale == 1.0 and same.shape[:2] == (900, 900)


def test_grayscale_option_keeps_three_equal_channels():
    cfg = PreprocessConfig(resize=False, deskew=False, grayscale=True)
    out = preprocess(text_image(), cfg).image
    assert np.array_equal(out[:, :, 0], out[:, :, 1]) and np.array_equal(out[:, :, 1], out[:, :, 2])


def test_threshold_output_is_binary():
    for method in ("otsu", "adaptive"):
        bw = threshold_image(text_image(), method)
        assert set(np.unique(bw)) <= {0, 255}
    with pytest.raises(ValueError):
        threshold_image(text_image(), "bogus")


def test_unknown_denoise_raises():
    with pytest.raises(ValueError):
        preprocess(text_image(), PreprocessConfig(denoise="bogus"))


def test_clahe_changes_luminance_only_not_shape():
    img = text_image()
    out = preprocess(img, PreprocessConfig(resize=False, deskew=False, contrast="clahe")).image
    assert out.shape == img.shape


def test_deskew_reduces_skew():
    page = text_image()
    skewed = rotate_image(page, 4.0)
    est = estimate_skew_angle(skewed, max_angle=10.0)
    assert abs(est) > 1.0, "a 4 degree skew should be detected"
    corrected = rotate_image(skewed, est)
    assert abs(estimate_skew_angle(corrected, max_angle=10.0)) <= 1.0


def test_deskew_on_blank_image_is_zero_and_does_not_crash():
    blank = np.full((400, 300, 3), 255, np.uint8)
    assert estimate_skew_angle(blank) == 0.0
    preprocess(blank, PREPROCESS_PRESETS["light"])


def test_numbers_survive_light_preprocessing():
    """Light preprocessing must not alter content in a way that merges/erases glyphs:
    the amount of ink should stay within a sane band after resize+deskew."""
    img = text_image()
    ink_before = int((cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) < 128).sum())
    out = preprocess(img, PREPROCESS_PRESETS["light"]).image
    scale = out.shape[1] / img.shape[1]
    ink_after = int((cv2.cvtColor(out, cv2.COLOR_BGR2GRAY) < 128).sum()) / (scale ** 2)
    assert 0.6 * ink_before < ink_after < 1.6 * ink_before


# --------------------------------------------------------------------------- quality flags
def test_quality_flags_blur_and_low_resolution():
    sharp = text_image()
    cfg = PreprocessConfig()
    assert "blurry" not in assess_quality(sharp, cfg)["flags"]
    blurred = cv2.GaussianBlur(sharp, (0, 0), 6)
    assert "blurry" in assess_quality(blurred, cfg)["flags"]
    tiny = cv2.resize(sharp, (300, 400))
    assert "low_resolution" in assess_quality(tiny, cfg)["flags"]
    grey_flat = np.full((600, 600, 3), 128, np.uint8)
    assert "low_contrast" in assess_quality(grey_flat, cfg)["flags"]
