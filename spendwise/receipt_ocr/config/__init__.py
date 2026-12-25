"""Settings.  Every entry point (API, command line, tests) imports this package first, so this is the place for
start-up fixes.

Windows: PyTorch (used by VietOCR) and PaddlePaddle ship clashing DLLs.  If Paddle is loaded first, ``import torch``
fails with "DLL load failed while importing _C: The specified procedure could not be found."  Loading torch first
works, so do it here, before anything can import paddle.
"""
import sys

if sys.platform == "win32":
    try:
        import torch  # noqa: F401
    except Exception:   # torch not installed (plain `paddle` engine) or broken: the engines report that themselves
        pass
