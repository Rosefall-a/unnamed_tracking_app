// The server runs on UTC, so in the evening its "today" is already your
// tomorrow. Every change sent to /api carries the date on this device, and
// the server uses it for anything it dates on its own (automatic start and
// finish dates). Reads are left alone.
import { toLocalDateInput } from "./dates";

export const LOCAL_DATE_HEADER = "X-Local-Date";

function isApiWrite(url: string, method: string): boolean {
  const path = url.startsWith("http") ? new URL(url).pathname : url;
  return path.startsWith("/api/") && method.toUpperCase() !== "GET";
}

export function installLocalDateHeader(): void {
  const real = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const method =
      init?.method ?? (input instanceof Request ? input.method : "GET");
    if (!isApiWrite(url, method)) return real(input, init);
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    if (!headers.has(LOCAL_DATE_HEADER))
      headers.set(LOCAL_DATE_HEADER, toLocalDateInput(new Date()));
    return real(input, { ...init, headers });
  };
}
