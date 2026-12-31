import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { join } from "@tauri-apps/api/path";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { Menu } from "@tauri-apps/api/menu";
import { ask, message, open, save } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { duplicateItem, KINDS, KIND_ORDER, newItem, priceKey, SECTIONS, type Field, type Kind } from "./fields.ts";
import { statistics, type Bucket } from "./stats.ts";
import { csvFileName, exportCsv, previewCsv, type Preview, type RowIssue } from "./csv.ts";
import { applyBulk, BULK_FIELDS } from "./bulk.ts";
import { hiddenValues, hideValue, unhideEntered } from "./lists.ts";
import { buildReport, details, kitPricesText, printHtml, reportFileName, statusLabel, xlsxEntries } from "./report.ts";
import { availableSwitches, clearImportWarnings, keepKitPrices, movePhotoOnto, normalize, parseDate, parsePrice, type Manifest } from "./relations.ts";
import { repair } from "./repair.ts";
import { emptyQuery, FILTERS, filterValues, activeFilters, query, sorts, type Query, type Sort } from "./query.ts";
import { dateTime, language, locale, money, setLanguage, shortDate, t, translateError } from "./i18n.ts";

function errText(e: unknown): string {
  return translateError(e instanceof Error ? e.message : String(e));
}
import { externalImages, fileNameOf, hostOf, keepExternalImages } from "./external.ts";
import { clearPreviews, showPreviews } from "./thumbs.ts";
import { checkDue, checkForUpdate, type Update } from "./update.ts";

type Item = Record<string, any>;
// One step of undo like the macOS app: deletion, bulk edit or CSV import. Any later save drops it.
// Photo files of a deleted entry stay on disk until then (startup prunes leftovers).
interface Undo { done: string; undone: string; previous: Manifest; photos: Item[] }

const state = {
  manifest: null as Manifest | null,
  loadError: "",
  edits: 0, // counts changes to the draft, to notice typing while a save runs
  repaired: false, // loaded values differ from the stored file
  kind: "boards" as Kind,
  page: "inventory" as "inventory" | "gallery" | "stats",
  search: "",
  // Filters and sort order per kind, kept while the app runs (like the macOS overview).
  queries: {} as Partial<Record<Kind, Query>>,
  draft: null as Item | null,
  isNew: false,
  // Source of an unsaved duplicate; its photos are copied when the copy is saved.
  copyOf: null as Item | null,
  dirty: false,
  rawPrice: "",
  // Kit lines and prices as typed; stored as numbers under the kit names when saved.
  rawKits: [] as string[],
  rawKitPrices: {} as Record<string, string>,
  rawDate: "",
  // Switches installed on the board being edited, as on the Mac; stored on the switch sets when saved.
  boardSwitches: [] as { switchId: string; quantity: number }[],
  busy: false,
  undo: null as Undo | null,
  notice: "",
  // Multi-selection for bulk edit (two or more ids); anchor is the last clicked row for Shift ranges.
  selection: [] as string[],
  anchor: "",
  bulk: { enabled: new Set<string>(), values: {} as Record<string, string> },
  photosDir: "",
  backup: { entries: [] as { createdAt: number; path: string }[], automatic: true, dir: "", error: null as string | null, mirror: null as string | null, mirrorError: null as string | null, dataFolder: "", local: true },
  version: "",
  update: null as Update | null,
  updating: false,
  checking: false,
};
const LAST_CHECK_KEY = "keyboardManager.updates.lastCheck";

const app = document.getElementById("app")!;

function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function items(kind: Kind = state.kind): Item[] {
  return (state.manifest?.[kind] as Item[] | undefined) ?? [];
}

function itemName(kind: Kind, id: string | undefined): string {
  return items(kind).find((i) => i.id === id)?.name ?? "";
}

function photoPath(photo: Item): Promise<string> {
  return join(state.photosDir, `${photo.id}.${photo.file?.split(".").pop()}`);
}

async function photoURL(photo: Item): Promise<string> {
  return convertFileSrc(await photoPath(photo));
}

const photosById = () => new Map<string, Item>(state.manifest!.photos.map((p) => [p.id, p]));

// For many items pass one map, building it takes as long as the list of all photos.
function photosOf(item: Item, byId = photosById()): Item[] {
  return (item.photoIds ?? []).map((id: string) => byId.get(id)).filter(Boolean);
}

// ---------- loading and saving ----------

async function load() {
  try {
    state.photosDir = await invoke<string>("photos_dir");
    state.backup = await invoke("backup_status");
    state.version ||= await getVersion();
    const loaded = await invoke<Manifest>("load");
    setLanguage(loaded.meta?.language);
    const stored = JSON.stringify(loaded);
    repair(loaded);
    state.repaired = JSON.stringify(loaded) !== stored;
    state.manifest = normalize(loaded);
    clearPreviews();
    // A reload (backup import) replaces everything; held photo files went with the old data.
    state.undo = null;
    state.notice = "";
    state.loadError = "";
  } catch (e) {
    // Never fall back to an empty collection: saving it would overwrite the real data.
    state.manifest = null;
    state.loadError = String(e);
  }
  // Together with the new data, so the page never shows an editor without its entry.
  state.selection = [];
  state.draft = null;
  state.dirty = false;
  render();
}

// Message of the "save" command when another computer saved into the shared data folder.
const CHANGED_ELSEWHERE = "Die Sammlung wurde inzwischen auf einem anderen Computer geändert.";

async function reloadChanged() {
  const reload = await ask(t("Die Sammlung wurde inzwischen auf einem anderen Computer geändert. Deine letzte Änderung ist nicht gespeichert. Beim Neuladen geht sie verloren."), { title: "Keeb Shelf", kind: "warning", okLabel: t("Neu laden"), cancelLabel: t("Abbrechen") });
  if (!reload) return;
  await load();
}

async function persist(next: Manifest, undo?: Omit<Undo, "previous" | "photos"> & { photos?: Item[] }): Promise<boolean> {
  state.busy = true;
  try {
    normalize(next);
    await invoke("save", { manifest: next });
    state.repaired = false;
    const old = state.undo;
    state.undo = undo ? { ...undo, photos: undo.photos ?? [], previous: state.manifest! } : null;
    state.notice = undo?.done ?? "";
    state.manifest = next;
    // Files go only after the manifest no longer points at them.
    for (const p of old?.photos ?? []) await invoke("remove_photo_file", { record: p }).catch(() => {});
    return true;
  } catch (e) {
    if (String(e) === CHANGED_ELSEWHERE) await reloadChanged();
    else await message(t("Speichern fehlgeschlagen: {0}", errText(e)), { title: "Keeb Shelf", kind: "error" });
    return false;
  } finally {
    state.busy = false;
  }
}

async function confirmDiscard(): Promise<boolean> {
  if (!state.dirty) return true;
  return ask(t("Ungespeicherte Änderungen verwerfen?"), { title: "Keeb Shelf", kind: "warning", okLabel: t("Verwerfen"), cancelLabel: t("Abbrechen") });
}

const hasDate = (kind: Kind) => KINDS[kind].fields.some((f) => f.key === "purchaseDate");

function validate(draft: Item): string | null {
  if (!String(draft.name ?? "").trim()) return t("Name ist ein Pflichtfeld.");
  for (const f of KINDS[state.kind].fields) {
    const v = draft[f.key];
    if (f.type === "url" && v && !/^https:\/\/[^\s]+$/i.test(v)) return t("{0}: nur HTTPS-Adressen.", t(f.label));
    if (f.type === "int" && v !== undefined && (!Number.isInteger(v) || v < 0)) return t("{0}: ganze Zahl ab 0.", t(f.label));
  }
  if (priceKey(state.kind) && state.rawPrice.trim() && parsePrice(state.rawPrice) === undefined) return t("Preis ist keine gültige Zahl.");
  if (state.kind === "keycapSets") {
    const bad = (draft.kits ?? []).find((k: string) => state.rawKitPrices[k]?.trim() && parsePrice(state.rawKitPrices[k]) === undefined);
    if (bad !== undefined) return t("Preis für {0} ist keine gültige Zahl.", bad);
  }
  if (hasDate(state.kind) && state.rawDate.trim() && parseDate(state.rawDate) === undefined) return t("Kaufdatum bitte als TT.MM.JJJJ.");
  return null;
}

async function saveDraft() {
  const draft = state.draft!;
  const kind = state.kind; // stays the same if another section opens meanwhile
  const edits = state.edits;
  const price = priceKey(kind);
  if (price) setOrDelete(draft, price, state.rawPrice.trim() ? parsePrice(state.rawPrice) : undefined);
  if (kind === "keycapSets") {
    const prices = (draft.kits ?? []).map((k: string) => [k, parsePrice(state.rawKitPrices[k] ?? "")]).filter(([, p]: [string, number | undefined]) => p !== undefined);
    setOrDelete(draft, "kitPrices", prices.length ? Object.fromEntries(prices) : undefined);
  }
  if (hasDate(kind)) {
    setOrDelete(draft, "purchaseDate", state.rawDate.trim() ? parseDate(state.rawDate) : undefined);
  }
  const problem = validate(draft);
  if (problem) return message(problem, { title: "Keeb Shelf", kind: "warning" });
  draft.name = draft.name.trim();
  draft.updatedAt = Date.now();
  const next: Manifest = structuredClone(state.manifest!);
  if (state.isNew && state.copyOf) {
    state.busy = true; // no second save while the photos are copied
    try { await copyPhotos(state.copyOf, draft, next, kind); } finally { state.busy = false; }
  }
  next[kind] ??= [];
  const list = next[kind] as Item[];
  const index = list.findIndex((i) => i.id === draft.id);
  if (index >= 0) list[index] = structuredClone(draft);
  else list.push(structuredClone(draft));
  if (kind === "boards") {
    for (const s of next.switchSets) {
      const kept = (s.installations ?? []).filter((i: Item) => i.boardId !== draft.id);
      const here = state.boardSwitches.find((b) => b.switchId === s.id);
      s.installations = here?.quantity ? [...kept, { boardId: draft.id, quantity: here.quantity }] : kept;
    }
  }
  if (await persist(unhideEntered(state.manifest!, next)) && state.draft === draft) { // not if another entry was opened meanwhile
    state.isNew = false;
    state.copyOf = null;
    // Text typed while the save ran is not in it yet: keep the draft and leave it unsaved.
    if (state.edits === edits) {
      state.draft = structuredClone((next[kind] as Item[]).find((i) => i.id === draft.id)!);
      state.dirty = false;
    }
  }
  render();
}

// Copies the photo files of the source onto the duplicate. A file that fails is reported and skipped;
// files of a save that then fails are removed by prune_orphan_photos at the next start.
async function copyPhotos(source: Item, draft: Item, next: Manifest, kind: Kind) {
  draft.photoIds = [];
  delete draft.mainPhotoId;
  for (const p of photosOf(source)) {
    try {
      const rec = await invoke<Item>("add_photo", { path: await photoPath(p), ownerType: KINDS[kind].ownerType, ownerId: draft.id });
      for (const k of ["name", "width", "height"]) if (p[k] !== undefined) rec[k] = p[k];
      next.photos.push(rec);
      draft.photoIds.push(rec.id);
      if (p.id === source.mainPhotoId) draft.mainPhotoId = rec.id;
    } catch (e) {
      await message(`${p.name ?? p.id}: ${errText(e)}`, { title: t("Foto nicht übernommen"), kind: "error" });
    }
  }
  if (!draft.mainPhotoId && draft.photoIds.length) draft.mainPhotoId = draft.photoIds[0];
}

async function duplicateDraft() {
  if (state.draft && !state.isNew && state.selection.length < 2) await duplicateEntry(state.draft.id);
}

async function duplicateEntry(id: string) {
  if (!(await confirmDiscard())) return;
  const saved = items().find((i) => i.id === id);
  if (!saved) return;
  openItem(duplicateItem(saved, t("{0} (Kopie)", String(saved.name ?? "").trim())), true);
  state.copyOf = saved;
  render();
}

// Deletes a saved entry: the open one or one from the context menu or detail view.
async function deleteEntry(draft: Item): Promise<boolean> {
  const kind = state.kind;
  const label = draft.name || t(KINDS[kind].singular);
  if (!(await ask(t("„{0}“ löschen? Rückgängig machen geht bis zur nächsten Änderung.", label), { title: "Keeb Shelf", kind: "warning", okLabel: t("Löschen"), cancelLabel: t("Abbrechen") }))) return false;
  const next: Manifest = structuredClone(state.manifest!);
  next[kind] = (next[kind] as Item[]).filter((i) => i.id !== draft.id);
  const removedPhotos = state.manifest!.photos.filter((p) => (draft.photoIds ?? []).includes(p.id));
  if (kind === "boards") {
    for (const s of next.switchSets) s.installations = (s.installations ?? []).filter((i: Item) => i.boardId !== draft.id);
  }
  const deleted = await persist(next, { done: t("„{0}“ wurde gelöscht.", label), undone: t("„{0}“ wurde wiederhergestellt.", label), photos: removedPhotos });
  if (deleted && state.draft?.id === draft.id) {
    state.draft = null;
    state.dirty = false;
  }
  if (deleted) state.selection = [];
  render();
  return deleted;
}

// ---------- photos ----------

// One image to add: a file (dialog, drag & drop) or bytes from the clipboard.
interface PhotoSource { label: string; add: (ownerType: string, ownerId: string) => Promise<Item> }

const fromPath = (path: string): PhotoSource => ({ label: path, add: (ownerType, ownerId) => invoke<Item>("add_photo", { path, ownerType, ownerId }) });

const fromFile = (file: File): PhotoSource => ({
  label: file.name || t("Zwischenablage"),
  add: async (ownerType, ownerId) => invoke<Item>("add_photo_data", new Uint8Array(await file.arrayBuffer()), {
    // Header values must be ASCII; the name is only a label.
    headers: { "x-name": (file.name || "clipboard.png").replace(/[^\x20-\x7E]/g, "_"), "x-owner-type": ownerType, "x-owner-id": ownerId },
  }),
});

const fromUrl = (url: string): PhotoSource => ({
  label: `${fileNameOf(url)} (${hostOf(url)})`,
  add: (ownerType, ownerId) => invoke<Item>("add_photo_url", { url, name: fileNameOf(url), ownerType, ownerId }),
});

// Adds photos to a saved entry of the current kind (the open one or one dropped onto in the list).
// "finish" changes the entry in the same save; it gets the sources that failed.
async function addPhotosTo(ownerId: string, sources: PhotoSource[], finish?: (item: Item, failed: PhotoSource[]) => void) {
  if (!sources.length || state.busy) return;
  if (state.isNew && state.draft?.id === ownerId) return message(t("Bitte zuerst speichern, dann Fotos hinzufügen."), { title: "Keeb Shelf" });
  if (!items().some((i) => i.id === ownerId)) return;
  const kind = state.kind; // stays the same if another section opens meanwhile
  const next: Manifest = structuredClone(state.manifest!);
  const failed: PhotoSource[] = [];
  const errors: string[] = [];
  // Photos are converted off the main thread; nothing else may save until they are in the manifest.
  state.busy = true;
  document.body.classList.add("working");
  try {
    for (const source of sources) {
      try {
        next.photos.push(await source.add(KINDS[kind].ownerType, ownerId));
      } catch (e) {
        failed.push(source);
        errors.push(`${source.label}: ${errText(e)}`);
      }
    }
  } finally {
    state.busy = false;
    document.body.classList.remove("working");
  }
  const added = sources.length - failed.length;
  if (added) finish?.((next[kind] as Item[]).find((i) => i.id === ownerId)!, failed);
  if (added && (await persist(next))) {
    syncDraftPhotos();
    state.notice = t("{0} Foto(s) zu „{1}“ hinzugefügt.", added, itemName(kind, ownerId));
  }
  render();
  if (errors.length) await message(errors.join("\n"), { title: t("Foto nicht übernommen"), kind: "error" });
}

// Loads the images whose addresses came with an import. Addresses that fail stay with the entry.
async function loadExternalImages() {
  if (state.isNew) return message(t("Bitte zuerst speichern, dann Fotos hinzufügen."), { title: "Keeb Shelf" });
  const id = state.draft!.id;
  const urls = externalImages(state.draft!);
  const hosts = [...new Set(urls.map(hostOf))].sort().join(", ");
  if (!(await ask(t("Keeb Shelf verbindet sich einmalig mit: {0}\n\nDie Bilder werden lokal gespeichert, ihre Adressen danach aus dem Eintrag entfernt.", hosts), { title: t("Externe Importbilder laden?"), okLabel: t("Laden"), cancelLabel: t("Abbrechen") }))) return;
  const sources = new Map(urls.map((url) => [fromUrl(url), url]));
  state.notice = t("Importbilder werden geladen …");
  render();
  state.notice = "";
  await addPhotosTo(id, [...sources.keys()], (item, failed) => keepExternalImages(item, failed.map((s) => sources.get(s)!)));
}

async function addPhotos() {
  if (state.isNew) return message(t("Bitte zuerst speichern, dann Fotos hinzufügen."), { title: "Keeb Shelf" });
  const id = state.draft!.id; // another entry may be open once the dialog closes
  const picked = await open({ multiple: true, filters: [{ name: t("Bilder"), extensions: ["jpg", "jpeg", "png", "webp", "gif", "heic", "heif"] }] });
  const paths = picked === null ? [] : Array.isArray(picked) ? picked : [picked];
  return addPhotosTo(id, paths.map(fromPath));
}

// Drop target under a point: a row of the list, a gallery card, or the editor of the open entry.
function dropTarget(el: Element | null): { el: HTMLElement; id: string } | null {
  if (!el) return null;
  const row = el.closest<HTMLElement>("#items [data-id]");
  if (row) return { el: row, id: row.dataset.id! };
  const editor = el.closest<HTMLElement>(".editor");
  if (editor && state.draft && state.selection.length < 2) return { el: editor, id: state.draft.id };
  return null;
}

function markDrop(el: HTMLElement | null) {
  for (const old of app.querySelectorAll(".drop-target")) if (old !== el) old.classList.remove("drop-target");
  el?.classList.add("drop-target");
}

async function setBackupMirror(choose: boolean) {
  const path = choose ? await open({ directory: true, title: t("Zweiter Speicherort für Backups") }) : null;
  if (choose && !path) return;
  try {
    state.backup = await invoke("set_backup_mirror", { path });
  } catch (e) {
    await message(errText(e), { title: "Keeb Shelf", kind: "error" });
  }
  render();
  renderBackups();
}

async function removePhoto(id: string) {
  if (!(await ask(t("Foto entfernen?"), { title: "Keeb Shelf", kind: "warning", okLabel: t("Entfernen"), cancelLabel: t("Abbrechen") }))) return;
  const record = state.manifest!.photos.find((p) => p.id === id);
  const next: Manifest = structuredClone(state.manifest!);
  next.photos = next.photos.filter((p) => p.id !== id);
  if (await persist(next)) {
    if (record) await invoke("remove_photo_file", { record }).catch(() => {});
    syncDraftPhotos();
  }
  render();
}

async function setMainPhoto(id: string) {
  const next: Manifest = structuredClone(state.manifest!);
  const owner = (next[state.kind] as Item[]).find((i) => i.id === state.draft!.id);
  if (!owner) return;
  owner.mainPhotoId = id;
  if (await persist(next)) syncDraftPhotos();
  render();
}

async function reorderPhoto(id: string, targetId: string | undefined) {
  const owner = items().find((i) => i.id === state.draft?.id);
  if (!owner || !targetId || id === targetId || state.busy) return;
  const next: Manifest = structuredClone(state.manifest!);
  const item = (next[state.kind] as Item[]).find((i) => i.id === owner.id)!;
  item.photoIds = movePhotoOnto(item.photoIds ?? [], id, targetId);
  if (await persist(next)) syncDraftPhotos();
  render();
}

// Large view over the whole window. A modal <dialog> outside #app, so render() leaves it alone;
// Esc and giving the focus back on close come from the browser.
const viewer = document.getElementById("viewer") as HTMLDialogElement;
let viewerItem: Item = {};
let viewerIndex = 0;

async function showPhoto(index: number, item = viewerItem) {
  const photos = photosOf(item);
  const photo = photos[index];
  if (!photo) return;
  viewerItem = item;
  viewerIndex = index;
  const src = await photoURL(photo);
  if (viewerIndex !== index) return; // a faster key press already moved on
  viewer.innerHTML = `<header>
      <span><button data-viewer="close">${t("Großansicht schließen")}</button>
        ${state.page === "gallery" ? `<button data-viewer="edit">${t("Bearbeiten")}</button>` : ""}</span>
      <span role="status">${esc(item.name)} · ${esc(t("Foto {0} von {1}", index + 1, photos.length))}</span>
      <span><button data-viewer="-1" title="${t("Vorheriges Foto")}" aria-label="${t("Vorheriges Foto")}" ${index === 0 ? "disabled" : ""}>◀</button>
        <button data-viewer="1" title="${t("Nächstes Foto")}" aria-label="${t("Nächstes Foto")}" ${index === photos.length - 1 ? "disabled" : ""}>▶</button></span>
    </header><img src="${esc(src)}" alt="${esc(photo.name)}" />`;
  if (!viewer.open) viewer.showModal();
}

viewer.addEventListener("click", (e) => {
  const step = (e.target as HTMLElement).closest<HTMLElement>("[data-viewer]")?.dataset.viewer;
  if (step === "close" || step === "edit") viewer.close();
  if (step === "close") return;
  if (step === "edit") {
    detailDialog.close();
    openItem(viewerItem);
  }
  else if (step) showPhoto(viewerIndex + Number(step));
});

// Read-only view of an entry with its photos, relations and import notes, like the macOS app.
const detailDialog = document.getElementById("details") as HTMLDialogElement;
let detailId = "";
let detailPhoto = 0;

function showDetails(id: string) {
  detailId = id;
  const item = items().find((i) => i.id === id);
  if (!item) return;
  detailPhoto = Math.max(0, photosOf(item).findIndex((p) => p.id === item.mainPhotoId));
  if (!detailDialog.open) detailDialog.showModal();
  renderDetails();
}

function stepDetails(step: number) {
  const list = filtered();
  const index = list.findIndex((i) => i.id === detailId);
  if (index >= 0 && list.length > 1) showDetails(list[(index + step + list.length) % list.length].id);
}

async function renderDetails() {
  const item = items().find((i) => i.id === detailId);
  if (!item) return detailDialog.close();
  const list = filtered();
  const index = list.findIndex((i) => i.id === item.id);
  const photos = photosOf(item);
  const photo = photos[detailPhoto];
  const external = externalImages(item).length;
  const notes = String((state.kind === "boards" ? item.remark : item.notes) ?? "");
  const warnings: string[] = state.kind === "switchSets" ? item.importWarnings ?? [] : [];
  const pcbs = state.kind === "boards" ? items("pcbs").filter((p) => p.mountedBoardId === item.id).map((p) => p.name).join(", ") : "";
  const rows = [...details(state.kind, item, state.manifest!), ...(pcbs ? [{ label: t("PCB-Eintrag"), value: pcbs }] : []),
    { label: t("Fotos"), value: String(photos.length) }, ...(external ? [{ label: t("Externe Importbilder"), value: String(external) }] : [])];
  const focused = (detailDialog.contains(document.activeElement) && (document.activeElement as HTMLElement).dataset.detail) || "close";
  const steps = index >= 0 && list.length > 1 ? "" : "disabled";
  detailDialog.innerHTML = `<header>
      <span><button data-detail="-1" title="${t("Vorheriger Eintrag")}" aria-label="${t("Vorheriger Eintrag")}" ${steps}>◀</button>
        <button data-detail="1" title="${t("Nächster Eintrag")}" aria-label="${t("Nächster Eintrag")}" ${steps}>▶</button>
        <span role="status">${index >= 0 ? esc(t("{0} von {1}", index + 1, list.length)) : ""}</span></span>
      <span><button data-detail="edit">${t("Bearbeiten")}</button> <button class="danger" data-detail="delete">${t("Löschen")}</button>
        <button data-detail="close">${t("Schließen")}</button></span></header>
    <div class="detail-photos">
      ${photo ? `<button data-detail="large" title="${t("Foto groß ansehen")}"><img alt="${esc(photo.name)}" /></button>` : `<div class="noimg">${t("Kein Foto")}</div>`}
      ${photos.length > 1 ? `<div class="strip">${photos.map((p, n) => `<button data-detail="photo-${n}" aria-pressed="${n === detailPhoto}" aria-label="${esc(t("Foto {0} von {1}", n + 1, photos.length))}"><img data-thumb="${esc(p.id)}" alt="" /></button>`).join("")}</div>` : ""}
    </div>
    <div class="detail-text">
      <small>${esc(t(KINDS[state.kind].singular))}</small><h2 id="details-title">${esc(item.name)}</h2>
      <dl>${rows.map((r) => `<dt>${esc(r.label)}</dt><dd>${esc(r.value)}</dd>`).join("")}</dl>
      ${notes ? `<h3>${t("Notizen")}</h3><p class="notes">${esc(notes)}</p>` : ""}
      ${warnings.length ? `<h3>${t("Importhinweise")}</h3><ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul><button data-detail="clear-warnings">${t("Hinweise entfernen …")}</button>` : ""}
      ${/^https:\/\/[^\s]+$/i.test(item.sourceUrl ?? "") ? `<p><button data-detail="source" title="${esc(item.sourceUrl)}">${t("Quelle im Browser öffnen")}</button></p>` : ""}
    </div>`;
  (detailDialog.querySelector<HTMLElement>(`[data-detail="${focused}"]:not(:disabled)`) ?? detailDialog.querySelector<HTMLElement>('[data-detail="close"]'))?.focus();
  showPreviews(detailDialog, previewSource);
  const img = detailDialog.querySelector<HTMLImageElement>('[data-detail="large"] img');
  if (photo && img) img.src = await photoURL(photo);
}

async function removeImportWarnings(item: Item) {
  if (state.dirty) return message(t("Bitte zuerst speichern oder verwerfen."), { title: "Keeb Shelf" });
  if (!(await ask(t("Die Hinweise verschwinden aus der Anzeige. Ihr Wortlaut wird mit Datum in den Notizen des Eintrags festgehalten."),
    { title: t("Importhinweise entfernen?"), okLabel: t("Entfernen"), cancelLabel: t("Abbrechen") }))) return;
  const next = clearImportWarnings(state.manifest!, item.id, t("Importhinweise am {0} entfernt:", shortDate(Date.now())));
  // The open draft is a copy; without this, saving it later would bring the old notes back.
  if ((await persist(next)) && state.draft?.id === item.id) state.draft = structuredClone(items().find((i) => i.id === item.id)!);
  render();
  renderDetails();
}

async function editEntry(id: string) {
  if (state.draft?.id !== id || state.page !== "inventory") {
    if (!(await confirmDiscard())) return;
    openItem(items().find((i) => i.id === id) ?? null);
  }
  detailDialog.close();
}

detailDialog.addEventListener("click", async (e) => {
  const action = (e.target as HTMLElement).closest<HTMLElement>("[data-detail]")?.dataset.detail;
  const item = items().find((i) => i.id === detailId);
  if (action === "close") return detailDialog.close();
  if (!action || !item || state.busy) return;
  if (action === "1" || action === "-1") return stepDetails(Number(action));
  if (action === "edit") return editEntry(item.id);
  if (action === "delete") return void ((await deleteEntry(item)) && detailDialog.close());
  if (action === "large") return showPhoto(detailPhoto, item);
  if (action === "clear-warnings") return removeImportWarnings(item);
  if (action === "source") return openUrl(item.sourceUrl).catch((err) => message(errText(err), { title: "Keeb Shelf", kind: "error" }));
  detailPhoto = Number(action.slice(6));
  renderDetails();
});

// Native context menu of an entry (right click, menu key or Shift+F10).
let contextMenu: Menu | null = null;

async function showContextMenu(id: string, at: LogicalPosition) {
  const item = items().find((i) => i.id === id);
  if (!item) return;
  // The menu's actions run later, so look again whether something is being saved.
  const entry = (text: string, action: () => unknown) => ({ text, action: () => { if (!state.busy) void action(); } });
  const separator = { item: "Separator" as const };
  const chosen = state.selection.length > 1 && state.selection.includes(id) ? [...state.selection] : null;
  const old = contextMenu;
  contextMenu = await Menu.new({
    items: chosen
      ? [entry(t("Auswahl als CSV exportieren …"), () => exportCsvFile(chosen))]
      : [
        entry(t("Details"), () => showDetails(id)),
        entry(t("Bearbeiten"), () => editEntry(id)),
        entry(t("Duplizieren"), () => duplicateEntry(id)),
        entry(t("Name kopieren"), () => copyName(String(item.name))),
        separator,
        entry(t("Als CSV exportieren …"), () => exportCsvFile([id])),
        separator,
        entry(t("Löschen"), () => deleteEntry(item)),
      ],
  });
  old?.close().catch(() => {});
  await contextMenu.popup(at);
}

async function copyName(name: string) {
  try {
    await invoke("copy_text", { text: name }).catch(() => navigator.clipboard.writeText(name));
  } catch (e) {
    await message(errText(e), { title: "Keeb Shelf", kind: "error" });
  }
}

app.addEventListener("contextmenu", (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>("#items [data-id]");
  if (!row) return; // text fields keep the menu of the webview
  e.preventDefault();
  if (!state.busy) showContextMenu(row.dataset.id!, new LogicalPosition(e.clientX, e.clientY)).catch((err) => message(errText(err), { title: "Keeb Shelf", kind: "error" }));
});

// Photo changes save at once; carry the saved photo fields into the open draft.
function syncDraftPhotos() {
  const saved = items().find((i) => i.id === state.draft?.id);
  if (saved && state.draft) {
    state.draft.photoIds = saved.photoIds;
    setOrDelete(state.draft, "mainPhotoId", saved.mainPhotoId);
    for (const key of ["coverUrl", "externalImageUrls"]) if (key in saved) state.draft[key] = saved[key];
  }
}

// ---------- backup ----------

async function exportBackup() {
  if (state.dirty) return message(t("Bitte zuerst speichern oder verwerfen."), { title: "Keeb Shelf" });
  const dest = await save({ defaultPath: "keeb-shelf-backup.zip", filters: [{ name: "ZIP-Backup", extensions: ["zip"] }] });
  if (!dest) return;
  try {
    // export_zip copies the stored file; the Mac app rejects damaged values in it.
    if (state.repaired) {
      state.busy = true;
      try { await invoke("save", { manifest: state.manifest }); } finally { state.busy = false; }
      state.repaired = false;
    }
    const macReadable = await invoke<boolean>("export_zip", { dest });
    await message(t("Backup gespeichert:\n{0}", dest) + (macReadable ? "" : "\n\n" + t("Es ist größer als 500 MiB. Die Mac-App kann es deshalb nicht einlesen.")), { title: "Keeb Shelf", kind: macReadable ? "info" : "warning" });
  } catch (e) {
    await message(t("Backup fehlgeschlagen: {0}", errText(e)), { title: "Keeb Shelf", kind: "error" });
  }
}

async function importBackup() {
  if (!(await confirmDiscard())) return;
  // Start in the automatic backups, the usual source for a restore.
  const src = await open({ multiple: false, defaultPath: state.backup.dir || undefined, filters: [{ name: "ZIP-Backup", extensions: ["zip"] }] });
  if (!src || Array.isArray(src)) return;
  await restoreBackup(src);
}

interface BackupInfo { boards: number; keycapSets: number; artisanSets: number; switchSets: number; pcbs: number; photos: number; version: string | null; createdAt: number | null; bytes: number }

// What a backup holds, for the question before a restore, like the check in the macOS app.
function backupSummary(src: string, b: BackupInfo): string {
  const name = src.split(/[\\/]/).pop()!;
  const made = [b.createdAt ? t("vom {0}", dateTime(b.createdAt)) : "", b.version ? t("erstellt mit Version {0}", b.version) : "", `${(b.bytes / 1024 / 1024).toLocaleString(locale(), { maximumFractionDigits: 1 })} MB`].filter(Boolean).join(", ");
  const content = b.boards + b.keycapSets + b.artisanSets + b.switchSets + b.pcbs
    ? t("Inhalt: {0} Keyboards, {1} Keycap-Sets, {2} Artisans, {3} Switches, {4} PCBs, {5} Fotos.", b.boards, b.keycapSets, b.artisanSets, b.switchSets, b.pcbs, b.photos)
    : t("Das Backup ist leer. Nach dem Wiederherstellen ist die Sammlung leer.");
  return `„${name}“ (${made})\n${content}`;
}

// Replaces the collection with a backup after checking it and a confirmation.
async function restoreBackup(src: string): Promise<boolean> {
  state.busy = true;
  render();
  renderBackups();
  let info: BackupInfo;
  try {
    info = await invoke<BackupInfo>("inspect_backup", { src });
  } catch (e) {
    await message(t("Das Backup kann nicht wiederhergestellt werden: {0}", errText(e)), { title: "Keeb Shelf", kind: "error" });
    return false;
  } finally {
    state.busy = false;
    render();
    renderBackups();
  }
  const ok = await ask(
    backupSummary(src, info) + "\n\n" + t("Der aktuelle Bestand wird durch das Backup ersetzt. Eine Kopie des bisherigen Bestands bleibt im Ordner „Backups“ des App-Datenordners."),
    { title: t("Backup importieren"), kind: "warning", okLabel: t("Importieren"), cancelLabel: t("Abbrechen") },
  );
  if (!ok) return false;
  state.busy = true;
  try {
    const previous = await invoke<string | null>("import_zip", { src });
    await load();
    const m = state.manifest!;
    const done = t("Importiert: {0} Keyboards, {1} Keycap-Sets, {2} Artisans, {3} Switches, {4} PCBs, {5} Fotos.", m.boards.length, m.keycapSets.length, m.artisanSets.length, m.switchSets.length, (m.pcbs ?? []).length, m.photos.length);
    // Like the macOS app: the previous collection is kept and can be shown.
    if (!previous) await message(done, { title: "Keeb Shelf" });
    else if (await ask(`${done}\n\n${t("Der vorherige Bestand bleibt im Ordner „Backups“ des Datenordners erhalten.")}`, { title: "Keeb Shelf", okLabel: t("Vorherigen Bestand zeigen"), cancelLabel: t("OK") })) {
      await revealItemInDir(previous).catch((err) => message(errText(err), { title: "Keeb Shelf", kind: "error" }));
    }
    return true;
  } catch (e) {
    await message(t("Import abgebrochen, der Bestand ist unverändert: {0}", errText(e)), { title: "Keeb Shelf", kind: "error" });
    return false;
  } finally {
    state.busy = false;
    render(); // buttons that were drawn disabled while busy
  }
}

// Backups in one place, like the backup section of the macOS settings.
const backupDialog = document.getElementById("backups") as HTMLDialogElement;
let backupNote = "";

async function refreshBackupStatus() {
  state.backup = await invoke("backup_status");
}

async function showBackups() {
  backupNote = "";
  await refreshBackupStatus().catch(() => {}); // the last known state is still useful
  backupDialog.showModal();
  renderBackups();
}

function renderBackups() {
  if (!backupDialog.open) return;
  const b = state.backup;
  const focused = (backupDialog.contains(document.activeElement) && (document.activeElement as HTMLElement).dataset.backup) || "close";
  const off = state.busy ? "disabled" : "";
  backupDialog.innerHTML = `<header><h2 id="backups-title">${t("Daten und Backups")}</h2><button data-backup="close">${t("Schließen")}</button></header>
    <h3>${t("Datenordner")}</h3>
    <p class="path">${esc(b.local ? t("Auf diesem Computer") : b.dataFolder)}</p>
    <p class="hint">${t("Für zwei Computer einen Ordner in einem Cloud-Speicher wählen. Keeb Shelf immer nur auf einem Computer gleichzeitig öffnen und vor dem Wechsel warten, bis alles synchronisiert ist. Die Mac-App nutzt ein anderes Format und braucht einen eigenen Ordner.")}</p>
    <div class="actions"><button data-backup="folder" ${off || (state.manifest ? "" : "disabled")}>${t("Ordner wählen …")}</button>${b.local ? "" : `<button data-backup="folder-local" ${off}>${t("Lokal speichern …")}</button>`}</div>
    <h3>${t("Automatische Backups")}</h3>
    <label class="check"><input type="checkbox" data-backup="automatic" ${b.automatic ? "checked" : ""} ${off} /> ${t("Täglich automatisch sichern")}</label>
    <p class="hint">${t("Beim Start, höchstens ein Backup pro Tag und nur, wenn sich etwas geändert hat. Die letzten 7 bleiben erhalten.")}</p>
    <div class="actions"><button class="primary" data-backup="now" ${off || (state.manifest ? "" : "disabled")}>${t("Jetzt sichern")}</button>
      <button data-backup="reveal" ${b.entries.length ? "" : "disabled"}>${t("Im Ordner zeigen")}</button></div>
    <p role="status">${esc(state.busy ? t("Bitte warten …") : backupNote)}</p>
    ${b.error ? `<p class="error">${esc(t("Auto-Backup fehlgeschlagen: {0}", translateError(b.error)))}</p>` : ""}
    <h3>${t("Vorhandene Backups")}</h3>
    ${b.entries.length ? `<ul>${b.entries.map((e, n) => `<li>${esc(dateTime(e.createdAt))}<button data-backup="restore-${n}" aria-label="${esc(t("Backup vom {0} wiederherstellen", dateTime(e.createdAt)))}" ${off}>${t("Wiederherstellen …")}</button></li>`).join("")}</ul>` : `<p class="hint">${t("noch keins")}</p>`}
    <h3>${t("Zweiter Speicherort")}</h3>
    <p class="hint">${t("Kopiert jedes automatische Backup zusätzlich dorthin, zum Beispiel in einen Cloud-Ordner oder auf eine externe Festplatte.")}</p>
    <p class="path">${esc(b.mirror ?? t("Keiner"))}</p>
    ${b.mirrorError ? `<p class="error">${esc(translateError(b.mirrorError))}</p>` : ""}
    <div class="actions"><button data-backup="mirror" ${off}>${t("Ordner wählen …")}</button>${b.mirror ? `<button data-backup="mirror-off" ${off}>${t("Entfernen")}</button>` : ""}</div>`;
  (backupDialog.querySelector<HTMLElement>(`[data-backup="${focused}"]:not(:disabled)`) ?? backupDialog.querySelector<HTMLElement>('[data-backup="close"]'))?.focus();
}

interface FolderInfo { hasCollection: boolean; holder: { name: string; since: number } | null }

const heldText = (holder: { name: string; since: number }) => t("Die Sammlung ist seit {1} auf „{0}“ geöffnet. Wenn beide Computer gleichzeitig arbeiten, gehen Änderungen verloren. Beende Keeb Shelf dort und warte, bis alles synchronisiert ist. War die App dort abgestürzt, kannst du trotzdem öffnen.", holder.name, dateTime(holder.since));

async function switchDataFolder(choose: boolean) {
  if (!(await confirmDiscard())) return;
  const path = choose ? await open({ directory: true, title: t("Datenordner wählen") }) : null;
  if (choose && !path) return;
  try {
    const target = path ? await invoke<FolderInfo>("folder_info", { path }) : null;
    if (target?.holder && !(await ask(heldText(target.holder), { title: "Keeb Shelf", kind: "warning", okLabel: t("Trotzdem öffnen"), cancelLabel: t("Abbrechen") }))) return;
    const backup = state.backup.entries[0];
    const text = [
      state.manifest
        ? target?.hasCollection ? t("Der Ordner enthält bereits eine Sammlung. Sie wird ab jetzt verwendet.") : t("Die Sammlung wird in den neuen Ordner kopiert und ab jetzt dort gespeichert.")
        : backup ? t("Der Datenordner ist nicht lesbar. Keeb Shelf macht auf diesem Computer mit dem Backup vom {0} weiter.", dateTime(backup.createdAt)) : t("Der Datenordner ist nicht lesbar und es gibt kein Backup. Keeb Shelf beginnt auf diesem Computer mit einer leeren Sammlung."),
      state.backup.local ? t("Die bisherige Sammlung dieses Computers wird in den Ordner „Backups“ verschoben.") : t("Die Sammlung im bisherigen Ordner bleibt dort unverändert."),
    ].join("\n\n");
    if (!(await ask(text, { title: t("Datenordner wechseln?"), okLabel: t("Wechseln"), cancelLabel: t("Abbrechen") }))) return;
    state.busy = true;
    renderBackups();
    await invoke("switch_data_folder", { path });
    await load();
    backupNote = t("Der Datenordner wurde gewechselt.");
  } catch (e) {
    await message(errText(e), { title: t("Datenordner nicht gewechselt"), kind: "error" });
  } finally {
    state.busy = false;
    render();
    renderBackups();
  }
}

// Warns when another computer has the shared data folder open, then marks it as used by this one.
async function claimDataFolder() {
  if (state.backup.local) return;
  const { holder } = await invoke<FolderInfo>("folder_info", { path: null });
  if (holder && !(await ask(heldText(holder), { title: "Keeb Shelf", kind: "warning", okLabel: t("Trotzdem öffnen"), cancelLabel: t("Beenden") }))) return getCurrentWindow().destroy();
  await invoke("claim_data_folder");
}

async function backUpNow() {
  state.busy = true;
  renderBackups();
  try {
    backupNote = (await invoke<boolean>("backup_now")) ? t("Backup gespeichert.") : t("Seit dem letzten Backup hat sich nichts geändert.");
  } catch {
    backupNote = ""; // the status below carries the error
  }
  await refreshBackupStatus().catch(() => {});
  state.busy = false;
  render();
  renderBackups();
}

backupDialog.addEventListener("click", async (e) => {
  const action = (e.target as HTMLElement).closest<HTMLElement>("[data-backup]")?.dataset.backup;
  if (action === "close") return backupDialog.close();
  if (!action || state.busy) return;
  if (action === "now") return backUpNow();
  if (action === "folder" || action === "folder-local") return switchDataFolder(action === "folder");
  if (action === "mirror" || action === "mirror-off") return setBackupMirror(action === "mirror");
  if (action === "reveal") return revealItemInDir(state.backup.entries[0].path).catch((err) => message(errText(err), { title: "Keeb Shelf", kind: "error" }));
  if (action === "automatic") {
    const enabled = (e.target as HTMLInputElement).checked;
    await invoke("set_automatic_backups", { enabled }).catch((err) => message(errText(err), { title: "Keeb Shelf", kind: "error" }));
    await refreshBackupStatus().catch(() => {});
    return renderBackups();
  }
  const entry = action.startsWith("restore-") && state.backup.entries[Number(action.slice(8))];
  if (entry && (await confirmDiscard()) && (await restoreBackup(entry.path))) backupDialog.close();
});

// ---------- CSV ----------

async function exportCsvFile(ids?: string[]) {
  const dest = await save({ defaultPath: csvFileName(state.kind), filters: [{ name: "CSV", extensions: ["csv"] }] });
  if (!dest) return;
  try {
    await invoke("write_text_file", { path: dest, content: exportCsv(state.manifest!, state.kind, ids) });
  } catch (e) {
    await message(t("CSV-Export fehlgeschlagen: {0}", errText(e)), { title: "Keeb Shelf", kind: "error" });
  }
}

// Like the macOS import sheet: what is created, what fails and what is skipped, before anything changes.
function confirmCsvImport(p: Preview, label: string, src: string): Promise<boolean> {
  const dialog = document.getElementById("csv-preview") as HTMLDialogElement;
  const issue = (i: RowIssue) => `<li>${esc(t("Zeile {0}", i.row) + (i.name ? ` · ${i.name}` : ""))}<br><small>${esc(i.message)}</small></li>`;
  const list = (title: string, rows: string[]) => rows.length ? `<h3>${esc(title)} (${rows.length})</h3><ul>${rows.join("")}</ul>` : "";
  dialog.innerHTML = `<form method="dialog"><h2 id="csv-preview-title">${esc(t("CSV-Import: {0}", label))}</h2><small>${esc(src.split(/[\\/]/).pop() ?? src)}</small>
    ${p.ignored.length ? `<h3>${t("Nicht übernommene Spalten")}</h3><p>${esc(p.ignored.join(", "))}</p>` : ""}
    ${list(t("Wird angelegt"), p.items.map((i) => `<li>${esc(i.name)}</li>`))}
    ${list(t("Fehler (werden nicht importiert)"), p.errors.map(issue))}
    ${list(t("Übersprungen"), p.duplicates.map(issue))}
    ${p.items.length ? "" : `<p>${t("Keine neuen Einträge in dieser Datei.")}</p>`}
    <p class="hint">${t("Neue Einträge werden angelegt; vorhandene werden nicht verändert. Fotos und Verknüpfungen werden nicht importiert.")}</p>
    <div class="actions"><button type="button">${t("Abbrechen")}</button><button class="primary" value="ok" ${p.items.length ? "" : "disabled"}>${esc(p.items.length === 1 ? t("1 Eintrag importieren") : t("{0} Einträge importieren", p.items.length))}</button></div></form>`;
  dialog.querySelector<HTMLButtonElement>('button[type="button"]')!.onclick = () => dialog.close();
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => { dialog.onclose = () => resolve(dialog.returnValue === "ok"); });
}

async function importCsvFile() {
  const src = await open({ multiple: false, filters: [{ name: "CSV", extensions: ["csv", "txt"] }] });
  if (!src || Array.isArray(src)) return;
  const kind = state.kind;
  const label = t(KINDS[kind].label);
  try {
    let text: string;
    state.busy = true; // a file in a cloud folder can take long; the section stays open meanwhile
    try { text = await invoke<string>("read_text_file", { path: src }); } finally { state.busy = false; }
    if (!(await confirmDiscard())) return;
    const p = previewCsv(text, kind, state.manifest!);
    if (!(await confirmCsvImport(p, label, src))) return;
    const next: Manifest = structuredClone(state.manifest!);
    (next[kind] ??= []).push(...p.items);
    if (await persist(unhideEntered(state.manifest!, next), { done: p.items.length === 1 ? t("1 Eintrag wurde aus CSV importiert.") : t("{0} Einträge wurden aus CSV importiert.", p.items.length), undone: t("Der CSV-Import wurde rückgängig gemacht.") })) {
      state.page = "inventory";
      state.draft = null;
      state.dirty = false;
    }
    render();
  } catch (e) {
    await message(t("CSV-Import abgebrochen, nichts geändert: {0}", errText(e)), { title: "Keeb Shelf", kind: "error" });
  }
}

// ---------- undo ----------

async function undoLast() {
  const u = state.undo;
  if (!u || state.busy || !(await confirmDiscard())) return;
  state.undo = null; // keeps persist from deleting the photo files being restored
  if (await persist(u.previous)) {
    state.notice = u.undone;
    state.selection = [];
    state.draft = null;
    state.dirty = false;
  } else {
    state.undo = u;
  }
  render();
}

// ---------- appearance ----------
// A setting of this computer. The window theme also decides prefers-color-scheme in the page.

const APPEARANCE_KEY = "appearance";
type Appearance = "system" | "light" | "dark";

function appearance(): Appearance {
  const stored = localStorage.getItem(APPEARANCE_KEY);
  return stored === "light" || stored === "dark" ? stored : "system";
}

function applyAppearance() {
  const value = appearance();
  getCurrentWindow().setTheme(value === "system" ? null : value).catch((e) => console.error(e));
}

// ---------- about ----------

const REPOSITORY = "https://github.com/Dub76/keeb-shelf-desktop";
const aboutDialog = document.getElementById("about") as HTMLDialogElement;
const shortcut = (key: string | number) => t("Strg+{0} / ⌘{0}", key);

function showAbout() {
  const keys: [string, string][] = [
    [shortcut("1–5"), t("Bereich öffnen")],
    [shortcut("6, 7"), t("Galerie, Statistik")],
    [shortcut("N"), t("Neuer Eintrag")],
    [t("Strg+Umschalt+1–5 / ⇧⌘1–5"), t("Neuer Eintrag im Bereich")],
    [shortcut("S"), t("Speichern")],
    [shortcut("F"), t("Suchen")],
    [shortcut("D"), t("Eintrag duplizieren")],
    [shortcut("V"), t("Kopiertes Bild als Foto einfügen")],
    [shortcut("Z"), t("Letzte Änderung rückgängig machen")],
  ];
  aboutDialog.innerHTML = `<h2 id="about-title">Keeb Shelf ${esc(state.version)}</h2>
    <p>${t("Mechanische Tastatur-Sammlungen lokal erfassen, verwalten und sichern.")}</p>
    <p>${t("Lizenz: GNU GPL Version 3 oder später.")}</p>
    <p>${esc(t("Daten: {0}", state.backup.dataFolder))}</p>
    <h3>${t("Tastenkürzel")}</h3>
    <dl>${keys.map(([key, text]) => `<dt>${esc(key)}</dt><dd>${esc(text)}</dd>`).join("")}</dl>
    <div class="actions"><button data-about="source">${t("Quellcode ansehen")}</button><button class="primary" data-about="close">${t("Schließen")}</button></div>`;
  aboutDialog.showModal();
  aboutDialog.querySelector<HTMLElement>('[data-about="close"]')!.focus();
}

aboutDialog.addEventListener("click", (e) => {
  const action = (e.target as HTMLElement).dataset.about;
  if (action === "close") aboutDialog.close();
  if (action === "source") openUrl(REPOSITORY).catch((err) => message(errText(err), { title: "Keeb Shelf", kind: "error" }));
});

// ---------- language ----------

// Saved in the collection like the macOS app; kept out of undo so an undo does not switch back.
async function changeLanguage(value: string) {
  const next: Manifest = structuredClone(state.manifest!);
  next.meta = { ...(next.meta ?? {}), language: value === "en" ? "en" : "de" };
  state.busy = true; // another save meanwhile would be replaced by this older copy
  try {
    await invoke("save", { manifest: next });
    state.manifest = next;
    if (state.undo) state.undo.previous.meta = { ...(state.undo.previous.meta ?? {}), language: next.meta.language };
    setLanguage(next.meta.language);
    if (state.draft) state.rawDate = state.draft.purchaseDate ? shortDate(state.draft.purchaseDate) : state.rawDate;
  } catch (e) {
    await message(t("Speichern fehlgeschlagen: {0}", errText(e)), { title: "Keeb Shelf", kind: "error" });
  } finally {
    state.busy = false;
  }
  render();
}

// ---------- updates ----------

// manual: the button; shows the result. Otherwise the daily check at start, which stays silent.
async function checkUpdates(manual: boolean) {
  if (state.checking || !state.version) return;
  state.checking = true;
  if (manual) render();
  try {
    state.update = await checkForUpdate(state.version);
    localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
    if (manual && !state.update) await message(t("Keeb Shelf {0} ist aktuell.", state.version), { title: "Keeb Shelf" });
  } catch (e) {
    if (manual) await message(t("Updateprüfung fehlgeschlagen: {0}", errText(e)), { title: "Keeb Shelf", kind: "error" });
  } finally {
    state.checking = false;
  }
  if (state.manifest) render();
}

// Loads the installer in the background, so the app stays usable, and starts it after a second question.
async function installUpdate() {
  const update = state.update;
  if (!update || state.updating) return;
  if (!(await ask(t("Version {0} laden? Der Installer wird vor dem Öffnen gegen die veröffentlichte SHA-256-Prüfsumme geprüft.", update.version), { title: t("Update verfügbar"), okLabel: t("Jetzt laden"), cancelLabel: t("Später") }))) return;
  state.updating = true;
  render();
  try {
    const { action, path } = await invoke<{ action: "none" | "install" | "folder"; path?: string }>("download_update", { version: update.version });
    if (action === "none") return await openUrl(update.url);
    if (action === "folder") {
      await message(t("Das Update ist geladen und geprüft. Bitte Keeb Shelf beenden und die Datei von Hand installieren:\n{0}", path!), { title: "Keeb Shelf" });
      return await revealItemInDir(path!);
    }
    if (!(await ask(t("Das Update ist geladen und geprüft. Zum Installieren wird Keeb Shelf beendet."), { title: "Keeb Shelf", okLabel: t("Installieren"), cancelLabel: t("Später") }))) return;
    if (!(await confirmDiscard())) return;
    while (state.busy) await new Promise((resolve) => setTimeout(resolve, 200)); // a save or photo import still runs
    await invoke("install_update");
    await getCurrentWindow().destroy();
  } catch (e) {
    await message(t("Update fehlgeschlagen: {0}", errText(e)), { title: "Keeb Shelf", kind: "error" });
  } finally {
    state.updating = false;
    render();
  }
}

// ---------- reports ----------

const reportScope = document.getElementById("report-scope") as HTMLDialogElement;
// Last choices, kept while the app runs. Filters and photos are on by default, as in the macOS app.
let reportKinds = KIND_ORDER;
let reportFilters = true;
let reportImages = true;

interface ReportChoice { kinds: Kind[]; filters: boolean; images: boolean }

// Asks for the sections of a report and its options; null if cancelled.
function chooseReportKinds(print: boolean): Promise<ReportChoice | null> {
  reportScope.innerHTML = `<form method="dialog"><h2 id="report-scope-title">${t("Bereiche im Bericht")}</h2>
    ${KIND_ORDER.map((k) => `<label class="check"><input type="checkbox" name="kind" value="${k}" ${reportKinds.includes(k) ? "checked" : ""} /> ${esc(t(KINDS[k].label))} (${items(k).length})</label>`).join("")}
    <h3>${t("Optionen")}</h3>
    <label class="check" title="${t("Suche, Filter und Sortierung wie in der Liste")}"><input type="checkbox" name="filters" ${reportFilters ? "checked" : ""} /> ${t("Aktuelle Filter anwenden")}</label>
    ${print ? `<label class="check"><input type="checkbox" name="images" ${reportImages ? "checked" : ""} /> ${t("Vorschaubilder einbetten")}</label>` : ""}
    <div class="actions"><button type="button">${t("Abbrechen")}</button><button class="primary" value="ok">${t("Weiter …")}</button></div></form>`;
  const ok = reportScope.querySelector<HTMLButtonElement>('button[value="ok"]')!;
  const chosen = () => [...reportScope.querySelectorAll<HTMLInputElement>('input[name="kind"]:checked')].map((el) => el.value as Kind);
  const checked = (name: string) => !!reportScope.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`);
  reportScope.onchange = () => { ok.disabled = !chosen().length; };
  reportScope.querySelector<HTMLButtonElement>('button[type="button"]')!.onclick = () => reportScope.close();
  reportScope.returnValue = ""; // Esc keeps the old value
  reportScope.showModal();
  return new Promise((resolve) => {
    reportScope.onclose = () => {
      if (reportScope.returnValue !== "ok") return resolve(null);
      reportKinds = chosen();
      reportFilters = checked("filters");
      if (print) reportImages = checked("images");
      resolve({ kinds: reportKinds, filters: reportFilters, images: print && reportImages });
    };
  });
}

// The entries of a kind as its list shows them, with the filters in words for the report.
function listedAs(kind: Kind, list: Item[]): { rows: Item[]; filter: string } {
  const q = { ...(state.queries[kind] ?? emptyQuery()), search: kind === state.kind ? state.search : "" };
  const label = (key: string, v: string) => labelFor(key, v, kind);
  const parts = [
    ...(q.search.trim() ? [t("Suche: {0}", q.search.trim())] : []),
    ...FILTERS[kind].filter((f) => q.filters[f.key]).map((f) => `${t(f.label)}: ${label(f.key, q.filters[f.key])}`),
  ];
  return { rows: query(kind, list, q, label), filter: parts.join(", ") };
}

function report(choice: ReportChoice, version: string) {
  return buildReport(state.manifest!, choice.kinds, Date.now(), version, choice.filters ? listedAs : undefined);
}

async function exportXlsx() {
  const choice = await chooseReportKinds(false);
  if (!choice) return;
  const dest = await save({ defaultPath: reportFileName("xlsx"), filters: [{ name: t("Excel-Arbeitsmappe"), extensions: ["xlsx"] }] });
  if (!dest) return;
  try {
    await invoke("write_xlsx", { path: dest, entries: xlsxEntries(report(choice, await getVersion())) });
    await message(t("Bericht gespeichert:\n{0}", dest), { title: "Keeb Shelf" });
  } catch (e) {
    await message(t("Bericht fehlgeschlagen: {0}", errText(e)), { title: "Keeb Shelf", kind: "error" });
  }
}

// The print dialog also saves PDFs ("Microsoft Print to PDF", "In Datei drucken").
async function printReport() {
  const choice = await chooseReportKinds(true);
  if (!choice) return;
  const el = document.getElementById("print")!;
  try {
    const urls = new Map<string, string>();
    for (const p of state.manifest!.photos) urls.set(p.id, await photoURL(p));
    el.innerHTML = printHtml(report(choice, await getVersion()), choice.images ? (id) => urls.get(id) : null);
    // Wait for the photos, otherwise the print preview can show empty boxes.
    await Promise.all([...el.querySelectorAll("img")].map((img) => img.decode().catch(() => img.remove())));
    await invoke("print_report");
  } catch (e) {
    await message(t("Drucken fehlgeschlagen: {0}", errText(e)), { title: "Keeb Shelf", kind: "error" });
  }
}

// ---------- rendering ----------

function setOrDelete(obj: Item, key: string, value: unknown) {
  if (value === undefined || value === null || value === "") delete obj[key];
  else obj[key] = value;
}

function displayValue(kind: Kind, key: string, item: Item): string {
  const field = KINDS[kind].fields.find((f) => f.key === key);
  const v = item[key];
  if (field?.type === "price") return v === undefined ? "" : money(v);
  if (key === "kitPrices") return kitPricesText(item);
  if (field?.type === "select") {
    const value = v ?? field.omit ?? "";
    const label = field.options.find(([o]) => o === value)?.[1];
    return label === undefined ? String(value) : t(label);
  }
  if (key === "status") return statusLabel(v);
  if (key === "quantity") return t("{0} (frei {1})", v ?? 0, availableSwitches(item));
  return String(v ?? "");
}

function currentQuery(): Query {
  return { ...(state.queries[state.kind] ??= emptyQuery()), search: state.search };
}

// Text shown for a stored value, so filters and column sorting follow what the user sees.
function labelFor(key: string, v: string, kind: Kind = state.kind): string {
  const field = KINDS[kind].fields.find((f) => f.key === key);
  if (field?.type === "select") {
    const label = field.options.find(([o]) => o === v)?.[1];
    return label === undefined ? v : t(label);
  }
  return key === "status" ? statusLabel(v) : v;
}

function filtered(): Item[] {
  return query(state.kind, items(), currentQuery(), labelFor);
}

function renderFilters(): string {
  const q = currentQuery();
  const all = items();
  const selects = FILTERS[state.kind].map((f) => {
    const values = filterValues(state.kind, f.key, all);
    const chosen = q.filters[f.key] ?? "";
    if (chosen && !values.includes(chosen)) values.unshift(chosen);
    return `<select data-filter="${f.key}" title="${esc(t(f.label))}" class="${chosen ? "active" : ""}"><option value="">${esc(t(f.all))}</option>${values
      .map((v) => `<option value="${esc(v)}" ${v === chosen ? "selected" : ""}>${esc(labelFor(f.key, v))}</option>`).join("")}</select>`;
  }).join("");
  const sortSelect = `<label>${t("Sortierung")} <select id="sort" ${q.column ? `title="${esc(t("Sortiert nach Spalte"))}"` : ""}>${q.column ? `<option value="" selected>${esc(t("Spalte"))}</option>` : ""}${sorts(state.kind)
    .map(([v, l]) => `<option value="${v}" ${!q.column && q.sort === v ? "selected" : ""}>${esc(t(l))}</option>`).join("")}</select></label>`;
  return `<div class="filters">${selects}${sortSelect}${activeFilters(q) ? `<button data-action="reset-filters">${t("Filter zurücksetzen")}</button>` : ""}<small id="count">${esc(t("{0} von {1}", filtered().length, all.length))}</small></div>`;
}

function refreshList() {
  document.getElementById("items")!.innerHTML = state.page === "gallery" ? renderGallery() : renderTable();
  const count = document.getElementById("count");
  if (count) count.textContent = t("{0} von {1}", filtered().length, items().length);
  const csv = document.querySelector<HTMLButtonElement>('[data-action="csv-export"]');
  if (csv) csv.disabled = !filtered().length;
  hydratePhotos();
}

// render() replaces the whole page. These two carry keyboard focus, cursor and scroll position over.
let renderedList = "";
let renderedEntry: string | undefined;

function keepPosition(): () => void {
  const active = document.activeElement as HTMLInputElement | null;
  const focused = active && app.contains(active) ? active : null;
  const selector = focused && (focused.id ? `#${CSS.escape(focused.id)}`
    : focused.tagName + [...focused.attributes].filter((a) => a.name.startsWith("data-")).map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join(""));
  const photoId = focused?.dataset.photoId;
  const cursor = focused && "selectionStart" in focused ? [focused.selectionStart, focused.selectionEnd] : [null, null];
  const list = `${state.kind}/${state.page}`;
  const entry = state.draft?.id;
  const listTop = list === renderedList ? document.getElementById("items")?.scrollTop ?? 0 : 0;
  const listLeft = list === renderedList ? document.getElementById("items")?.scrollLeft ?? 0 : 0;
  const sidebarTop = app.querySelector(".sidebar")?.scrollTop ?? 0;
  const editorTop = entry === renderedEntry ? app.querySelector(".editor")?.scrollTop ?? 0 : 0;
  renderedList = list;
  renderedEntry = entry;
  return () => {
    document.getElementById("items")?.scrollTo(listLeft, listTop);
    app.querySelector(".editor")?.scrollTo(0, editorTop);
    app.querySelector(".sidebar")?.scrollTo(0, sidebarTop);
    if (!selector) return;
    // A button that is gone or now disabled hands the focus to its photo or the selected entry.
    const target = [selector, photoId && `img[data-photo="${CSS.escape(photoId)}"][role]`, "#items [data-id].selected"]
      .map((s) => (s ? app.querySelector<HTMLInputElement>(s) : null)).find((el) => el && !el.disabled);
    target?.focus({ preventScroll: true });
    if (target?.id && target.id === focused!.id && cursor[0] !== null) target.setSelectionRange(cursor[0], cursor[1]);
  };
}

function render() {
  const restorePosition = keepPosition();
  if (!state.manifest) {
    app.innerHTML = `<div class="fatal"><h1>${t("Bestand konnte nicht geladen werden")}</h1><p>${esc(translateError(state.loadError))}</p>
      <p>${t("Die Daten bleiben unverändert. Es wird nichts gespeichert, bis das Laden klappt.")}</p>
      <button data-action="reload">${t("Erneut laden")}</button> <button data-action="backups">${t("Backup wiederherstellen …")}</button></div>`;
    return;
  }
  app.innerHTML = `
    <aside class="sidebar">
      <h1>Keeb Shelf</h1>
      <nav>${KIND_ORDER.map((k, n) => `<button class="nav ${state.page === "inventory" && k === state.kind ? "active" : ""}" data-kind="${k}" title="${shortcut(n + 1)}">${esc(t(KINDS[k].label))}<span>${items(k).length}</span></button>`).join("")}
        <button class="nav ${state.page === "gallery" ? "active" : ""}" data-action="gallery" title="${shortcut(6)}">${t("Galerie")}</button>
        <button class="nav ${state.page === "stats" ? "active" : ""}" data-action="stats" title="${shortcut(7)}">${t("Statistik")}</button></nav>
      <div class="sidebar-foot">
        <button data-action="import">${t("Backup importieren …")}</button>
        <button data-action="export">${t("Backup exportieren …")}</button>
        <button data-action="report-xlsx" title="${t("Ausgewählte Bereiche als Excel-Arbeitsmappe")}">${t("Bericht als Excel …")}</button>
        <button data-action="report-print" title="${t("Ausgewählte Bereiche drucken oder als PDF sichern")}">${t("Bericht drucken / PDF …")}</button>
        <label class="lang">${t("Sprache")} <select id="language">
          <option value="de" ${language() === "de" ? "selected" : ""}>Deutsch</option>
          <option value="en" ${language() === "en" ? "selected" : ""}>English</option></select></label>
        <label class="lang">${t("Darstellung")} <select id="appearance">
          ${[["system", t("System")], ["light", t("Hell")], ["dark", t("Dunkel")]].map(([v, text]) => `<option value="${v}" ${v === appearance() ? "selected" : ""}>${text}</option>`).join("")}</select></label>
        <button data-action="backups">${t("Daten und Backups …")}</button>
        ${state.backup.error
          ? `<small class="error">${esc(t("Auto-Backup fehlgeschlagen: {0}", translateError(state.backup.error)))}</small>`
          : `<small>${esc(t("Auto-Backup: {0}", state.backup.entries.length ? dateTime(state.backup.entries[0].createdAt) : t("noch keins")))}</small>`}
        ${state.backup.mirrorError ? `<small class="error">${esc(translateError(state.backup.mirrorError))}</small>` : ""}
        <small>${state.manifest.photos.length === 1 ? t("1 Foto · Version {0}", esc(state.version)) : t("{0} Fotos · Version {1}", state.manifest.photos.length, esc(state.version))}</small>
        <button data-action="about">${t("Über Keeb Shelf …")}</button>
        ${state.update
          ? `<button class="primary" data-action="install-update" ${state.updating ? "disabled" : ""}>${state.updating ? t("Update wird geladen …") : esc(t("Version {0} ist verfügbar …", state.update.version))}</button>
            <button data-action="open-release" title="${t("Öffnet die Release-Seite im Browser")}">${t("Neuerungen ansehen")}</button>`
          : `<button data-action="check-updates" ${state.checking ? "disabled" : ""}>${state.checking ? t("Suche nach Updates …") : t("Nach Updates suchen")}</button>`}
      </div>
    </aside>
    ${state.page === "stats" ? renderStats() : state.page === "gallery" ? renderGalleryPage() : `<main class="list">
      <header>
        <input type="search" id="search" placeholder="${t("Suchen")}" title="${t("Strg+F / ⌘F")}" value="${esc(state.search)}" />
        <button data-action="csv-export" title="${t("Angezeigte Einträge als CSV-Datei speichern")}" ${filtered().length ? "" : "disabled"}>${t("Export")}</button>
        <button data-action="csv-import" title="${t("Einträge aus einer CSV-Datei übernehmen")}">${t("Import")}</button>
        <button class="primary" data-action="new" title="${t("Strg+N / ⌘N")}">+ ${esc(t(KINDS[state.kind].singular))}</button>
      </header>
      ${renderFilters()}
      ${renderNotice()}
      <div id="items">${renderTable()}</div>
    </main>
    <section class="editor">${state.selection.length > 1 ? renderBulk() : state.draft ? renderEditor() : `<p class="empty">${t("Eintrag auswählen oder neu anlegen.")}<br><small>${t("Mehrere mit Strg-/⌘- oder Umschalt-Klick wählen, um sie gemeinsam zu bearbeiten.")}</small></p>`}</section>`}`;
  restorePosition();
  hydratePhotos();
}

function renderNotice(): string {
  return state.undo || state.notice ? `<div class="notice" role="status">${esc(state.notice)}${state.undo ? ` <button data-action="undo" title="${t("Strg+Z / ⌘Z")}">${t("Rückgängig")}</button>` : ""}</div>` : "";
}

function renderStats(): string {
  const boards = items("boards");
  if (!boards.length) return `<main class="stats"><p class="empty">${t("Sobald Keyboards erfasst sind, erscheinen hier die Kennzahlen.")}</p></main>`;
  const s = statistics(boards);
  const tile = (title: string, value: string, detail = "") =>
    `<div class="tile"><small>${esc(title)}</small><strong>${esc(value)}</strong><small>${esc(detail) || "&nbsp;"}</small></div>`;
  const breakdown = (title: string, list: Bucket[]) => {
    const max = Math.max(1, ...list.map((b) => b.count));
    return `<section class="breakdown"><h3>${esc(title)}</h3>${list.length ? list.map((b) => `<div class="bar-row">
      <span>${esc(b.label)}</span><span class="bar"><span style="width:${(b.count / max) * 100}%"></span></span><span>${b.count}</span></div>`).join("") : `<p class="empty">${t("Keine Daten")}</p>`}</section>`;
  };
  return `<main class="stats">
    <div class="tiles">
      ${tile(t("Sammlungswert"), money(s.collectionValue), s.unpricedBoardCount ? t("{0} ohne Preis", s.unpricedBoardCount) : "")}
      ${tile(t("Keyboards in der Sammlung"), String(s.collectionBoardCount))}
      ${tile(t("Durchschnittspreis"), s.averagePrice === undefined ? "–" : money(s.averagePrice))}
    </div>
    <p class="hint">${t("Wert und Auswertungen zählen vorhandene und bestellte Keyboards. Verkaufte und Wunschliste erscheinen nur beim Status.")}</p>
    <div class="breakdowns">
      ${breakdown(t("Status"), s.byStatus)}${breakdown(t("Hersteller"), s.byManufacturer)}${breakdown(t("Format"), s.byFormat)}${breakdown(t("Farbe"), s.byColor)}${breakdown(t("Gewicht-Material"), s.byWeightMaterial)}
    </div></main>`;
}

function isSelected(id: string): boolean {
  return state.selection.length ? state.selection.includes(id) : id === state.draft?.id;
}

// The list is one Tab stop (the selected or first entry); arrow keys move inside it.
function tabStop(rows: Item[]): Item {
  return rows.find((i) => isSelected(i.id)) ?? rows[0];
}

function entryAttributes(item: Item, stop: Item): string {
  return `data-id="${esc(item.id)}" tabindex="${item === stop ? 0 : -1}" aria-selected="${isSelected(item.id)}"`;
}

// Like the macOS app: no entries yet, or none that match the search and filters.
function emptyList(): string {
  return items().length
    ? `<p class="empty">${t("Keine Treffer")}<br><small>${t("Passe Suche oder Filter an.")}</small><br><button data-action="reset-filters">${t("Filter zurücksetzen")}</button></p>`
    : `<p class="empty">${esc(t("Noch keine {0}", t(KINDS[state.kind].label)))}<br><small>${t("Erfasse einen neuen Eintrag oder stelle ein Backup wieder her.")}</small><br>
      <button class="primary" data-action="new">${esc(t("{0} erfassen", t(KINDS[state.kind].singular)))}</button> <button data-action="import">${t("Backup importieren …")}</button></p>`;
}

function renderTable(): string {
  const def = KINDS[state.kind];
  const rows = filtered();
  if (!rows.length) return emptyList();
  const stop = tabStop(rows);
  const label = (key: string) => t(def.fields.find((f) => f.key === key)?.label ?? key);
  const col = currentQuery().column;
  const head = (c: string) => {
    const mark = col?.key === c ? (col.desc ? " ▼" : " ▲") : "";
    return `<th ${mark ? `aria-sort="${col!.desc ? "descending" : "ascending"}"` : ""}><button data-sort="${c}" title="${t("Nach dieser Spalte sortieren")}">${esc(label(c))}${mark}</button></th>`;
  };
  return `<table role="grid" aria-multiselectable="true" aria-label="${esc(t(def.label))}"><thead><tr>${def.columns.map(head).join("")}</tr></thead><tbody>
    ${rows.map((i) => `<tr ${entryAttributes(i, stop)} class="${isSelected(i.id) ? "selected" : ""}">${def.columns.map((c) => `<td ${c === "kitPrices" ? `class="wrap"` : ""}>${esc(displayValue(state.kind, c, i))}</td>`).join("")}</tr>`).join("")}
  </tbody></table>`;
}

function renderGalleryPage(): string {
  return `<main class="list wide">
      <header>
        <div class="segmented">${KIND_ORDER.map((k) => `<button data-kind="${k}" data-page="gallery" class="${k === state.kind ? "active" : ""}" aria-pressed="${k === state.kind}">${esc(t(KINDS[k].label))}</button>`).join("")}</div>
        <input type="search" id="search" placeholder="${t("Suchen")}" title="${t("Strg+F / ⌘F")}" value="${esc(state.search)}" />
      </header>
      ${renderFilters()}
      ${renderNotice()}
      <div id="items">${renderGallery()}</div>
    </main>`;
}

function renderGallery(): string {
  const rows = filtered();
  if (!rows.length) return emptyList();
  const byId = photosById();
  return `<div class="gallery">${rows.map((i, n) => {
    const main = byId.get(i.mainPhotoId ?? i.photoIds?.[0]);
    const detail = i.format || i.profile || i.switchType;
    const external = externalImages(i).length;
    const externalText = esc(t("{0} externe Importbilder, noch nicht geladen", external));
    return `<div class="card" role="button" data-id="${esc(i.id)}" tabindex="${n ? -1 : 0}" title="${main ? t("Foto groß ansehen") : t("Bearbeiten")}">
      ${main ? `<img data-thumb="${esc(main.id)}" alt="" draggable="false" />` : `<div class="noimg">${t("Kein Foto")}</div>`}
      <strong>${esc(i.name)}</strong><small>${esc(i.manufacturer)}</small>
      <div class="card-foot">${detail ? `<span class="tag">${esc(detail)}</span>` : ""}<small>${external ? `<span role="img" aria-label="${externalText}" title="${externalText}">☁ ${external}</span> · ` : ""}${esc(t("{0} Foto(s)", photosOf(i, byId).length))}</small></div></div>`;
  }).join("")}</div>`;
}

function suggestions(field: Field): string[] {
  const values = new Set<string>();
  for (const i of items()) if (typeof i[field.key] === "string" && i[field.key]) values.add(i[field.key]);
  const list = "list" in field && field.list ? state.manifest!.lists?.[field.list] : undefined;
  for (const v of list ?? []) values.add(v);
  // Common values offered from the start, like the macOS app; one already entered in another case wins.
  const known = new Set([...values].map((v) => v.toLowerCase()));
  for (const v of ("suggest" in field && field.suggest) || []) if (!known.has(t(v).toLowerCase())) values.add(t(v));
  const hidden = hiddenValues(state.manifest!, state.kind, field);
  return [...values].filter((v) => !hidden(v)).sort((a, b) => a.localeCompare(b, language()));
}

// Text field with its suggestions. A <datalist> cannot delete values, so the list is our own, see "suggestion list" below.
function comboBox(f: Field, attr: string, disabled = false): string {
  if (!suggestions(f).length) return `<input ${attr} />`;
  return `<div class="combo" data-combo="${f.key}"><input ${attr} role="combobox" aria-expanded="false" aria-autocomplete="list" autocomplete="off" />`
    + `<button type="button" data-action="combo" tabindex="-1" title="${t("Vorhandene Werte")}" aria-label="${t("Vorhandene Werte")}" ${disabled ? "disabled" : ""}>▾</button></div>`;
}

function boardOptions(selected: string | undefined): string {
  return `<option value="">–</option>` + [...items("boards")]
    .sort((a, b) => String(a.name).localeCompare(String(b.name), language()))
    .map((b) => `<option value="${esc(b.id)}" ${b.id === selected ? "selected" : ""}>${esc(b.name)}</option>`).join("");
}

function renderField(f: Field, d: Item): string {
  const id = `f-${f.key}`;
  const v = d[f.key];
  const attr = `id="${id}" data-key="${f.key}" data-type="${f.type}"`;
  let input: string;
  switch (f.type) {
    case "text":
    case "url": {
      const text = `${attr} type="text" value="${esc(v)}"`;
      input = f.type === "text" ? comboBox(f, text) : `<input ${text} />`;
      break;
    }
    case "textarea":
      input = `<textarea ${attr} rows="4">${esc(v)}</textarea>`;
      break;
    case "lines":
      input = `<textarea ${attr} rows="3">${esc((v ?? []).join("\n"))}</textarea>`;
      break;
    case "int":
      input = `<input ${attr} type="number" min="0" step="1" value="${esc(v)}" />`;
      break;
    case "price":
      input = `<input ${attr} type="text" inputmode="decimal" value="${esc(state.rawPrice)}" placeholder="${t("z. B. 349,99")}" />`;
      break;
    case "date": {
      // Plain text: an empty WebKit date input shows today's date in grey, which reads as a real value.
      input = `<input ${attr} type="text" value="${esc(state.rawDate)}" placeholder="${t("TT.MM.JJJJ")}" />`;
      break;
    }
    case "select": {
      const value = v ?? f.omit ?? "";
      // A free-text status from before keycap sets used the board statuses stays selectable.
      const options: [string, string][] = !value || f.options.some(([o]) => o === value) ? f.options : [...f.options, [value, value]];
      input = `<select ${attr}>${options.map(([o, l]) => `<option value="${esc(o)}" ${o === value ? "selected" : ""}>${esc(t(l))}</option>`).join("")}</select>`;
      break;
    }
    case "bool":
      return `<label class="check"><input ${attr} type="checkbox" ${v ? "checked" : ""} /> ${esc(t(f.label))}</label>`;
    case "checks":
      return `<fieldset><legend>${esc(t(f.label))}</legend>${f.options.map((o) => `<label class="check"><input type="checkbox" data-key="${f.key}" data-type="checks" value="${esc(o)}" ${(v ?? []).includes(o) ? "checked" : ""} /> ${esc(o)}</label>`).join("")}</fieldset>`;
    case "boardRef":
      input = `<select ${attr}>${boardOptions(v)}</select>`;
      break;
    case "keycapRef": {
      const taken = new Map(items("boards").filter((b) => b.id !== d.id && b.keycapSetId).map((b) => [b.keycapSetId, b.name]));
      input = `<select ${attr}><option value="">–</option>${[...items("keycapSets")].sort((a, b) => String(a.name).localeCompare(String(b.name), language()))
        .map((k) => `<option value="${esc(k.id)}" ${k.id === v ? "selected" : ""}>${esc(k.name)}${taken.has(k.id) ? ` ${esc(t("(auf {0})", taken.get(k.id)))}` : ""}</option>`).join("")}</select>`;
      break;
    }
    case "kitPrices":
      return renderKitPrices(d);
    case "installations": {
      const rows = (v ?? []).map((inst: Item, n: number) => `<div class="inst">
        <select data-inst="${n}" data-part="boardId">${boardOptions(inst.boardId)}</select>
        <input data-inst="${n}" data-part="quantity" type="number" min="0" step="1" value="${esc(inst.quantity)}" />
        <button data-action="inst-remove" data-index="${n}" title="${t("Entfernen")}">✕</button></div>`).join("");
      if (!items("boards").length) return `<fieldset><legend>${esc(t(f.label))}</legend><small>${t("Noch keine Boards vorhanden.")}</small></fieldset>`;
      return `<fieldset><legend>${esc(t(f.label))}</legend>${rows || `<small>${t("Noch auf keinem Board installiert.")}</small><br>`}
        <button data-action="inst-add">+ Board</button><small> ${t("frei: {0}", availableSwitches(d))}</small></fieldset>`;
    }
  }
  return `<label for="${id}">${esc(t(f.label))}${"required" in f && f.required ? " *" : ""}</label>${input}`;
}

// Own element, so typing in the kit list can refresh it without losing the cursor.
function renderKitPrices(d: Item): string {
  const rows = (d.kits ?? []).map((k: string) => `<div class="inst"><span>${esc(k)}</span>
    <input data-kit-price="${esc(k)}" type="text" inputmode="decimal" value="${esc(state.rawKitPrices[k] ?? "")}" aria-label="${esc(t("Kit-Preise (EUR)"))}: ${esc(k)}" /></div>`).join("");
  return `<fieldset id="kit-prices"><legend>${t("Kit-Preise (EUR)")}</legend>${rows || `<small>${t("Noch keine Kits eingetragen.")}</small>`}</fieldset>`;
}

function renderBoardSwitches(): string {
  const all = [...items("switchSets")].sort((a, b) => String(a.name).localeCompare(String(b.name), language()));
  if (!all.length) return `<fieldset><legend>${t("Verbaute Switches")}</legend><small>${t("Noch keine Switch-Sets vorhanden.")}</small></fieldset>`;
  const rows = state.boardSwitches.map((b, n) => `<div class="inst">
    <span>${esc(itemName("switchSets", b.switchId))}</span>
    <input data-bsw="${n}" type="number" min="0" step="1" value="${b.quantity}" aria-label="${esc(t("Anzahl"))}" />
    <button data-action="bsw-remove" data-index="${n}" title="${t("Entfernen")}">✕</button></div>`).join("");
  const available = all.filter((s) => !state.boardSwitches.some((b) => b.switchId === s.id));
  return `<fieldset><legend>${t("Verbaute Switches")}</legend>${rows || `<small>${t("Noch keine Switches zugeordnet.")}</small>`}
    <select id="bsw-add" ${available.length ? "" : "disabled"}><option value="">${t("Switch hinzufügen …")}</option>${available.map((s) =>
      `<option value="${esc(s.id)}">${esc(s.name)} (${t("frei: {0}", availableSwitches(s))})</option>`).join("")}</select></fieldset>`;
}

function renderEditor(): string {
  const d = state.draft!;
  const def = KINDS[state.kind];
  const photos = photosOf(d);
  const external = externalImages(d).length;
  const mounted = state.kind === "keycapSets" && d.mountedBoardId ? `<p class="hint">${esc(t("Montiert auf {0} (im Keyboard ändern)", itemName("boards", d.mountedBoardId)))}</p>` : "";
  const pcbHint = state.kind === "boards" ? items("pcbs").filter((p) => p.mountedBoardId === d.id).map((p) => `<p class="hint">${esc(t("PCB-Eintrag: {0}", p.name))}</p>`).join("") : "";
  return `
    <header><h2>${esc(d.name || t("Neu: {0}", t(def.singular)))}${state.dirty ? " •" : ""}</h2>
      <div class="actions">
        ${state.isNew ? "" : `<button class="danger" data-action="delete">${t("Löschen")}</button>
          <button data-action="details">${t("Details")}</button>
          <button data-action="duplicate" title="${t("Strg+D / ⌘D")}">${t("Duplizieren")}</button>`}
        <button data-action="discard" ${state.dirty ? "" : "disabled"}>${t("Verwerfen")}</button>
        <button class="primary" data-action="save" title="${t("Strg+S / ⌘S")}" ${state.dirty && !state.busy ? "" : "disabled"}>${t("Speichern")}</button>
      </div></header>
    ${mounted}${pcbHint}
    <form class="fields" onsubmit="return false">${SECTIONS[state.kind].map(([title, keys]) => `<h3 class="group">${esc(t(title))}</h3>`
      + keys.map((key) => def.fields.find((f) => f.key === key)!).map((f) => `<div class="field ${f.type}">${renderField(f, d)}</div>`).join("")
      + (state.kind === "boards" && title === "Komponenten" ? `<div class="field installations">${renderBoardSwitches()}</div>` : "")).join("")}</form>
    <h3>${t("Fotos")}</h3>
    <div class="photos">${photos.map((p, n) => `<figure class="${p.id === d.mainPhotoId ? "main" : ""}" data-photo-id="${esc(p.id)}" draggable="true">
        <img data-photo="${esc(p.id)}" alt="${esc(p.name)}" role="button" tabindex="0" draggable="false" title="${t("Foto groß ansehen")}" />
        <figcaption>
          ${p.id === d.mainPhotoId ? `<span>${t("Hauptfoto")}</span>` : `<button data-action="main-photo" data-photo-id="${esc(p.id)}">${t("Als Hauptfoto")}</button>`}
          <button data-action="remove-photo" data-photo-id="${esc(p.id)}">${t("Entfernen")}</button>
          ${photos.length > 1 ? ([[-1, "◀", t("Nach vorne")], [1, "▶", t("Nach hinten")]] as const).map(([step, sign, label]) =>
            `<button data-action="move-photo" data-step="${step}" data-photo-id="${esc(p.id)}" title="${label}" aria-label="${label}" ${photos[n + step] ? "" : "disabled"}>${sign}</button>`).join("") : ""}
        </figcaption></figure>`).join("")}
    </div>
    <button data-action="add-photo">${t("Fotos hinzufügen …")}</button>
    <p class="hint">${t("Bilder auch hierher oder auf einen Eintrag der Liste ziehen, oder mit Strg+V / ⌘V einfügen.")} ${t("Große Fotos werden auf höchstens 1920 × 1080 Pixel verkleinert.")}</p>
    ${external ? `<button data-action="external-images">${t("Externe Importbilder laden ({0}) …", external)}</button>
    <p class="hint">${t("Diese Bildadressen stammen aus einem Import und werden nicht automatisch aufgerufen.")}</p>` : ""}`;
}

function renderBulk(): string {
  const def = KINDS[state.kind];
  const { enabled, values } = state.bulk;
  const names = items().filter((i) => state.selection.includes(i.id)).map((i) => String(i.name)).sort((a, b) => a.localeCompare(b, language()));
  const rows = BULK_FIELDS[state.kind].map((key) => {
    const f = def.fields.find((x) => x.key === key)!;
    const on = enabled.has(key);
    const attr = `data-bulk="${key}" ${on ? "" : "disabled"} aria-label="${esc(t(f.label))}"`;
    let input: string;
    if (f.type === "select") {
      const value = values[key] ?? f.options[0][0];
      input = `<select ${attr}>${f.options.map(([o, l]) => `<option value="${esc(o)}" ${o === value ? "selected" : ""}>${esc(t(l))}</option>`).join("")}</select>`;
    } else {
      input = comboBox(f, `type="text" ${attr} value="${esc(values[key] ?? "")}" placeholder="${t("Neuer Wert")}"`, !on);
    }
    return `<label class="check"><input type="checkbox" data-bulk-toggle="${key}" ${on ? "checked" : ""} /> ${esc(t(f.label))}</label>${input}`;
  }).join("");
  return `
    <header><h2>${esc(t("{0} {1} gemeinsam bearbeiten", state.selection.length, t(def.label)))}</h2>
      <div class="actions">
        <button data-action="csv-selection">${t("Als CSV exportieren …")}</button>
        <button data-action="bulk-cancel">${t("Abbrechen")}</button>
        <button class="primary" data-action="bulk-apply" ${enabled.size && !state.busy ? "" : "disabled"}>${t("{0} Einträge ändern", state.selection.length)}</button>
      </div></header>
    <p class="hint">${t("Nur angehakte Felder werden geändert. Ein angehaktes leeres Feld wird bei allen Einträgen geleert.")}</p>
    <form class="bulk" onsubmit="return false">${rows}</form>
    <p class="hint">${esc(names.join(", "))}</p>`;
}

async function applyBulkEdit() {
  const { enabled, values } = state.bulk;
  const changes: Record<string, string> = {};
  for (const key of enabled) {
    const f = KINDS[state.kind].fields.find((x) => x.key === key)!;
    changes[key] = values[key] ?? (f.type === "select" ? f.options[0][0] : "");
  }
  try {
    const next = unhideEntered(state.manifest!, applyBulk(state.manifest!, state.kind, state.selection, changes));
    const n = state.selection.length;
    if (await persist(next, { done: t("{0} Einträge wurden gemeinsam geändert.", n), undone: t("Die Sammelbearbeitung wurde rückgängig gemacht.") })) state.selection = [];
  } catch (e) {
    await message(t("Sammelbearbeitung abgebrochen, nichts geändert: {0}", errText(e)), { title: "Keeb Shelf", kind: "error" });
  }
  render();
}

// Ctrl/Cmd toggles a row, Shift selects the range from the last clicked row.
async function extendSelection(id: string, range: boolean) {
  if (state.selection.length < 2 && !(await confirmDiscard())) return;
  let sel = state.selection.length ? [...state.selection] : state.draft && !state.isNew ? [state.draft.id] : [];
  if (range && state.anchor) {
    const order = filtered().map((i) => i.id);
    const [a, b] = [order.indexOf(state.anchor), order.indexOf(id)].sort((x, y) => x - y);
    if (a >= 0) sel = [...new Set([...sel, ...order.slice(a, b + 1)])];
  } else {
    sel = sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id];
  }
  state.anchor = id;
  if (sel.length === 1) return openItem(items().find((i) => i.id === sel[0]) ?? null);
  state.selection = sel;
  state.bulk = { enabled: new Set(), values: {} };
  state.draft = null;
  state.dirty = false;
  render();
}

async function previewSource(id: string): Promise<string | null> {
  const photo = state.manifest?.photos.find((p) => p.id === id);
  return photo ? photoURL(photo) : null;
}

async function hydratePhotos() {
  showPreviews(app, previewSource);
  for (const img of app.querySelectorAll<HTMLImageElement>("img[data-photo]")) {
    const photo = state.manifest!.photos.find((p) => p.id === img.dataset.photo);
    if (photo) img.src = await photoURL(photo);
  }
}

// ---------- events ----------

function openItem(item: Item | null, isNew = false) {
  if (item) state.page = "inventory"; // the only page with an editor
  state.selection = [];
  state.copyOf = null;
  if (item) state.anchor = item.id;
  state.draft = item ? structuredClone(item) : null;
  state.isNew = isNew;
  state.dirty = isNew;
  const priceInput = (v: unknown) => (typeof v !== "number" ? "" : language() === "de" ? String(v).replace(".", ",") : String(v));
  state.rawPrice = priceInput(item?.[priceKey(state.kind) ?? ""]);
  state.rawKits = item?.kits ?? [];
  state.rawKitPrices = Object.fromEntries(Object.entries(item?.kitPrices ?? {}).map(([k, v]) => [k, priceInput(v)]));
  state.rawDate = item?.purchaseDate ? shortDate(item.purchaseDate) : "";
  state.boardSwitches = item && state.kind === "boards" ? items("switchSets").flatMap((s) =>
    (s.installations ?? []).filter((i: Item) => i.boardId === item.id && i.quantity > 0).map((i: Item) => ({ switchId: s.id, quantity: i.quantity }))) : [];
  render();
  if (isNew) document.getElementById("f-name")?.focus();
}

function readInput(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement) {
  const d = state.draft!;
  if (el.dataset.bsw !== undefined) {
    state.boardSwitches[Number(el.dataset.bsw)].quantity = Math.max(0, Math.trunc(Number(el.value) || 0));
  } else if (el.dataset.kitPrice !== undefined) {
    state.rawKitPrices[el.dataset.kitPrice] = el.value;
  } else if (el.dataset.inst !== undefined) {
    const inst = d.installations[Number(el.dataset.inst)];
    inst[el.dataset.part!] = el.dataset.part === "quantity" ? Math.max(0, Math.trunc(Number(el.value) || 0)) : el.value;
  } else {
    const key = el.dataset.key!;
    const field = KINDS[state.kind].fields.find((f) => f.key === key)!;
    switch (el.dataset.type) {
      case "int": setOrDelete(d, key, el.value === "" ? undefined : Number(el.value)); break;
      case "price": state.rawPrice = el.value; break;
      case "date": {
        state.rawDate = el.value;
        break;
      }
      case "bool": d[key] = (el as HTMLInputElement).checked; break;
      case "lines": d[key] = [...new Set(el.value.split("\n").map((s) => s.trim()).filter(Boolean))];
        if (key === "kits") {
          const lines = el.value.split("\n");
          state.rawKitPrices = keepKitPrices(state.rawKitPrices, state.rawKits, lines);
          state.rawKits = lines;
          document.getElementById("kit-prices")!.outerHTML = renderKitPrices(d);
        }
        break;
      case "checks": {
        const checked = [...app.querySelectorAll<HTMLInputElement>(`input[data-key="${key}"]:checked`)].map((c) => c.value);
        d[key] = field.type === "checks" ? field.options.filter((o) => checked.includes(o)) : checked;
        break;
      }
      case "select":
        if (field.type === "select" && field.omit === el.value) delete d[key];
        else d[key] = el.value;
        break;
      case "boardRef":
      case "keycapRef": setOrDelete(d, key, el.value); break;
      default: d[key] = el.value;
    }
  }
  state.edits++;
  if (!state.dirty) {
    state.dirty = true;
    // Update header buttons without re-rendering the form (keeps focus and cursor).
    for (const b of app.querySelectorAll<HTMLButtonElement>('[data-action="save"], [data-action="discard"]')) b.disabled = false;
    const h = app.querySelector(".editor h2");
    if (h) h.textContent += " •";
  }
}

app.addEventListener("input", (e) => {
  const el = e.target as HTMLInputElement;
  if (el.id === "search") {
    state.search = el.value;
    refreshList();
  } else if (el.dataset.bulk) {
    state.bulk.values[el.dataset.bulk] = el.value;
  } else if (state.draft && (el.dataset.key || el.dataset.inst !== undefined || el.dataset.bsw !== undefined || el.dataset.kitPrice !== undefined) && el.type !== "checkbox" && el.tagName !== "SELECT") {
    readInput(el);
  }
});

app.addEventListener("change", (e) => {
  const el = e.target as HTMLInputElement;
  if (el.dataset.bulkToggle) {
    const key = el.dataset.bulkToggle;
    if (el.checked) state.bulk.enabled.add(key);
    else state.bulk.enabled.delete(key);
    render();
    if (el.checked) app.querySelector<HTMLElement>(`[data-bulk="${key}"]`)?.focus();
    return;
  }
  if (el.id === "appearance") {
    localStorage.setItem(APPEARANCE_KEY, el.value);
    return applyAppearance();
  }
  if (el.id === "language") return state.busy ? render() : void changeLanguage(el.value);
  if (el.dataset.filter || el.id === "sort") {
    const q = (state.queries[state.kind] ??= emptyQuery());
    if (el.dataset.filter) q.filters[el.dataset.filter] = el.value;
    else if (el.value) { q.sort = el.value as Sort; q.column = null; }
    return render();
  }
  if (el.dataset.bulk) state.bulk.values[el.dataset.bulk] = el.value;
  if (state.draft && el.id === "bsw-add" && el.value) {
    state.boardSwitches.push({ switchId: el.value, quantity: 1 });
    state.dirty = true;
    state.edits++;
    return render();
  }
  if (state.draft && (el.dataset.key || el.dataset.inst !== undefined) && (el.type === "checkbox" || el.tagName === "SELECT")) {
    readInput(el);
    if (el.dataset.inst !== undefined) render();
  }
});

app.addEventListener("click", async (e) => {
  const target = e.target as HTMLElement;
  const button = target.closest("button");
  const row = target.closest<HTMLElement>("[data-id]");
  if (state.busy) return;

  const box = target.closest<HTMLElement>(".combo");
  if (box && button?.dataset.action === "combo") {
    const open = box.querySelector("ul");
    closeCombo();
    if (!open) openCombo(box);
    return box.querySelector("input")!.focus();
  }
  const option = target.closest<HTMLElement>(".combo li");
  if (box && option) return button ? deleteSuggestion(box, option.dataset.value!) : chooseSuggestion(box, option.dataset.value!);

  if (button?.dataset.kind) {
    const page = button.dataset.page === "gallery" ? "gallery" : "inventory";
    if ((state.page === page && button.dataset.kind === state.kind) || !(await confirmDiscard())) return;
    state.page = page;
    state.kind = button.dataset.kind as Kind;
    state.search = "";
    // Like the macOS app: filters stay per kind, a column sort ends when the kind changes.
    const q = state.queries[state.kind];
    if (q) q.column = null;
    return openItem(null);
  }
  if (button?.dataset.sort) {
    const q = (state.queries[state.kind] ??= emptyQuery());
    const key = button.dataset.sort;
    q.column = { key, desc: q.column?.key === key ? !q.column.desc : false };
    return render();
  }
  if (row && state.page === "gallery") {
    const item = items().find((i) => i.id === row.dataset.id)!;
    const photos = photosOf(item);
    return photos.length ? showPhoto(Math.max(0, photos.findIndex((p) => p.id === item.mainPhotoId)), item) : openItem(item);
  }
  if (row && !button && ((e as MouseEvent).ctrlKey || (e as MouseEvent).metaKey || (e as MouseEvent).shiftKey)) {
    return extendSelection(row.dataset.id!, (e as MouseEvent).shiftKey);
  }
  if (row && !button) {
    if (state.selection.length) return openItem(items().find((i) => i.id === row.dataset.id) ?? null);
    if (row.dataset.id === state.draft?.id || !(await confirmDiscard())) return;
    return openItem(items().find((i) => i.id === row.dataset.id) ?? null);
  }
  const photo = target.closest<HTMLElement>(".photos img");
  if (photo) return showPhoto(photosOf(state.draft!).findIndex((p) => p.id === photo.dataset.photo), state.draft!);
  switch (button?.dataset.action) {
    case "reload": return load();
    case "reset-filters": {
      const q = (state.queries[state.kind] ??= emptyQuery());
      q.filters = {};
      state.search = "";
      return render();
    }
    case "gallery":
    case "stats":
      if (state.page === button.dataset.action || !(await confirmDiscard())) return;
      state.page = button.dataset.action;
      state.draft = null;
      state.selection = [];
      state.dirty = false;
      return render();
    case "new": if (await confirmDiscard()) openItem(newItem(state.kind), true); return;
    case "save": return saveDraft();
    case "check-updates": return checkUpdates(true);
    case "install-update": return installUpdate();
    case "open-release":
      return openUrl(state.update!.url).catch((e) => message(errText(e), { title: "Keeb Shelf", kind: "error" }));
    case "undo": return undoLast();
    case "bulk-apply": return applyBulkEdit();
    case "bulk-cancel": state.selection = []; return render();
    case "discard": return openItem(state.isNew ? null : items().find((i) => i.id === state.draft?.id) ?? null);
    case "delete": return void deleteEntry(state.draft!);
    case "details": return showDetails(state.draft!.id);
    case "backups": return showBackups();
    case "about": return showAbout();
    case "csv-selection": return exportCsvFile(state.selection);
    case "duplicate": return duplicateDraft();
    case "add-photo": return addPhotos();
    case "external-images": return loadExternalImages();
    case "remove-photo": return removePhoto(button.dataset.photoId!);
    case "move-photo": {
      const ids = photosOf(state.draft!).map((p) => p.id);
      return reorderPhoto(button.dataset.photoId!, ids[ids.indexOf(button.dataset.photoId!) + Number(button.dataset.step)]);
    }
    case "main-photo": return setMainPhoto(button.dataset.photoId!);
    case "export": return exportBackup();
    case "csv-export": return exportCsvFile(filtered().map((i) => i.id)); // like the Mac: what the list shows
    case "report-xlsx": return exportXlsx();
    case "report-print": return printReport();
    case "csv-import": return importCsvFile();
    case "import": return importBackup();
    case "inst-add":
      (state.draft!.installations ??= []).push({ boardId: "", quantity: 0 });
      state.dirty = true;
      state.edits++;
      return render();
    case "bsw-remove":
      state.boardSwitches.splice(Number(button.dataset.index), 1);
      state.dirty = true;
      state.edits++;
      return render();
    case "inst-remove":
      state.draft!.installations.splice(Number(button.dataset.index), 1);
      state.dirty = true;
      state.edits++;
      return render();
  }
});

// ---------- suggestion list ----------
// Typing or ArrowDown opens it, the ▾ button shows all values. ✕ or Shift+Delete takes a value off the list.

function closeCombo() {
  for (const ul of app.querySelectorAll(".combo ul")) {
    const input = ul.parentElement!.querySelector("input")!;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-controls");
    input.removeAttribute("aria-activedescendant");
    ul.remove();
  }
}

function openCombo(box: HTMLElement, filter = "") {
  closeCombo();
  const field = KINDS[state.kind].fields.find((f) => f.key === box.dataset.combo)!;
  const wanted = filter.trim().toLowerCase();
  const values = suggestions(field).filter((v) => v.toLowerCase().includes(wanted));
  if (!values.length || (values.length === 1 && values[0] === filter)) return;
  const remove = esc(t("Aus der Liste löschen (Umschalt+Entf)"));
  box.insertAdjacentHTML("beforeend", `<ul id="combo-list" role="listbox">${values.map((v, n) =>
    `<li id="combo-${n}" role="option" aria-selected="false" data-value="${esc(v)}"><span>${esc(v)}</span><button type="button" tabindex="-1" title="${remove}" aria-label="${remove}">✕</button></li>`).join("")}</ul>`);
  const input = box.querySelector("input")!;
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-controls", "combo-list");
  box.querySelector("ul")!.scrollIntoView({ block: "nearest" });
}

function chooseSuggestion(box: HTMLElement, value: string) {
  const input = box.querySelector("input")!;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  closeCombo();
  input.focus();
}

async function deleteSuggestion(box: HTMLElement, value: string) {
  const key = box.dataset.combo!;
  const field = KINDS[state.kind].fields.find((f) => f.key === key)!;
  await persist(hideValue(state.manifest!, state.kind, field, value), {
    done: t("„{0}“ wurde aus der Liste gelöscht. Vorhandene Einträge behalten den Wert.", value),
    undone: t("„{0}“ steht wieder in der Liste.", value),
  });
  render();
  // Stays open, so several values can be deleted in a row.
  const again = app.querySelector<HTMLElement>(`.combo[data-combo="${key}"]`);
  if (again) openCombo(again);
  app.querySelector<HTMLInputElement>(`[data-key="${key}"], [data-bulk="${key}"]`)?.focus({ preventScroll: true });
}

app.addEventListener("input", (e) => {
  const box = (e.target as HTMLElement).closest<HTMLElement>(".combo");
  if (box) openCombo(box, (e.target as HTMLInputElement).value);
});

// The field keeps the focus while the list is used with the mouse.
app.addEventListener("mousedown", (e) => {
  if ((e.target as HTMLElement).closest(".combo ul, .combo > button")) e.preventDefault();
});

app.addEventListener("focusout", (e) => {
  if ((e.target as HTMLElement).closest(".combo")) closeCombo();
});

app.addEventListener("keydown", (e) => {
  const input = e.target as HTMLElement;
  const box = input.closest<HTMLElement>(".combo");
  if (!box || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  const options = [...box.querySelectorAll<HTMLElement>("li")];
  const active = options.findIndex((o) => o.ariaSelected === "true");
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!options.length) return openCombo(box);
    const next = options[e.key === "ArrowDown" ? (active + 1) % options.length : (active <= 0 ? options.length : active) - 1];
    for (const o of options) o.ariaSelected = String(o === next);
    input.setAttribute("aria-activedescendant", next.id);
    next.scrollIntoView({ block: "nearest" });
  } else if (e.key === "Escape" && options.length) {
    e.preventDefault();
    closeCombo();
  } else if (active >= 0 && e.key === "Enter") {
    e.preventDefault();
    chooseSuggestion(box, options[active].dataset.value!);
  } else if (active >= 0 && e.key === "Delete" && e.shiftKey) {
    e.preventDefault();
    if (!e.repeat && !state.busy) void deleteSuggestion(box, options[active].dataset.value!);
  }
});

// Arrow keys, Home and End move through the list; Enter or Space works like a click, also with Ctrl/Shift.
app.addEventListener("keydown", (e) => {
  const target = e.target as HTMLElement;
  if (!target.matches("#items [data-id], .photos img")) return;
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    if (!e.repeat) target.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey }));
    return;
  }
  if (!target.dataset.id || e.ctrlKey || e.metaKey || e.altKey) return;
  const entries = [...app.querySelectorAll<HTMLElement>("#items [data-id]")];
  const gallery = app.querySelector(".gallery");
  const perRow = gallery ? getComputedStyle(gallery).gridTemplateColumns.split(" ").length : 1;
  const steps: Record<string, number> = { ArrowUp: -perRow, ArrowDown: perRow, Home: -Infinity, End: Infinity, ...(gallery ? { ArrowLeft: -1, ArrowRight: 1 } : {}) };
  const step = steps[e.key];
  if (step === undefined) return;
  e.preventDefault();
  const index = entries.indexOf(target) + step;
  const next = entries[Number.isFinite(step) ? index : step < 0 ? 0 : entries.length - 1];
  if (!next) return;
  for (const el of entries) el.tabIndex = el === next ? 0 : -1;
  next.focus();
});

// Ctrl/Cmd+S saves, +N starts a new entry, +F goes to the search field.
document.addEventListener("keydown", async (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || !state.manifest || state.page === "stats" || document.querySelector("dialog[open]")) return;
  const key = e.key.toLowerCase();
  if (!["s", "n", "f"].includes(key)) return;
  e.preventDefault();
  if (e.repeat || state.busy) return;
  if (key === "f") document.querySelector<HTMLInputElement>("#search")?.select();
  else if (key === "s") { if (state.draft && state.dirty) await saveDraft(); }
  else if (await confirmDiscard()) openItem(newItem(state.kind), true);
});

// Ctrl/Cmd+1–7 opens a section, with Shift 1–5 a new entry in it. The key position counts, because Shift changes the character.
document.addEventListener("keydown", async (e) => {
  const number = Number(/^Digit([1-7])$/.exec(e.code)?.[1]);
  if (!number || !(e.ctrlKey || e.metaKey) || e.altKey || !state.manifest || document.querySelector("dialog[open]")) return;
  const kind = KIND_ORDER[number - 1];
  if (e.shiftKey && !kind) return;
  e.preventDefault();
  if (e.repeat || state.busy) return;
  if (!e.shiftKey) return app.querySelectorAll<HTMLElement>(".sidebar .nav")[number - 1].click();
  if (!(await confirmDiscard())) return;
  if (kind !== state.kind) state.search = "";
  state.page = "inventory";
  state.kind = kind;
  openItem(newItem(kind), true);
});

// Ctrl/Cmd+Z undoes the last deletion, bulk edit or CSV import; text fields keep their own undo.
// In the large view only the arrow keys work.
document.addEventListener("keydown", (e) => {
  const target = e.target as HTMLElement;
  if (viewer.open) {
    if (e.key === "ArrowLeft") showPhoto(viewerIndex - 1);
    if (e.key === "ArrowRight") showPhoto(viewerIndex + 1);
    return;
  }
  if (detailDialog.open) {
    if (e.key === "ArrowLeft") stepDetails(-1);
    if (e.key === "ArrowRight") stepDetails(1);
    return;
  }
  if (reportScope.open || backupDialog.open || aboutDialog.open) return;
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z" && state.undo
    && !target.closest("input, textarea, select")) {
    e.preventDefault();
    undoLast();
  } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "d" && state.page === "inventory" && !state.busy) {
    e.preventDefault();
    duplicateDraft();
  }
});

// Pasting an image (Ctrl/Cmd+V) adds it to the open entry. In a text field only when the clipboard
// holds no text, so pasting text keeps working.
document.addEventListener("paste", (e) => {
  if (document.querySelector("dialog[open]") || state.page !== "inventory" || !state.draft || state.selection.length > 1 || !e.clipboardData) return;
  const files = [...e.clipboardData.items]
    .filter((i) => i.kind === "file" && i.type.startsWith("image/"))
    .map((i) => i.getAsFile())
    .filter((f): f is File => f !== null);
  if (!files.length) return;
  if ((e.target as HTMLElement).closest?.("input, textarea") && e.clipboardData.types.includes("text/plain")) return;
  e.preventDefault();
  lastImagePaste = Date.now();
  addPhotosTo(state.draft.id, files.map(fromFile));
});

// Image files copied in the Windows Explorer or a Linux file manager reach the paste event without
// image data, and on Linux a copied image does not either. So after Ctrl+V outside text fields the
// app asks Rust for the copied file paths, then (Linux) for the copied image.
let lastImagePaste = 0;
document.addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]") || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "v") return;
  if ((e.target as HTMLElement).closest("input, textarea, select") || state.page !== "inventory" || !state.draft || state.selection.length > 1) return;
  const pressed = Date.now();
  setTimeout(async () => {
    if (lastImagePaste >= pressed) return;
    const paths = (await invoke<string[]>("clipboard_files").catch(() => [] as string[]))
      .filter((p) => /\.(jpe?g|png|webp|gif|hei[cf])$/i.test(p));
    if (!state.draft) return;
    if (paths.length) return addPhotosTo(state.draft.id, paths.map(fromPath));
    const png = await invoke<ArrayBuffer>("clipboard_image").catch(() => null);
    if (png?.byteLength) addPhotosTo(state.draft.id, [fromFile(new File([png], "clipboard.png", { type: "image/png" }))]);
  }, 150);
});

// Files dragged from Explorer/Finder/file manager onto a list entry or the open entry. Plain HTML
// drag & drop (Tauri's own handler is off: dragDropEnabled in tauri.conf.json), so the target is the
// element under the pointer on every platform, without converting window coordinates.
const draggingFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");

// Photos of the open entry are sorted by dragging one onto another. The own type tells them from files.
const PHOTO_DRAG = "application/x-keeb-shelf-photo";
const photoUnder = (e: DragEvent) => (e.target as Element).closest<HTMLElement>("figure[data-photo-id]");

window.addEventListener("dragstart", (e) => {
  const figure = (e.target as Element).closest?.<HTMLElement>("figure[data-photo-id]");
  if (!figure) return;
  e.dataTransfer!.setData(PHOTO_DRAG, figure.dataset.photoId!);
  e.dataTransfer!.effectAllowed = "move";
});
window.addEventListener("dragend", () => markDrop(null));

window.addEventListener("dragover", (e) => {
  if (e.dataTransfer?.types.includes(PHOTO_DRAG)) {
    const figure = photoUnder(e);
    if (figure) e.preventDefault();
    return markDrop(figure);
  }
  if (!draggingFiles(e)) return;
  e.preventDefault(); // otherwise the webview would open the file
  const target = dropTarget(e.target as Element);
  e.dataTransfer!.dropEffect = target ? "copy" : "none";
  markDrop(target?.el ?? null);
});

window.addEventListener("dragleave", (e) => {
  if (!e.relatedTarget) markDrop(null);
});

window.addEventListener("drop", (e) => {
  if (e.dataTransfer?.types.includes(PHOTO_DRAG)) {
    e.preventDefault();
    markDrop(null);
    return void reorderPhoto(e.dataTransfer.getData(PHOTO_DRAG), photoUnder(e)?.dataset.photoId);
  }
  if (!draggingFiles(e)) return;
  e.preventDefault();
  const target = dropTarget(e.target as Element);
  markDrop(null);
  if (target) addPhotosTo(target.id, [...e.dataTransfer!.files].map(fromFile));
});

getCurrentWindow().onCloseRequested(async (event) => {
  if (!state.dirty) return;
  event.preventDefault();
  if (await confirmDiscard()) await getCurrentWindow().destroy();
});

// The daily backup runs beside the page and reports when it is done.
const backupFinished = () => refreshBackupStatus().then(() => { if (state.manifest) render(); renderBackups(); }).catch(() => {});
applyAppearance();
listen("backup-finished", backupFinished).catch(() => {}).then(load).then(() => claimDataFolder().catch(() => {})).then(() => {
  const last = Number(localStorage.getItem(LAST_CHECK_KEY)) || null;
  if (checkDue(last)) checkUpdates(false);
});
