import { authHeaders, handleUnauthorized } from "./auth-token";
// Writes and uploads to the backend. Reads stay in lib/api.ts (api) and lib/use-api.ts (useApi).
import { API_URL } from "./api";

export class ApiError extends Error {
  constructor(message: string, public status: number, public body: any) {
    super(message);
    this.name = "ApiError";
  }
}

/** POST or PUT JSON as the current user. A non-2xx answer throws an ApiError carrying the server's message and body. */
export async function send<T>(method: "POST" | "PUT" | "PATCH", path: string, userId: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: { "content-type": "application/json", ...authHeaders() },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const json = await res.json().catch(() => ({}));
  handleUnauthorized(res.status);
  if (!res.ok) throw new ApiError(json.error ?? `Request failed (${res.status})`, res.status, json);
  return json as T;
}

export interface UploadedDoc {
  id: string;
  fileName: string;
  docType: string;
  status: string;
  investorId: string | null;
  accounts: string[];
  duplicate: boolean;
  comparison: { lines: number; match: number; mismatch: number; newItems: number; unknownEntities: number } | null;
  warnings: string[];
}

/** Uploads one file with real progress (fetch cannot report upload progress, XMLHttpRequest can). */
export function uploadDocument(file: File, userId: string, onProgress?: (percent: number) => void): Promise<UploadedDoc> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_URL}/api/documents`);
    for (const [k, v] of Object.entries(authHeaders())) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onerror = () => reject(new Error("Could not reach the SECUREA backend."));
    xhr.onload = () => {
      let body: any = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not json */
      }
      const doc = body.documents?.[0];
      handleUnauthorized(xhr.status);
      if (xhr.status >= 200 && xhr.status < 300 && doc && !doc.error) return resolve(doc as UploadedDoc);
      reject(new Error(doc?.error ?? body.error ?? `Upload failed (${xhr.status})`));
    };
    const form = new FormData();
    form.append("files", file, file.name);
    xhr.send(form);
  });
}
