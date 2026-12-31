// Values the user deleted from the suggestion list of a field. They are stored in the manifest's "lists"
// as "hidden.<list>", the same place and names as in the macOS app, so they survive a backup in both
// directions. Entries that use a deleted value keep it.

import { KINDS, KIND_ORDER, type Field, type Kind } from "./fields.ts";
import type { Manifest } from "./relations.ts";

type Item = Record<string, any>;

// Names of the lists in the macOS app; fields it has no list for get "<kind>.<field>".
const MAC_LISTS: Record<Kind, Record<string, string>> = {
  boards: {
    manufacturer: "manufacturers", format: "formats", color: "boardColors", weightMaterial: "boardWeightMaterials",
    purchaseShop: "boardShops", mounting: "boardMountings", caseMaterial: "boardCaseMaterials", layout: "boardLayouts",
    plate: "plates", sparePlates: "plates", pcb: "pcbs", stabs: "stabs", stabMount: "boardStabMounts",
  },
  keycapSets: { manufacturer: "keycapManufacturers", profile: "keycapProfiles", material: "keycapMaterials", status: "keycapStatuses" },
  artisanSets: { manufacturer: "artisanManufacturers", profile: "artisanProfiles", material: "artisanMaterials", status: "artisanStatuses" },
  switchSets: {
    name: "switchNames", switchType: "switchTypes", topHousingMaterial: "switchTopHousingMaterials",
    bottomHousingMaterial: "switchBottomHousingMaterials", stemMaterial: "switchStemMaterials",
    springLength: "switchSpringLengths", springType: "switchSpringTypes", preTravel: "switchPreTravels",
    totalTravel: "switchTotalTravels", operatingForce: "switchOperatingForces", bottomOutForce: "switchBottomOutForces",
  },
  pcbs: { manufacturer: "pcbManufacturers", format: "pcbFormats", firmware: "pcbFirmwares", connection: "pcbConnections", sourceShop: "pcbShops" },
};

function listKey(kind: Kind, field: Field): string {
  return ("list" in field && field.list) || MAC_LISTS[kind][field.key] || `${kind}.${field.key}`;
}

const hiddenKey = (kind: Kind, field: Field) => `hidden.${listKey(kind, field)}`;

// Upper/lower case and accents do not matter, like in the macOS app.
const same = (v: string) => v.trim().normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function hiddenValues(m: Manifest, kind: Kind, field: Field): (value: string) => boolean {
  const hidden = new Set(((m.lists?.[hiddenKey(kind, field)] ?? []) as string[]).map(same));
  return (value) => hidden.has(same(value));
}

export function hideValue(m: Manifest, kind: Kind, field: Field, value: string): Manifest {
  const next: Manifest = structuredClone(m);
  const lists = (next.lists ??= {});
  const key = listKey(kind, field);
  if (lists[key]) lists[key] = lists[key].filter((v: string) => same(v) !== same(value));
  if (!hiddenValues(next, kind, field)(value)) (lists[hiddenKey(kind, field)] ??= []).push(value);
  return next;
}

// Entering a deleted value again puts it back on the list. Saving an entry that still has it does not.
export function unhideEntered(before: Manifest, next: Manifest): Manifest {
  for (const kind of KIND_ORDER) {
    const old = new Map(((before[kind] ?? []) as Item[]).map((i) => [i.id, i]));
    for (const field of KINDS[kind].fields) {
      const key = hiddenKey(kind, field);
      if (field.type !== "text" || !next.lists?.[key]) continue;
      const entered = new Set<string>();
      for (const item of (next[kind] ?? []) as Item[]) {
        const value = same(String(item[field.key] ?? ""));
        if (value && value !== same(String(old.get(item.id)?.[field.key] ?? ""))) entered.add(value);
      }
      const left = next.lists[key].filter((v: string) => !entered.has(same(v)));
      if (left.length) next.lists[key] = left;
      else delete next.lists[key];
    }
  }
  return next;
}
