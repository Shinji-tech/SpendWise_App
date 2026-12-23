# Run the receipt reader locally

The OCR service runs separately from SpendWise. It uses pretrained PaddleOCR and VietOCR models; the first
model download can take several minutes and requires internet access. Real-receipt accuracy has not yet been
measured, so check the extracted fields before confirming a transaction.

## 1. Install the OCR dependencies

Use Python 3.11 (Python 3.10–3.13 are supported). In PowerShell, from the `receipt_ocr` folder:

```powershell
python -m venv .venv
.venv\Scripts\activate
python -m pip install --upgrade pip
pip install -r requirements.txt
pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
pip install --no-deps vietocr==0.3.13
pip install einops gdown requests tqdm pyyaml
```

These OCR libraries and model weights are large and are separate from SpendWise's Node dependencies.

## 2. Verify and download the models

```powershell
python main.py check-env --engine paddle_vietocr --load-model
```

Continue when model loading succeeds and the Vietnamese support check reports `supported`. If a model
download fails, try a network that permits access to the model hosts. Do not switch to the plain `paddle`
engine for Vietnamese receipts unless you have checked its Vietnamese character support.

## 3. Start the API

From the same `receipt_ocr` folder, in the activated environment:

```powershell
uvicorn api.app:app --port 8000
```

The service loads its models in the background. Check `http://localhost:8000/api/health`; wait until
`state` is `ready`.

## 4. Try an actual receipt image

In another PowerShell window, from `receipt_ocr`:

```powershell
python scripts/try_service.py "C:\path\to\your-receipt.jpg"
```

The helper waits for the model, submits the image to the running OCR API, and prints the extracted merchant,
date, total, items, and review flags. Add `--json` to print the full response.

## 5. Connect SpendWise

In the SpendWise folder, copy `.env.example` to `.env.local` if you have not already. The local defaults are:

```dotenv
OCR_API_URL=http://localhost:8000
OCR_TIMEOUT_MS=120000
```

Start SpendWise in a separate terminal with `npm run dev`, sign in, and open **Scan receipt**. Upload a real
image; the scan should create a draft for review. The fake server (`npm run ocr:fake`) is only for UI/API
tests and always returns a fixed sample.

## Remote OCR service

If the OCR API is reachable over the internet, set a long random `OCR_API_KEY` in both the OCR service
environment and SpendWise's server-side `.env.local`. Never expose the key with a `NEXT_PUBLIC_` prefix.
The health endpoint remains public so SpendWise can show whether the models are ready; OCR requests require
the shared key. The correction-example endpoint is disabled unless `ENABLE_EXAMPLES=1`.
