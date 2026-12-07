"""Evaluation charts (matplotlib).

Colours: first three slots of a validated categorical palette (blue / orange / aqua;
CVD + normal-vision separation checked with the dataviz validator).  The aqua slot is
below 3:1 contrast on the light surface, so every bar carries a visible value label
and each series also has its own hatch (colour is never the only cue).
"""
from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, Optional

import matplotlib
import matplotlib.ticker  # noqa: F401

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

SURFACE, INK, INK2, GRID = "#fcfcfb", "#0b0b0b", "#52514e", "#e4e3df"
SERIES = {"precision": ("#2a78d6", ""), "recall": ("#eb6834", "//"), "f1": ("#1baf7a", "..")}
BANNER_SYNTH = "SYNTHETIC SAMPLE / SIMULATED OCR - tests the code only, NOT a measure of OCR accuracy"


def _style(ax):
    ax.set_facecolor(SURFACE)
    for s in ("top", "right", "left"):
        ax.spines[s].set_visible(False)
    ax.spines["bottom"].set_color(GRID)
    ax.tick_params(colors=INK2, length=0)
    ax.grid(axis="y", color=GRID, linewidth=0.8)
    ax.set_axisbelow(True)


def plot_field_metrics(fields: pd.DataFrame, path: Path, title: str, banner: Optional[str] = None) -> Path:
    """Grouped bars: precision / recall / F1 per field.  Undefined values are drawn as 'n/a'."""
    names = list(fields["field"])
    x = np.arange(len(names))
    bw = 0.26
    fig, ax = plt.subplots(figsize=(11, 5.2), facecolor=SURFACE)
    _style(ax)
    for k, (metric, (color, hatch)) in enumerate(SERIES.items()):
        for i, v in enumerate(fields[metric]):
            xpos = x[i] + (k - 1) * (bw + 0.02)
            if v is None or pd.isna(v):
                ax.text(xpos, 0.015, "n/a", ha="center", va="bottom", fontsize=8, color=INK2, rotation=90)
                continue
            ax.bar(xpos, v, bw, color=color, hatch=hatch, edgecolor=SURFACE, linewidth=0.8,
                   label=metric.capitalize() if i == 0 else None)
            ax.text(xpos, v + 0.012, f"{100 * v:.0f}", ha="center", va="bottom", fontsize=8, color=INK)
    ax.set_xticks(x)
    ax.set_xticklabels([n.replace("_", "\n") for n in names], color=INK, fontsize=9)
    ax.set_ylim(0, 1.2)
    ax.set_yticks(np.linspace(0, 1, 6))
    ax.set_yticklabels([f"{int(t * 100)}%" for t in np.linspace(0, 1, 6)])
    ax.set_title(title, loc="left", color=INK, fontsize=12, pad=12)
    if ax.get_legend_handles_labels()[0]:  # nothing to label when every value is undefined / all receipts failed
        ax.legend(frameon=False, ncol=3, loc="upper right", labelcolor=INK2)
    if banner:
        fig.text(0.01, 0.985, banner, color="#b3261e", fontsize=9, fontweight="bold", va="top")
    fig.tight_layout(rect=(0, 0, 1, 0.93 if banner else 1))  # reserve a header strip for the banner
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)
    return path


def plot_error_rates(per_receipt: pd.DataFrame, path: Path, title: str, banner: Optional[str] = None) -> Optional[Path]:
    """CER and WER per receipt (bars when <= 30 receipts, histograms otherwise)."""
    df = per_receipt.dropna(subset=["cer", "wer"])
    if df.empty:
        return None
    fig, ax = plt.subplots(figsize=(11, 4.6), facecolor=SURFACE)
    _style(ax)
    c_cer, c_wer = SERIES["precision"][0], SERIES["recall"][0]
    if len(df) <= 30:
        df = df.sort_values("cer").reset_index(drop=True)
        x = np.arange(len(df))
        ax.bar(x - 0.2, df["cer"], 0.38, color=c_cer, edgecolor=SURFACE, label="CER")
        ax.bar(x + 0.2, df["wer"], 0.38, color=c_wer, hatch="//", edgecolor=SURFACE, label="WER")
        top = max(float(df["cer"].max()), float(df["wer"].max()), 0.01)
        for xi, (a, b) in enumerate(zip(df["cer"], df["wer"])):
            ax.text(xi - 0.2, a + 0.015 * top, f"{100 * a:.1f}%", ha="center", va="bottom", fontsize=7, color=INK)
            ax.text(xi + 0.2, b + 0.015 * top, f"{100 * b:.1f}%", ha="center", va="bottom", fontsize=7, color=INK)
        ax.set_ylim(0, top * 1.25)
        ax.yaxis.set_major_formatter(matplotlib.ticker.PercentFormatter(1.0, decimals=1))
        ax.set_xticks(x)
        ax.set_xticklabels([i[-22:] for i in df["image_id"]], rotation=60, ha="right", fontsize=7, color=INK2)
        ax.set_ylabel("error rate (lower is better)", color=INK2)
    else:
        bins = np.linspace(0, max(df["wer"].max(), df["cer"].max(), 0.05) * 1.05, 20)
        ax.hist(df["cer"], bins=bins, color=c_cer, alpha=0.85, label="CER", edgecolor=SURFACE)
        ax.hist(df["wer"], bins=bins, color=c_wer, alpha=0.6, hatch="//", label="WER", edgecolor=SURFACE)
        ax.set_xlabel("error rate", color=INK2)
        ax.set_ylabel("receipts", color=INK2)
    ax.set_title(title, loc="left", color=INK, fontsize=12, pad=12)
    ax.legend(frameon=False, loc="upper left", labelcolor=INK2)
    if banner:
        fig.text(0.01, 0.985, banner, color="#b3261e", fontsize=9, fontweight="bold", va="top")
    fig.tight_layout(rect=(0, 0, 1, 0.92 if banner else 1))  # reserve a header strip for the banner
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)
    return path
