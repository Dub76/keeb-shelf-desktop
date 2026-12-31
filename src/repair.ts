// A damaged or foreign backup can hold any JSON value in any field, and one wrong type is enough
// to break a whole page. Runs once after loading, so the rest of the app can rely on the types.

import { KINDS, KIND_ORDER } from "./fields.ts";
import type { Kind } from "./fields.ts";
import { statusKey } from "./csv.ts";
import { t } from "./i18n.ts";
import { parsePrice } from "./relations.ts";
import type { Manifest } from "./relations.ts";

type Item = Record<string, any>;

// Stored fields without an input in the editor.
const HIDDEN: Record<string, string> = {
  mainPhotoId: "text", photoIds: "lines", importWarnings: "lines", externalImageUrls: "lines", coverUrl: "text",
  keycaps: "text", switches: "text", createdAt: "date", updatedAt: "date",
};

const isRecord = (v: unknown): v is Item => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined);
const amount = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" ? parsePrice(v) : undefined);
const lines = (v: unknown) => (Array.isArray(v) ? v : [v]).map(text).filter((x) => x !== undefined);

// The value in the type the app works with, undefined if it cannot be read.
function readable(type: string, v: unknown): unknown {
  switch (type) {
    case "int": { const n = amount(v); return Number.isInteger(n) ? n : undefined; }
    case "price": return amount(v);
    case "date": return typeof v === "number" ? v : undefined;
    case "bool": return typeof v === "boolean" ? v : undefined;
    case "lines": case "checks": { const list = lines(v); return list.length || Array.isArray(v) ? list : undefined; }
    case "installations": return Array.isArray(v) ? v.filter((i) => isRecord(i) && typeof i.boardId === "string") : undefined;
    case "kitPrices": return isRecord(v) ? Object.fromEntries(Object.entries(v).map(([k, p]) => [k, amount(p)]).filter(([, p]) => p !== undefined)) : undefined;
    default: return text(v);
  }
}

function repairItem(kind: Kind, item: Item) {
  const labels = new Map(KINDS[kind].fields.map((f) => [f.key, f.label]));
  const types = { ...HIDDEN, ...Object.fromEntries(KINDS[kind].fields.map((f) => [f.key, f.type])) };
  const lost: string[] = [];
  for (const [key, type] of Object.entries(types)) {
    const old = item[key];
    if (old === undefined) continue;
    const value = readable(type, old);
    if (value === undefined) delete item[key];
    else item[key] = value;
    const before = JSON.stringify(old);
    // Values entered by the user are not dropped silently.
    if (labels.has(key) && !["null", "{}", "[]"].includes(before) && (value === undefined || (typeof old === "object" && JSON.stringify(value) !== before))) {
      lost.push(t("Unlesbarer Wert bei „{0}“: {1}", t(labels.get(key)!), before.slice(0, 500)));
    }
  }
  item.name ??= "";
  // The status of keycap sets was free text once; a typed "Vorhanden" becomes the matching board status.
  if (kind === "keycapSets" && item.status) item.status = statusKey(item.status) ?? item.status;
  const notes = kind === "boards" ? "remark" : "notes";
  if (lost.length) item[notes] = [item[notes], ...lost].filter(Boolean).join("\n");
}

export function repair(m: Manifest): Manifest {
  if (!isRecord(m.meta)) m.meta = {};
  m.lists = isRecord(m.lists) ? Object.fromEntries(Object.entries(m.lists).map(([k, v]) => [k, Array.isArray(v) ? lines(v) : []])) : {};
  if (!Array.isArray(m.photos)) m.photos = [];
  for (const kind of KIND_ORDER) {
    if (kind !== "pcbs") m[kind] ??= [];
    for (const item of m[kind] ?? []) repairItem(kind, item);
  }
  return m;
}
