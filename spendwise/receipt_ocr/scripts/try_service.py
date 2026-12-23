#!/usr/bin/env python
"""Send one receipt image to a running OCR service and print the extracted fields.

  python scripts/try_service.py path/to/receipt.jpg
  python scripts/try_service.py receipt.jpg --url http://localhost:8000 --key your-OCR_API_KEY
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
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return response.status, json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", "replace")
        try:
            return error.code, json.loads(body)
        except ValueError:
            return error.code, {"detail": body[:300]}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("image")
    parser.add_argument("--url", default="http://localhost:8000")
    parser.add_argument("--key", default="", help="the service's OCR_API_KEY, if configured")
    parser.add_argument("--wait", type=int, default=600, help="seconds to wait for model loading")
    parser.add_argument("--json", action="store_true", help="print the complete OCR response")
    args = parser.parse_args()

    base = args.url.rstrip("/")
    image = Path(args.image)
    if not image.is_file():
        print(f"No such image: {image}")
        return 2

    deadline = time.time() + args.wait
    while True:
        try:
            _, health = call(urllib.request.Request(base + "/api/health"), 10)
        except Exception as error:
            print(f"Can't reach {base}: {error}")
            return 1
        state = health.get("state")
        print(f"Service state: {state}")
        if state == "ready":
            break
        if state == "error":
            print("The OCR service could not load its models:", health.get("error"))
            return 1
        if time.time() > deadline:
            print("Timed out waiting for the OCR models.")
            return 1
        time.sleep(5)

    boundary = uuid.uuid4().hex
    mime = mimetypes.guess_type(image.name)[0] or "application/octet-stream"
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{image.name}"\r\n'
        f"Content-Type: {mime}\r\n\r\n"
    ).encode() + image.read_bytes() + f"\r\n--{boundary}--\r\n".encode()
    headers = {"Content-Type": f"multipart/form-data; boundary={boundary}"}
    if args.key:
        headers["x-api-key"] = args.key

    started = time.time()
    status, result = call(
        urllib.request.Request(base + "/api/receipts/ocr", data=body, headers=headers, method="POST"),
        300,
    )
    print(f"HTTP {status} in {time.time() - started:.1f}s")
    if status != 200:
        print(result)
        return 1
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0

    print(f"Merchant : {result.get('merchant_name')}")
    print(f"Date     : {result.get('receipt_date')} {result.get('receipt_time') or ''}")
    print(f"Total    : {result.get('total_amount')}")
    print(f"Payment  : {result.get('payment_method')}")
    for item in result.get("items") or []:
        print(f"  - {item.get('item_name')} x{item.get('quantity')} = {item.get('item_total')}")
    review = result.get("review") or {}
    print(f"Needs review: {review.get('needs_review')}  flags: {review.get('flags', [])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
