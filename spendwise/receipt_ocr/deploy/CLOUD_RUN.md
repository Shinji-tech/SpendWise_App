# Run the OCR on Google Cloud Run (when Hugging Face won't run a free Docker Space)

Cloud Run runs the same Dockerfile. You pay nothing at thesis-demo traffic (Google's monthly free allowance is
2 million requests, 180,000 vCPU-seconds and 360,000 GiB-seconds), but a billing account with a card is required
to switch it on. Everything below is done in the browser, in **Cloud Shell**, so you install nothing.

## 1. One-time setup
1. Go to console.cloud.google.com and sign in. Create a project (top bar -> *New project*), e.g. `spendwise`.
2. *Billing* -> link a billing account (card). Then *Billing -> Budgets & alerts* -> create a budget of **$5** with an
   email alert, so a mistake can never surprise you.
3. Click the **Cloud Shell** icon (`>_`, top right). A terminal opens at the bottom.

## 2. Get the files
First put the newest OCR files (Dockerfile, `api/app.py`, `src/information_extraction.py`) into your Hugging Face Space
repo the way you did before (the repo is only used as storage, it doesn't have to be running). Then, in Cloud Shell:

```bash
git clone https://huggingface.co/spaces/Shin056/Spendwise-ocr ocr
cd ocr
echo ".git" > .dockerignore
```

## 3. Deploy
```bash
gcloud config set project YOUR_PROJECT_ID
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com

KEY=$(python3 -c "import secrets; print(secrets.token_urlsafe(32))")
echo "Your OCR_API_KEY (copy it now): $KEY"

gcloud run deploy spendwise-ocr --source . --region asia-northeast1 \
  --memory 4Gi --cpu 2 --cpu-boost --concurrency 1 --max-instances 1 --timeout 300 \
  --allow-unauthenticated --set-env-vars OCR_API_KEY=$KEY
```
- Answer **Y** if it asks to create an Artifact Registry repository or to enable an API.
- The first build takes 10-15 minutes (it installs PyTorch and downloads the models into the image). In the build log,
  look for the line `models ready`.
- It ends with `Service URL: https://spendwise-ocr-xxxxx-an.a.run.app`. That is your `OCR_API_URL`.
- `--allow-unauthenticated` only means "reachable from the internet"; every scan still needs the key.
- `--max-instances 1` caps the cost: it can never run more than one copy.

## 4. Test
Open `YOUR_URL/api/health?wait=60`. The first time it wakes the service and waits for the models:
`"state":"ready"` is what you want (if it says `loading`, refresh once).

## 5. Connect the website
In `spendwise/.env.local`:
```
OCR_API_URL=https://spendwise-ocr-xxxxx-an.a.run.app
OCR_API_KEY=the key you copied
```
Restart the website. Use the same two values in Vercel later.

## Good to know
- With no traffic the service scales to zero (that's what keeps it free). The first scan after a quiet spell waits
  about a minute while the models load; the website waits for it. Before a demo, open `YOUR_URL/api/health?wait=60`
  once to warm it up.
- To change the key: `gcloud run services update spendwise-ocr --region asia-northeast1 --update-env-vars OCR_API_KEY=NEW`.
- To update the code: push the new files to the repo, `git pull` in Cloud Shell, run the same `gcloud run deploy` line
  again (leave out `--set-env-vars` to keep the current key).
- To stop it completely: `gcloud run services delete spendwise-ocr --region asia-northeast1`.
