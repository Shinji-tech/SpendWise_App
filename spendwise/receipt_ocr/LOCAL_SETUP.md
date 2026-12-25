# Running the receipt reader on your own computer (Step 1)

Do this **before** putting anything online: if it doesn't read receipts well on your computer it won't online either.
Everything below is for Windows PowerShell; on macOS/Linux use `python3` and `source .venv/bin/activate`.

## 1. Install (once, about 15 minutes, ~3 GB of downloads)

Use **Python 3.11** (3.10 to 3.13 work, 3.11 gives the fewest surprises). From the `receipt_ocr` folder:

```powershell
python -m venv .venv
.venv\Scripts\activate
python -m pip install --upgrade pip
pip install -r requirements.txt
pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
pip install --no-deps vietocr==0.3.13
pip install einops gdown requests tqdm pyyaml
```

## 2. Check the models (downloads them the first time, needs internet)

```powershell
python main.py check-env --load-model
```

You want to see `"status": "supported"` for Vietnamese and `PaddleOCR pipeline loaded OK`.
(With the default `paddle_vietocr` engine the Vietnamese letters are read by VietOCR, which downloads `vgg_transformer.pth` from vocr.vn on first use. If a download is blocked by your network, try another network or a phone hotspot.)

## 3. Start the service

```powershell
uvicorn api.app:app --port 8000
```

The first start loads the models in the background (1 to 3 minutes). Open http://localhost:8000 : a test page where you can drop a receipt photo and see exactly what the reader found. `http://localhost:8000/api/health` says `"state": "ready"` when it is loaded.

## 4. Try a real receipt from the command line

```powershell
python scripts/try_service.py C:\path\to\receipt.jpg
```

It waits for the models, uploads the photo, and prints merchant, date, total, items and the "needs review" flags. Add `--json` to see everything.

## 5. Connect SpendWise

In the SpendWise folder's `.env.local`:

```
OCR_API_URL=http://localhost:8000
```

Start SpendWise (`npm run dev`), open **Scan receipt**: the status line should say the reader is ready.

## If something goes wrong

| Symptom | Fix |
| --- | --- |
| `state: error` mentioning "REFUSED ... Vietnamese letters" | You are on the plain `paddle` engine. Use the default (`OCR_ENGINE=paddle_vietocr`) after installing VietOCR as above. |
| Download errors for models (huggingface, bcebos, vocr.vn) | Your network blocks them; use another network, then the models are cached on disk and work offline. |
| `No module named paddle` / `torch` | The virtual environment isn't active (`.venv\Scripts\activate`) or step 1 stopped halfway. |
| Very slow (over a minute per receipt) | Normal on weak CPUs for the first receipt; later ones are faster. A GPU or a faster machine helps; nothing else needs to change. |
| Accents missing in names | Run `python main.py check-env --load-model` and read the Vietnamese report. |

## Tests (no models needed)

```powershell
pip install pytest httpx
python -m pytest -q
```
