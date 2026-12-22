/*
 * Sends a file straight to storage. A big file on a slow line may take as long as it needs, but one
 * that stops moving is given up on, so it never holds up what waits behind it.
 */

/** How long an upload may send nothing, or wait for storage's answer, before it's given up on. */
export const STALL_MS = 45_000;

/** Storage didn't take a file: it said no (its `status`), or nothing moved or the line broke (0). */
export class UploadError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(status ? `Storage said no to a file (${status}).` : 'A file stopped on its way to storage.');
    this.status = status;
  }
}

export function putFile(url: string, headers: Record<string, string>, body: Blob): Promise<void> {
  return new Promise((done, fail) => {
    // fetch can't say how far an upload is.
    const xhr = new XMLHttpRequest();
    let stall = 0;
    const moving = () => {
      window.clearTimeout(stall);
      stall = window.setTimeout(() => xhr.abort(), STALL_MS);
    };
    const failed = (status: number) => {
      window.clearTimeout(stall);
      fail(new UploadError(status));
    };
    xhr.open('PUT', url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = moving;
    xhr.upload.onload = moving;
    xhr.onerror = () => failed(0);
    xhr.onabort = () => failed(0);
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        failed(xhr.status);
        return;
      }
      window.clearTimeout(stall);
      done();
    };
    moving();
    xhr.send(body);
  });
}
