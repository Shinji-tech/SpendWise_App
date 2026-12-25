---
title: SpendWise Receipt OCR
emoji: 🧾
colorFrom: green
colorTo: green
sdk: docker
app_port: 7860
pinned: false
---

Vietnamese receipt reader for the SpendWise app: **PP-OCRv6_small_det** finds the text lines, **VietOCR** reads them,
and a rule-based extractor turns them into merchant, date, items and total.

Open the Space page to try it: upload a receipt and see the detected layout. `GET /api/health` shows the model state
(`loading`, `ready` or `error` with the reason). Set an `OCR_API_KEY` secret to make the API private (header `x-api-key`).
