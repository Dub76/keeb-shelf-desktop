// Small previews for the gallery, so scrolling does not decode the full-size originals of every card.
// A preview is made when its card comes near the visible area and kept until the app closes.

const WIDTH = 500; // twice the smallest card width, for high-density screens
const HEIGHT = 375; // 4:3 like .card img

const previews = new Map<string, string>(); // photo id to blob URL
const observers = new WeakMap<HTMLElement, IntersectionObserver>(); // one per list or dialog
let queue: Promise<void> = Promise.resolve(); // one original at a time keeps memory use low

async function makePreview(src: string, background: string): Promise<string> {
  const image = new Image();
  image.crossOrigin = "anonymous"; // the asset protocol is another origin; without this toBlob is refused
  image.src = src;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext("2d")!;
  context.fillStyle = background;
  context.fillRect(0, 0, WIDTH, HEIGHT);
  const scale = Math.max(WIDTH / image.naturalWidth, HEIGHT / image.naturalHeight);
  const [w, h] = [image.naturalWidth * scale, image.naturalHeight * scale];
  context.imageSmoothingQuality = "high";
  context.drawImage(image, (WIDTH - w) / 2, (HEIGHT - h) / 2, w, h);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) throw new Error("no preview");
  return URL.createObjectURL(blob);
}

// Fills every <img data-thumb="photo id">. If a preview cannot be made, the original is shown.
export function showPreviews(root: HTMLElement, source: (photoId: string) => Promise<string | null>) {
  observers.get(root)?.disconnect();
  const observer = new IntersectionObserver((entries, self) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const img = entry.target as HTMLImageElement;
      self.unobserve(img);
      queue = queue.then(async () => {
        const id = img.dataset.thumb!;
        if (!img.isConnected) return; // the list was drawn again in the meantime
        const src = await source(id);
        if (!src) return;
        try {
          if (!previews.has(id)) previews.set(id, await makePreview(src, getComputedStyle(img).backgroundColor));
          img.src = previews.get(id)!;
        } catch {
          img.src = src;
        }
      }).catch(() => {});
    }
  }, { rootMargin: "400px" });
  observers.set(root, observer);
  for (const img of root.querySelectorAll<HTMLImageElement>("img[data-thumb]")) {
    const ready = previews.get(img.dataset.thumb!);
    if (ready) img.src = ready;
    else observer.observe(img);
  }
}

// After a backup import the same photo id may belong to another file.
export function clearPreviews() {
  for (const url of previews.values()) URL.revokeObjectURL(url);
  previews.clear();
}
