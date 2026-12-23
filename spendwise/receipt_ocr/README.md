# Vietnamese Receipt OCR (v0.1, experimental)

Receipt-recognition module for a personal expense-management app. It takes a photo of a Vietnamese
receipt and returns structured JSON (merchant, date, items, totals, payment method) plus per-field
confidence and "needs review" flags. It also contains a reproducible evaluation harness (CER, WER,
field precision/recall/F1) and a leakage-safe dataset splitter.

```
image -> load -> preprocess -> PaddleOCR (det + rec, Vietnamese) -> rule-based extraction -> validation -> JSON
```

## Current status — read this first

| Item | State |
|---|---|
| Code, 175 unit tests | Done. All pass. |
| Real PaddleOCR inference | **No receipt has been OCR'd yet.** (The models do download and load on Colab. The build sandbox could not download model weights (Hugging Face, ModelScope, BOS and AI Studio were all blocked), so run it on a machine with internet access.) |
| Vietnamese support of PaddleOCR's own recognisers | **None is usable.** Checked on Colab (paddleocr 3.8.0) by reading each model's real dictionary: default `PP-OCRv6_medium_rec` misses **88 of the 134** Vietnamese letters, `latin_PP-OCRv5_mobile_rec` 90, `latin_PP-OCRv3_mobile_rec` 102 (ạ ả ấ ầ ẩ ậ ắ ặ ẹ ẻ ế ệ ỉ ị ọ ỏ ố ổ ộ ớ ờ ợ ụ ủ ứ ừ ữ ự ỳ ỵ ỷ ỹ ... are absent), so they would lose or replace accents. |
| Recommended engine: `paddle_vietocr` | **Implemented and unit-tested with stand-in back-ends; NOT yet run with the real VietOCR weights.** PaddleOCR text detection + VietOCR (pretrained Vietnamese recogniser). Its vocabulary is checked against the 134 letters when loaded: `python main.py check-env --engine paddle_vietocr --load-model`. Its accuracy on receipts is unknown. |
| Real receipt dataset | **None provided.** The directories and annotation template exist; no real receipt has been labelled. |
| **Measured OCR accuracy on real receipts** | **None. No such number exists yet.** Anything in `results/` prefixed `SYNTHETIC_` tests the code on fictional receipts with *simulated* OCR errors and says nothing about real accuracy. |

## Install

```bash
python -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python main.py check-env --compare-models              # downloads and dictionary-checks every candidate model
```

`--compare-models` loads each candidate Vietnamese recognition model (default PP-OCRv6, `PP-OCRv5` latin, `PP-OCRv3`
latin), reads its real character dictionary, prints how many of the 134 Vietnamese letters each one is missing and
ends with a `RESULT:` line recommending a `--ocr-version` value. Use the recommended model everywhere:

```bash
python main.py check-env --ocr-version PP-OCRv5 --load-model   # re-check the chosen one
python main.py extract receipt.jpg --ocr-version PP-OCRv5
python main.py evaluate --dataset real --split validation --ocr-version PP-OCRv5
```

If **no** model contains every letter, the command says so and names the missing ones. Missing letters mean lost or
wrong accents, so a Vietnamese-specific recogniser would be the next step. `evaluate` refuses (exit code 5) to measure
a model that cannot write all Vietnamese letters; `--allow-partial-model` overrides this and tags the report
`PARTIALMODEL`. `extract` only prints a warning. Every result's `meta.ocr.vietnamese_support` records the dictionary
status of the model that produced it. If the machine is offline, download the models elsewhere, copy them into
`<some folder>/official_models/<model name>/` and set `PADDLE_PDX_CACHE_HOME=<some folder>`.

### Vietnamese recogniser (recommended): PaddleOCR detection + VietOCR

Text *detection* does not depend on the language, so PaddleOCR keeps finding the text lines and **VietOCR** (a pretrained
Vietnamese line recogniser; nothing is trained) reads each one. VietOCR pins very old dependencies, so install it without them:

```bash
pip install --no-deps vietocr==0.3.13
pip install einops gdown requests tqdm pyyaml torch torchvision      # torch is large; Colab already has it
python main.py check-env --engine paddle_vietocr --load-model        # loads both, checks the vocabulary: want RESULT: SUPPORTED
python main.py extract receipt.jpg --engine paddle_vietocr
python main.py evaluate --dataset real --split validation --engine paddle_vietocr
```

VietOCR's config and weights are downloaded from `vocr.vn` on first use. Line confidence is VietOCR's mean per-character
probability, which is not on the same scale as PaddleOCR's score, so calibrate `ExtractionConfig.low_confidence_threshold` on
the validation split. Detected lines are cropped horizontally; sideways (90°) photos are not rotated by this engine.

## Use it on a receipt

```bash
python main.py extract path/to/receipt.jpg            # or a folder of images
python main.py extract receipt.jpg --preset clahe     # compare preprocessing presets
```

JSON is written to `results/predictions/<image>.json`. A bad or unreadable image never crashes the run:
you get a result with `meta.status = "error"` and `review.needs_review = true`.

Output (abridged; see `data/sample/example_output_SIMULATED.json` for a full **simulated** example):

```json
{
  "merchant_name": "NHÀ HÀNG BIỂN XANH",
  "receipt_date": "2026-09-17", "receipt_time": "19:30", "receipt_number": "B001259",
  "items": [{"item_name": "Cua rang me", "quantity": 1, "unit_price": 285000, "item_total": 285000, "confidence": 0.94}],
  "subtotal": 765000, "discount": 76000, "tax": null, "total_amount": 689000,
  "payment_method": "E-wallet", "currency": "VND",
  "raw_text": [{"text": "...", "score": 0.97, "box": [[0,0],[1,0],[1,1],[0,1]]}],
  "ocr_text": "reading-order text, one line per row",
  "confidence": {"total_amount": 0.97, "...": "..."},
  "review": {"needs_review": false, "flags": []},
  "validation": {"passed": true, "issues": [], "checks_run": ["subtotal_to_total"]},
  "meta": {"status": "ok", "processing_time_s": 0.9}
}
```

Rules the extractor follows: recognised text keeps its diacritics (accent-stripping is used only
internally for keyword matching); a field that cannot be identified is `null`; quantity is never
assumed to be 1; phone numbers, barcodes, dates, percentages and receipt IDs are filtered out of price
candidates; cash handed over (`Tiền khách đưa/trả`) and change are never taken as the total.

### Review flags

`review.flags` lists missing required fields (merchant, date, total, items), fields whose OCR
confidence is below `ExtractionConfig.low_confidence_threshold` (0.80), failed validation checks and
poor image quality (blurry, low resolution, low contrast). Validation only **reports**: it checks
quantity × unit price ≈ item total, item sum ≈ subtotal/total, subtotal − discount (+ tax) ≈ total and date
plausibility, and never changes a recognised value. SpendWise's `/scan-receipt` screen shows these flags
and lets the user edit and confirm the transaction fields before saving.

### Preprocessing presets (`config/settings.py`)

| Preset | Steps |
|---|---|
| `none` | raw image |
| `light` (default) | resize + small-angle deskew |
| `clahe` | light + contrast enhancement on luminance |
| `gray_clahe` | grayscale + gaussian denoise + CLAHE |
| `aggressive` | grayscale + NL-means + CLAHE + adaptive threshold (can erase diacritics; compare first) |

None of these defaults has been tuned on data. Compare them on the **validation** split.

## Adding real receipts (needed before any accuracy claim)

1. Put photos in `data/receipts/` (e.g. `winmart_001.jpg`). Real receipts contain personal data; they
   are git-ignored. Aim for at least 30 receipts in each of validation and test (≈ 200 total) across
   supermarkets, convenience stores, cafés/restaurants, pharmacies and retail, with a mix of good and bad
   photos (blurred, rotated, cropped, crumpled thermal paper).
2. For each photo create `data/annotations/<same name>.json` from `data/annotations/_TEMPLATE.json`.
   `ground_truth_text` (one string per printed line, with diacritics) and every value in `labels` must be
   verified by hand against the paper. Use `null` for what the receipt does not show. Set
   `merchant_group` to the merchant or template (e.g. `winmart`, `highlands`): all receipts of a group stay
   in one split, which prevents near-identical templates leaking from development into test.
3. Split (70 / 15 / 15 by merchant group; existing assignments are never moved when you add receipts, so the
   test set cannot drift):
   ```bash
   python main.py split --dataset real
   ```
4. Iterate on the **validation** split only:
   ```bash
   python main.py evaluate --dataset real --split validation --preset light
   python main.py evaluate --dataset real --split validation --preset clahe
   ```
5. When code, rules and settings are frozen, run the test split once:
   ```bash
   python main.py evaluate --dataset real --split test --final
   ```
   Without `--final` the test split is refused. Every test run is appended to
   `results/reports/test_set_access_log.jsonl`, and a repeat run prints a warning, because a test set you
   have looked at and then tuned against is no longer a clean estimate.

The OCR model is pretrained and **not trained or fine-tuned** on this data; the dataset is for
evaluation and later development only. Nothing is duplicated or augmented to inflate its size.

## Metrics

Reports go to `results/reports/` (`*_summary.json`, `*_field_metrics.csv`, `*_per_receipt.csv`) and charts to
`results/visualizations/`. Metrics are reported separately and never merged into one score.

* **CER** = (S + D + I) / characters in the reference; **WER** = (S + D + I) / words in the reference (a word
  is a whitespace-separated Vietnamese syllable). Both are reported corpus-level and as a per-receipt mean.
  Case and diacritics count as errors; only Unicode form (NFC/NFD), line breaks and repeated spaces are
  normalised.
* **Field metrics** for merchant name, date, total, discount, item name, quantity, unit price, item total:
  correct / incorrect / missing / spurious counts, precision = correct ÷ predicted, recall = correct ÷
  labelled, F1, exact-match accuracy. A wrong value counts once as incorrect (it lowers precision and
  recall). Dates are compared as ISO dates, amounts as exact numbers (`15.000đ` = `15000`, never rounded);
  merchant names are case-insensitive but diacritic-sensitive. Discount `null` and `0` both mean "no
  discount". Items are aligned one-to-one by name similarity before their fields are scored.
* **Receipt-level**: receipts evaluated / processed successfully, processing time (mean, median, min, max),
  items-list exact match, number flagged for review. A receipt that fails to process is scored as an empty
  prediction (counts against recall) instead of silently disappearing.
* Splits with fewer than 30 receipts are flagged as unreliable in every report.

## Synthetic demo (code paths only)

```bash
python scripts/make_synthetic_sample.py    # fictional receipts + SIMULATED OCR lines (not PaddleOCR)
python main.py demo                        # evaluates the validation split with the simulated OCR
```

Every file, report and chart from this path is labelled `SYNTHETIC` and carries a banner.

## Tests

```bash
python -m pytest -q        # 175 tests, ~4 s, no model weights needed
```

Covers image loading and preprocessing, Vietnamese number/date parsing, extraction rules, validation,
CER/WER with hand-computed expectations, field metrics, group-aware splitting, the test-set guard,
PaddleOCR 3.x result parsing and the dictionary check. The tests were also checked by deliberately
breaking the code (mutation check) to confirm they fail when behaviour changes.

## Project layout

```
main.py                     CLI: check-env | extract | split | evaluate | demo
config/settings.py          every tunable value (preprocess presets, OCR, extraction, validation, split)
src/image_preprocessing.py  load (EXIF-aware), resize, deskew, grayscale, denoise, CLAHE, threshold, quality flags
src/ocr_engine.py           PaddleOCR 3.x wrapper, Vietnamese dictionary check + model comparison, replay engine (tests only)
src/vietocr_engine.py       PaddleOCR detection + VietOCR recognition engine, vocabulary check
src/information_extraction.py  rows -> merchant / date / time / number / items / totals / payment (regex + rules)
src/data_validation.py      consistency checks (report only)
src/pipeline.py             ReceiptPipeline: one call, never raises, plain-JSON result
src/evaluation.py           CER, WER, field metrics, report writing
src/dataset.py              annotation checks, group-aware 70/15/15 split
src/visualization.py        charts
api/                        FastAPI service + test upload page (api/app.py, api/static/index.html)
tests/  data/  results/  scripts/
```

## API and test page (FastAPI)

`api/app.py` wraps `ReceiptPipeline` as a FastAPI service and serves a small upload page for testing.

```bash
pip install -r requirements.txt                     # inside your virtual environment
uvicorn api.app:app --reload --port 8000            # run from the project folder
```

Open <http://localhost:8000>. The models load in the background when the server starts (the first start
downloads them and can take minutes); the badge at the top right shows `ready` when you can upload. Interactive
API docs: <http://localhost:8000/docs>.

| Endpoint | What it does |
|---|---|
| `GET /` | Test page: choose / drop / paste a photo, read it, correct the fields, optionally save the example |
| `GET /api/health` | `not_loaded` / `loading` / `ready` / `error`, plus the Vietnamese-letter check of the loaded model |
| `POST /api/receipts/ocr` | multipart field `file` -> the pipeline JSON. `415` unreadable image, `413` too large, `503` engine not ready or failed to load |
| `POST /api/receipts/example` | `file`, `corrected` (JSON), `consent=true`, optional `ocr_output` -> saves under `data/corrections/<id>/` for building a labelled set. Disabled by default; enable only for local testing with `ENABLE_EXAMPLES=1` |

Settings (environment variables): `OCR_ENGINE` (`paddle_vietocr` default | `paddle`), `OCR_PRELOAD` (`0` = load on
first request), `OCR_ALLOW_PARTIAL` (`1` overrides the refusal when the model cannot write all Vietnamese
letters), `MAX_UPLOAD_MB` (10), `CORS_ORIGINS` (default `http://localhost:3000`, your Next.js dev server),
`OCR_API_KEY` (optional shared secret for POST requests), and `ENABLE_EXAMPLES` (off by default).
For installation and a local end-to-end receipt test, see [`LOCAL_SETUP.md`](LOCAL_SETUP.md).

Notes for the real app:

* The service holds one model in memory and serialises requests with a lock. Run one worker per process
  (`uvicorn` without `--workers`), and scale by running more containers.
* The values are suggestions. SpendWise shows them in an editable form and requires user confirmation; scanned
  drafts are saved by the app and do not affect balances until confirmed.
* Receipt photos are personal data. When hosting the service remotely, set the same `OCR_API_KEY` in the
  service and SpendWise. The service keeps its test page and example-writing endpoint disabled when configured
  this way; decide separately how long uploaded receipts are retained by SpendWise.
* The Next.js app proxies uploads through `/api/receipts/ocr` to avoid exposing the Python service URL to
  browser code. Set `OCR_API_URL` in the Next.js server environment if FastAPI is not at `http://127.0.0.1:8000`.
  A client-side caller can use:

```ts
const body = new FormData();
body.append("file", file);                                   // a File from <input type="file">
const res = await fetch("/api/receipts/ocr", { method: "POST", body });
if (!res.ok) throw new Error((await res.json()).detail);
const ocr = await res.json();                                // ocr.total_amount, ocr.items, ocr.review.flags ...
```

## Known limitations

* No real-data accuracy has been measured yet (see Status).
* Extraction is regex/rule-based: unusual layouts, multi-column items, item names wrapped over several
  lines, and receipts mixing languages will fail more often. Missed fields become `null` and are flagged.
* Row grouping assumes mostly upright text; the default deskew handles roughly ±10°. For photos rotated by
  90°/180° enable `OCRConfig.use_doc_orientation_classify`; test on validation before enabling document
  unwarping, which may distort digits.
* A misread digit that still adds up cannot be detected by validation (only inconsistent ones are).
* Payment-method detection covers cash, card, bank transfer and e-wallet keywords only.
* Time per receipt on CPU has not been measured with real models.

## Next steps

1. Run `check-env --engine paddle_vietocr --load-model` (Colab notebook Step 3c) and confirm `RESULT: SUPPORTED`, then scan a few
   real receipts and check the accents and amounts by eye.
2. Collect and hand-label ≥ 200 real receipts; split; evaluate on validation per preset.
3. Read the per-receipt CSV for the dominant error types (diacritics vs. digits vs. layout) and improve the
   weakest step only. Candidates: a second OCR pass on the totals region, a learned item-line parser, a
   Vietnamese-specific recogniser if the pretrained one is weak, and fine-tuning once there is enough data.
4. Run the test split once with `--final` and report it together with the dataset size.
