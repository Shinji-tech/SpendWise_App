/** Small fetch wrapper for the SpendWise API. Cookies are sent automatically (same origin). */

export class ApiClientError extends Error {
  constructor(
    message: string,
    public status: number,
    public fields?: Record<string, string>,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

type Options = {
  method?: string;
  /** JSON body */
  body?: unknown;
  /** multipart body (file uploads); don't set Content-Type, the browser adds the boundary */
  form?: FormData;
  /** On 401, send the visitor to /login. Turn off for the login/register calls themselves. */
  redirectOn401?: boolean;
};

export async function api<T = unknown>(path: string, opts: Options = {}): Promise<T> {
  const { method = opts.body || opts.form ? "POST" : "GET", body, form, redirectOn401 = true } = opts;

  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
  } catch {
    throw new ApiClientError("Can't reach the server. Check your connection and try again.", 0);
  }

  let data: { error?: string; fields?: Record<string, string> } & Record<string, unknown> = {};
  try {
    data = await res.json();
  } catch {
    /* empty or non-JSON body */
  }

  if (!res.ok) {
    if (res.status === 401 && redirectOn401 && typeof window !== "undefined") {
      window.location.href = "/login"; // session expired or signed out in another tab
    }
    throw new ApiClientError(data.error ?? "Something went wrong. Please try again.", res.status, data.fields);
  }
  return data as T;
}
