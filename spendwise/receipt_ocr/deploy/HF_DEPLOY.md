# Put the OCR on Hugging Face (free, 16 GB RAM)

Your laptop then only runs the website, which is light. The service uses **PP-OCRv6_small_det** (finds the text lines)
and **VietOCR** (reads them). Open the Space URL in a browser to get a test page that shows the detected layout.

**If you already have a Space:** you can reuse it. Run step 4, copy over the files (step 5) and push; no need to create a new one.

1. **Account + Space.** huggingface.co -> New Space. Name `spendwise-ocr`, SDK **Docker -> Blank**, hardware **CPU basic (free)**, visibility **Public** (the API key keeps it private).
2. **Secret.** Space -> Settings -> *Variables and secrets* -> **New secret**: name `OCR_API_KEY`, value a long random string. Make one with
   `python -c "import secrets; print(secrets.token_urlsafe(32))"` and keep a copy: the website needs the same value.
3. **Token.** huggingface.co/settings/tokens -> New token -> type **Write**. You use it as the password when pushing.
4. **Stage the files** (from the `receipt_ocr` folder): `python scripts/stage_hf_space.py`. This makes a clean `hf_space` folder next to it.
5. **Push** (PowerShell, from the folder that contains `hf_space`):
   ```
   git clone https://huggingface.co/spaces/YOUR_NAME/spendwise-ocr space_repo
   Copy-Item -Recurse -Force hf_space\* space_repo\
   cd space_repo
   git add .
   git commit -m "OCR service"
   git push
   ```
   Username = your Hugging Face name, password = the Write token.
6. **Wait for the build** (about 10-20 minutes the first time). The Space page shows *Building* then *Running*.
   If it fails, open the Space -> **Logs** (Build and Container tabs) and send me the last 40 lines.
   The first start also downloads the models (a few minutes). To see what the service itself says, open
   `https://YOUR_NAME-spendwise-ocr.hf.space/api/health`: `"state": "ready"` is good; `"state": "error"` comes with an `error` text that names the problem.
   **"You've reached your cpu-basic quota limit" is a Hugging Face account limit, not a bug in the code.** If you see it, the Space cannot run on that account: use `deploy/CLOUD_RUN.md` instead.
7. **Test.** Your URL is `https://YOUR_NAME-spendwise-ocr.hf.space`. Open it in a browser, type your OCR key in the box at the top, choose a receipt and press *Read receipt*: you get the fields plus a *Detected layout* picture with coloured boxes (merchant, date, items, total).
   Or from PowerShell:
   `python scripts/try_service.py path\to\receipt.jpg --url https://YOUR_NAME-spendwise-ocr.hf.space --key YOUR_KEY --wait 300`
8. **Point the website at it.** In `spendwise/.env.local`:
   ```
   OCR_API_URL=https://YOUR_NAME-spendwise-ocr.hf.space
   OCR_API_KEY=YOUR_KEY
   ```
   Restart the website. Do the same two variables in Vercel later.

Notes
- A free Space goes to sleep after about 2 days without visitors. The first scan after that takes 1-2 minutes while it wakes up; scan again if it times out.
- Never put the key in a file you push to GitHub.

## Keeping your laptop light while developing
- Use `npm run build` then `npm start` instead of `npm run dev` (about a third of the memory).
- Use the Supabase database instead of a local PostgreSQL, and close Chrome tabs you don't need.
