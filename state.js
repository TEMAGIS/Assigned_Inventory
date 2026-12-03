// Shared in-memory state + small helpers used by every module.
import { CONFIG } from "./config.js";
import { editableGroups } from "./permissions.js";
import { esc } from "./shared/util.js";

export const I = CONFIG.INV;
export const U = CONFIG.USR;

export const S = {
  me: null, // the signed-in person's Users row (plain object)
  profile: null,
  users: [], // Users rows (plain objects with _oid)
  inv: [], // Inventory rows (plain objects with _oid, _geom)
  usersByEdison: new Map(),
  invByOid: new Map(),
  oid: { inv: "OBJECTID", usr: "OBJECTID" },
  blankHidden: 0,
  readonly: false,
  tab: "inv",
  activity: { url: "", listsUrl: "", serviceUrl: "", rows: [], ready: false, error: "" },
  viewOnly: false, // true when the data comes from the view-only copies
  usersHasOwnerField: false,
  invFields: new Map(), // Inventory layer fields by name (filled at start-up; empty if the schema couldn't be read)
  propertyOwners: [], // [{code, name}] from the Inventory layer's property_owner domain
  ownerDomainEditable: false,
  audit: { url: "", rows: [], byTag: new Map(), ready: false, error: "" },
  deploy: { rows: [], byTag: new Map(), ready: false, error: "" }, // current + past deployments of tagged items (see mobilize.js)
  problems: { url: "", confUrl: "", serviceUrl: "", rows: [], conf: [], ready: false, error: "" },
  lists: { section: [], category: [], status: [], stored: {}, regions: [] },
  render: {}, // tab -> render fn
  actions: {}, // cross-module calls (openDrawer, refresh…)
};

// ---------- people ----------
export const fullName = (u) =>
  (u && (u[U.full] || [u[U.first], u[U.last]].filter(Boolean).join(" ") || u[U.email] || u[U.edison])) || "";
export const userById = (id) => (id ? S.usersByEdison.get(String(id)) || null : null);
export const personName = (id) => (id ? fullName(userById(id)) || `Unknown (${id})` : "");
export const isUserActive = (u) => ["yes", "y", "true"].includes(String(u[U.active] || "").trim().toLowerCase());
export const initials = (name) =>
  String(name || "?").split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "?";

export function reindexUsers() {
  S.usersByEdison = new Map(S.users.filter((u) => u[U.edison]).map((u) => [String(u[U.edison]), u]));
}
export function reindexInv() {
  S.invByOid = new Map(S.inv.map((r) => [r._oid, r]));
}

// ---------- inventory ----------
const SKIP_TYPES = /OID|GlobalID|Geometry|Date|Blob|Raster/;
/** Finds the live field for each optional item field in CONFIG.INV_FIELD_MATCH (see config.js). */
export function resolveOptionalInvFields(fields) {
  S.invFields = new Map((fields || []).map((f) => [f.name, f]));
  if (!S.invFields.size) return; // schema unreadable: keep the configured names
  for (const [key, pattern] of Object.entries(CONFIG.INV_FIELD_MATCH || {})) {
    if (S.invFields.has(I[key])) continue;
    const re = new RegExp(pattern, "i");
    const used = new Set(Object.entries(I).filter(([k]) => k !== key).map(([, v]) => v));
    const hit = fields.find((f) => !used.has(f.name) && !SKIP_TYPES.test(f.type || "") && (re.test(f.name) || re.test(f.alias || "")));
    console.info(`[schema check] Inventory "${key}": ${hit ? `using field ${hit.name} (${hit.alias || hit.name})` : `no field named ${I[key]} or matching /${pattern}/, so it is hidden`}`);
    I[key] = hit ? hit.name : "";
  }
}
/** True when the Inventory layer has this field (or the schema couldn't be read, so assume it does). */
export const hasInvField = (f) => !!f && (!S.invFields.size || S.invFields.has(f));
const isNumericField = (f) => /Integer|Double|Single/.test(S.invFields.get(f)?.type || "");
/** Converts a form value to what the field stores ("" → null for number fields). */
export const invFieldValue = (f, v) => (isNumericField(f) ? (v === "" ? null : Number(v)) : v);
/** A text box, or a dropdown when the field has a coded-value domain (or fallback choices are given). The current value is always kept. */
export function invFieldControl(f, value, attrs, fallbackChoices = null) {
  const info = S.invFields.get(f);
  const cv = info?.domain?.codedValues;
  const cur = value == null ? "" : String(value);
  const list = cv ? dedupeChoices(f, cv, cur) : fallbackChoices ? fallbackChoices.map((c) => ({ code: String(c), name: String(c) })) : null;
  if (list) {
    if (cur && !list.some((o) => o.code === cur)) list.push({ code: cur, name: cur });
    return `<select ${attrs}><option value="">—</option>${list.map((o) => `<option value="${esc(o.code)}" ${o.code === cur ? "selected" : ""}>${esc(o.name)}</option>`).join("")}</select>`;
  }
  return `<input ${attrs} value="${esc(cur)}"${isNumericField(f) ? ' type="number"' : info?.length ? ` maxlength="${info.length}"` : ""} />`;
}
/**
 * A domain can list the same label twice under different codes (e.g. after a Survey123 form was
 * republished). Show each label once: the item's own code if it is one of them (so saving never
 * changes it silently), otherwise the code most items already use.
 */
function dedupeChoices(f, codedValues, cur) {
  const uses = new Map();
  for (const r of S.inv) { const v = r[f]; if (v != null && v !== "") uses.set(String(v), (uses.get(String(v)) || 0) + 1); }
  const byLabel = new Map();
  for (const c of codedValues) {
    const o = { code: String(c.code), name: String(c.name) };
    const key = o.name.trim().toLowerCase();
    const best = byLabel.get(key);
    if (!best) { byLabel.set(key, o); continue; }
    if (best.code === cur) continue;
    if (o.code === cur || (uses.get(o.code) || 0) > (uses.get(best.code) || 0)) byLabel.set(key, o);
  }
  return [...byLabel.values()];
}

/** Display text for a field value (the coded-value name when the field has a domain). */
export function invFieldText(f, value) {
  if (value == null || value === "") return "";
  const cv = S.invFields.get(f)?.domain?.codedValues;
  const hit = cv && cv.find((c) => String(c.code) === String(value));
  return hit ? String(hit.name) : String(value);
}
const INV_BLANK_FIELDS = [I.tag, I.serial, I.item, I.make, I.model, I.category, I.description];
export const isBlankRow = (r) => INV_BLANK_FIELDS.every((f) => !String(r[f] || "").trim());
export const isRetired = (r) => new RegExp(CONFIG.STATUS_RETIRED_PATTERN, "i").test(String(r[I.status] || ""));
export const needsAttention = (r) => new RegExp(CONFIG.STATUS_ATTENTION_PATTERN, "i").test(String(r[I.status] || ""));
export const itemTitle = (r) => String(r[I.item] || r[I.category] || r[I.description] || "Item");
export const itemMakeModel = (r) => [r[I.make], r[I.model]].filter(Boolean).join(" ");
export const placeText = (r) => [r[I.place], r[I.room]].filter(Boolean).join(" · ") || r[I.region] || "";
export const groupsFor = (row) => editableGroups(row, S.me);

/** Rows that count as real inventory (placeholder blanks hidden). */
export const realInv = () => S.inv.filter((r) => !isBlankRow(r));

// ---------- dates (ArcGIS stores dates as UTC ms; the Editor stored date-only values at UTC midnight) ----------
export const ymdToMs = (ymd) => (ymd ? Date.parse(ymd + "T00:00:00Z") : null);
export const msToYmd = (ms) => (ms ? new Date(Number(ms)).toISOString().slice(0, 10) : "");
export const todayYmd = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export const fmtYmd = (ms) => {
  if (!ms) return "";
  return new Date(Number(ms)).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
};

// ---------- dropdown suggestion lists: stored list values first, then anything seen in the data ----------
const uniqSorted = (arr) => Array.from(new Set(arr.map((v) => String(v || "").trim()).filter(Boolean)));
export function sectionOptions() {
  const stored = S.lists.section.length ? S.lists.section : CONFIG.SECTIONS;
  return uniqSorted([...stored, ...S.users.map((u) => u[U.section])]);
}
export function categoryOptions() {
  const stored = S.lists.category.length ? S.lists.category : CONFIG.CATEGORIES;
  return uniqSorted([...stored, ...S.inv.map((r) => r[I.category])]).sort((a, b) => a.localeCompare(b));
}
export function statusOptions() {
  const stored = S.lists.status.length ? S.lists.status : CONFIG.STATUS_DEFAULTS;
  return uniqSorted([...stored, ...S.inv.map((r) => r[I.status])]);
}
/** Region offices: the saved list (Settings), else the defaults in config.js. */
export const regionList = () => (S.lists.regions && S.lists.regions.length
  ? S.lists.regions
  : CONFIG.REGIONS.map((name) => ({ name, ...(CONFIG.REGION_LOCATION_PRESETS[name] || {}) })));
export const regionOptions = () => regionList().map((r) => r.name);
export const regionPreset = (name) => regionList().find((r) => r.name === name) || null;

// ---------- property owners ----------
export const ownerName = (code) => {
  const c = String(code ?? "").trim();
  if (!c) return "";
  const hit = S.propertyOwners.find((o) => String(o.code).trim().toLowerCase() === c.toLowerCase());
  return hit ? String(hit.name).trim() : c;
};
export const ownerOptions = () => {
  const have = new Set(S.propertyOwners.map((o) => String(o.code).trim().toLowerCase()));
  const extra = [...new Set(S.inv.map((r) => String(r[I.propertyOwner] || "").trim()).filter(Boolean))]
    .filter((c) => !have.has(c.toLowerCase())).map((c) => ({ code: c, name: c }));
  return [...S.propertyOwners, ...extra];
};
