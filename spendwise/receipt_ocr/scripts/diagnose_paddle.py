"""Find out exactly which step of loading the text detector fails (prints the FULL error, not the last line).

Run from the receipt_ocr folder with the virtual environment active:
    python scripts/diagnose_paddle.py
Then send me everything it prints.
"""
import os
import platform
import sys
import traceback

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import config  # noqa: E402,F401  (loads torch before paddle on Windows)

print("Python:", sys.version.split()[0], platform.platform())
print("CPU:", platform.processor())

try:
    import numpy as np
    import paddle
    print("paddle", paddle.__version__, "| compiled with CUDA:", paddle.is_compiled_with_cuda(),
          "| device:", paddle.device.get_device())
except Exception:
    traceback.print_exc()
    sys.exit(1)


def attempt(label, **kwargs):
    print(f"\n=== {label} ===")
    try:
        from paddleocr import TextDetection
        model = TextDetection(**kwargs)
        print("model loaded")
        out = model.predict(np.full((320, 320, 3), 255, np.uint8))
        print("predict ran, result type:", type(out).__name__)
        return True
    except Exception:
        traceback.print_exc()
        return False


ok = attempt("small detector, CPU, no oneDNN", model_name="PP-OCRv6_small_det", device="cpu", enable_mkldnn=False)
if not ok:
    os.environ["FLAGS_use_mkldnn"] = "0"
    ok = attempt("small detector, forced CPU flags", model_name="PP-OCRv6_small_det", device="cpu")
if not ok:
    attempt("older detector PP-OCRv5_mobile_det (to see if the problem is only the v6 model)",
            model_name="PP-OCRv5_mobile_det", device="cpu", enable_mkldnn=False)
print("\nDONE:", "everything worked" if ok else "see the errors above")
