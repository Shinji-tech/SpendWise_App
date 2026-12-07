"""Test helpers: build OCRLine objects from plain text rows (no model needed)."""
from __future__ import annotations

from typing import List, Sequence, Tuple, Union

from src.ocr_engine import OCRLine

Cell = Union[str, Tuple[str, float], Tuple[str, float, float]]  # text | (text, x) | (text, x, score)


def make_lines(rows: Sequence[Sequence[Cell]], row_height: float = 22.0, spacing: float = 40.0,
               char_w: float = 11.0, default_score: float = 0.97, heights: dict | None = None) -> List[OCRLine]:
    """Each row is a list of cells.  A cell is ``"text"`` or ``("text", x_left[, score])``.

    Cells given as plain strings are laid out left to right.  ``heights`` maps
    row index -> box height (e.g. a larger merchant-name line).
    """
    lines: List[OCRLine] = []
    for r, cells in enumerate(rows):
        h = (heights or {}).get(r, row_height)
        y_c = 40.0 + r * spacing
        x_next = 10.0
        for cell in cells:
            if isinstance(cell, str):
                text, x, score = cell, x_next, default_score
            else:
                text, x = cell[0], float(cell[1])
                score = float(cell[2]) if len(cell) > 2 else default_score
            w = max(char_w * len(text), 12.0)
            box = [[x, y_c - h / 2], [x + w, y_c - h / 2], [x + w, y_c + h / 2], [x, y_c + h / 2]]
            lines.append(OCRLine(text, score, box))
            x_next = x + w + 40.0
    return lines


def one_per_row(texts: Sequence[str], **kw) -> List[OCRLine]:
    return make_lines([[t] for t in texts], **kw)


# A complete, plausible supermarket receipt (fictional).  Used by several test modules.
SUPERMARKET_ROWS = [
    ["SIÊU THỊ MINH AN"],
    ["123 Lê Lợi, Q.1, TP.HCM"],
    ["ĐT: 0901234567"],
    ["Ngày: 20/11/2026 14:30"],
    ["Số HĐ: 0012345"],
    ["Tên hàng", ("SL", 300), ("Đơn giá", 380), ("Thành tiền", 500)],
    ["Sữa tươi không đường", ("2", 300), ("15.000", 380), ("30.000", 500)],
    ["Bánh mì sandwich", ("1", 300), ("22.000", 380), ("22.000", 500)],
    ["Tạm tính", ("52.000", 500)],
    ["Giảm giá", ("2.000", 500)],
    ["Tổng cộng", ("50.000", 500)],
    ["Tiền khách đưa", ("100.000", 500)],
    ["Tiền thừa", ("50.000", 500)],
    ["Thanh toán: Tiền mặt"],
]
