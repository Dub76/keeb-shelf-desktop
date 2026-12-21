// Image addresses that came with an import (cover and further images). They are only opened on request.

type Item = Record<string, any>;

export function externalImages(item: Item): string[] {
  return [...new Set<string>([item.coverUrl, ...(item.externalImageUrls ?? [])].filter((u) => typeof u === "string" && u))];
}

export function hostOf(url: string): string {
  try { return new URL(url).host || url; } catch { return url; }
}

export function fileNameOf(url: string): string {
  try { return decodeURIComponent(new URL(url).pathname.split("/").pop()!) || hostOf(url); } catch { return hostOf(url); }
}

// Keeps only the addresses that could not be loaded.
export function keepExternalImages(item: Item, failed: string[]) {
  if ("coverUrl" in item && !failed.includes(item.coverUrl)) item.coverUrl = "";
  if (item.externalImageUrls) item.externalImageUrls = item.externalImageUrls.filter((u: string) => failed.includes(u));
}
