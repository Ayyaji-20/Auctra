function downloadProxyUrl(url: string, fileName: string) {
  const params = new URLSearchParams({ url, fileName });
  return `/api/files/download?${params.toString()}`;
}

/** Fetches via the admin BFF and triggers a same-page download. */
export async function downloadFile(url: string, fileName: string) {
  const response = await fetch(downloadProxyUrl(url, fileName));
  if (!response.ok) {
    throw new Error(`Download failed (${response.status})`);
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = fileName || "download";
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

/** Downloads each file in order, staying on the current page. */
export async function downloadAllFiles(
  files: Array<{ url: string; fileName: string }>,
) {
  for (const file of files) {
    await downloadFile(file.url, file.fileName);
  }
}
