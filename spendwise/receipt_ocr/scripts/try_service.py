#!/usr/bin/env python
"""Sends one receipt photo to a RUNNING OCR service and prints what it read. Needs nothing but Python.

  python scripts/try_service.py path/to/receipt.jpg
  python scripts/try_service.py receipt.jpg --url http://localhost:8000 --key your-OCR_API_KEY
  python scripts/try_service.py receipt.jpg --url https://YOUR-NAME-spendwise-ocr.hf.space --key ...
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path


def call(req: urllib.request.Request, timeout: float):
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(body)
        except ValueError:
            return e.code, {"detail": body[:300]}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("image")
    ap.add_argument("--url", default="http://localhost:8000")
    ap.add_argument("--key", default="", help="the service's OCR_API_KEY, if it has one")
    ap.add_argument("--wait", type=int, default=600, help="seconds to wait for the models to load (first start downloads them)")
    ap.add_argument("--json", action="store_true", help="print the whole JSON answer")
    a = ap.parse_args()
    base = a.url.rstrip("/")
    path = Path(a.image)
    if not path.is_file():
        print(f"No such file: {path}")
        return 2

    # 1) wait until the models are loaded
    deadline = time.time() + a.wait
    while True:
        try:
            _, health = call(urllib.request.Request(base + "/api/health"), 10)
        except Exception as exc:  # noqa: BLE001
            print(f"Can't reach {base}: {exc}")
            return 1
        state = health.get("state")
        print(f"service state: {state}")
        if state == "ready":
            break
        if state == "error":
            print("The service could not load its models:", health.get("error"))
            return 1
        if time.time() > deadline:
            print("Gave up waiting for the models.")
            return 1
        time.sleep(5)
    print("Vietnamese check:", (health.get("vietnamese_support") or {}).get("status"))

    # 2) upload the photo
    boundary = uuid.uuid4().hex
    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{path.name}\"\r\n"
            f"Content-Type: {mime}\r\n\r\n").encode() + path.read_bytes() + f"\r\n--{boundary}--\r\n".encode()
    headers = {"Content-Type": f"multipart/form-data; boundary={boundary}"}
    if a.key:
        headers["x-api-key"] = a.key
    started = time.time()
    status, out = call(urllib.request.Request(base + "/api/receipts/ocr", data=body, headers=headers, method="POST"), 300)
    print(f"HTTP {status} in {time.time() - started:.1f}s")
    if status != 200:
        print(out)
        return 1
    if a.json:
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return 0
    print(f"merchant : {out.get('merchant_name')}")
    print(f"date     : {out.get('receipt_date')} {out.get('receipt_time') or ''}")
    print(f"total    : {out.get('total_amount')}  (subtotal {out.get('subtotal')}, discount {out.get('discount')}, tax {out.get('tax')})")
    print(f"payment  : {out.get('payment_method')}")
    for it in out.get("items") or []:
        print(f"  - {it.get('item_name')}  x{it.get('quantity')}  {it.get('unit_price')}  = {it.get('item_total')}")
    rv = out.get("review") or {}
    print(f"needs review: {rv.get('needs_review')}  flags: {[f.get('message', f) if isinstance(f, dict) else f for f in rv.get('flags', [])]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
