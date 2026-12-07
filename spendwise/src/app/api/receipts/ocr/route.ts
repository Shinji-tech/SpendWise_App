export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let uploadedFile: FormDataEntryValue | null;
  try {
    uploadedFile = (await request.formData()).get("file");
  } catch {
    return Response.json({ detail: "The upload could not be read." }, { status: 400 });
  }

  if (!uploadedFile || typeof uploadedFile === "string") {
    return Response.json({ detail: "Choose a receipt image to scan." }, { status: 400 });
  }

  const form = new FormData();
  form.set("file", uploadedFile, uploadedFile.name);
  const backendUrl = (process.env.OCR_API_URL ?? "http://127.0.0.1:8000").replace(/\/+$/, "");

  try {
    const response = await fetch(`${backendUrl}/api/receipts/ocr`, {
      method: "POST",
      body: form,
      cache: "no-store",
    });

    return new Response(response.body, {
      status: response.status,
      headers: {
        "content-type": response.headers.get("content-type") ?? "application/json",
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    console.error("Receipt OCR backend request failed:", error);
    return Response.json(
      { detail: "The receipt OCR service is unavailable. Start the Python API and try again." },
      { status: 503 },
    );
  }
}
