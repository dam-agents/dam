export function openDownload(url: string, filename: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

export function downloadBlob(
  blob: Blob,
  filename: string,
  revokeDelayMs = 0,
): void {
  const url = URL.createObjectURL(blob);
  openDownload(url, filename);
  setTimeout(() => URL.revokeObjectURL(url), revokeDelayMs);
}
