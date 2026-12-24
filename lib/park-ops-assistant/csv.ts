/**
 * CSV parse, column-mapping validation, and row mapping for the owner
 * assistant (#90 slice 2). Excel workbooks are rejected.
 */

import {
  PARK_OPS_CSV_MAX_BYTES,
  PARK_OPS_CSV_MAX_COLUMNS,
  PARK_OPS_CSV_MAX_ROWS,
  PARK_OPS_CSV_SAMPLE_ROWS,
} from "@/lib/park-ops-assistant/limits";
import { isUuid } from "@/lib/is-uuid";

export const CSV_KINDS = ["pricing", "availability"] as const;
export type CsvKind = (typeof CSV_KINDS)[number];

export const PRICING_FIELDS = [
  "site_id",
  "site_name",
  "price_per_night_base",
  "pricing_rules",
] as const;

export const AVAILABILITY_FIELDS = [
  "op",
  "site_id",
  "site_name",
  "block_id",
  "starts_on",
  "ends_on",
  "note",
] as const;

export type PricingField = (typeof PRICING_FIELDS)[number];
export type AvailabilityField = (typeof AVAILABILITY_FIELDS)[number];
export type CsvField = PricingField | AvailabilityField;

export type CsvTable = {
  headers: string[];
  rows: string[][];
};

export type CsvInspectFailure = {
  ok: false;
  reason:
    | "not_csv"
    | "too_large"
    | "too_many_rows"
    | "too_many_columns"
    | "empty"
    | "invalid_csv";
};

export type CsvInspectSuccess = {
  ok: true;
  headers: string[];
  sampleRows: string[][];
  rowCount: number;
  suggestedKind: CsvKind;
  suggestedMapping: Record<string, string>;
};

export type SiteRef = { id: string; name: string };

const HEADER_ALIASES: Record<string, CsvField> = {
  site_id: "site_id",
  siteid: "site_id",
  site_uuid: "site_id",
  site_name: "site_name",
  sitename: "site_name",
  site: "site_name",
  name: "site_name",
  price_per_night_base: "price_per_night_base",
  price_per_night: "price_per_night_base",
  nightly_price: "price_per_night_base",
  price: "price_per_night_base",
  pricing_rules: "pricing_rules",
  rules: "pricing_rules",
  op: "op",
  operation: "op",
  action: "op",
  block_id: "block_id",
  blockid: "block_id",
  block: "block_id",
  starts_on: "starts_on",
  start_date: "starts_on",
  starts: "starts_on",
  start: "starts_on",
  ends_on: "ends_on",
  end_date: "ends_on",
  ends: "ends_on",
  end: "ends_on",
  note: "note",
  notes: "note",
};

function normalizeHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function isCsvFilename(filename: string): boolean {
  return filename.trim().toLowerCase().endsWith(".csv");
}

export function looksLikeSpreadsheet(bytes: Uint8Array): boolean {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const third = bytes[2];
    const fourth = bytes[3];
    // ZIP local file, empty archive, or spanned archive. "PK" alone is text.
    if (
      (third === 0x03 && fourth === 0x04) ||
      (third === 0x05 && fourth === 0x06) ||
      (third === 0x07 && fourth === 0x08)
    ) {
      return true;
    }
  }
  // Legacy OLE compound document used by .xls.
  return (
    bytes.length >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  );
}

export function looksLikeBinaryText(text: string): boolean {
  return text.includes("\u0000") || text.includes("\uFFFD");
}

/** Parse RFC 4180-style CSV. Returns null when quotes are unbalanced. */
export function parseCsv(text: string): CsvTable | null {
  const source = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (inQuotes) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      // RFC 4180 starts a quoted field only at the beginning of the field.
      // A quote inside an unquoted cell, such as 12" pad, stays literal.
      if (field.length === 0) inQuotes = true;
      else field += char;
      continue;
    }
    if (char === ",") {
      row.push(field);
      field = "";
      continue;
    }
    if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
      continue;
    }
    field += char;
  }

  if (inQuotes) return null;
  row.push(field);
  if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  if (rows.length === 0) return { headers: [], rows: [] };

  const headers = rows[0].map((header) => header.trim());
  return { headers, rows: rows.slice(1) };
}

export function suggestKind(headers: string[]): CsvKind {
  const fields = new Set(
    headers
      .map((header) => HEADER_ALIASES[normalizeHeader(header)])
      .filter((field): field is CsvField => field != null),
  );
  if (fields.has("op") || fields.has("starts_on") || fields.has("block_id")) {
    return "availability";
  }
  return "pricing";
}

export function suggestMapping(
  headers: string[],
  kind: CsvKind,
): Record<string, string> {
  const allowed = new Set<string>(
    kind === "pricing" ? PRICING_FIELDS : AVAILABILITY_FIELDS,
  );
  const mapping: Record<string, string> = {};
  const used = new Set<string>();
  for (const header of headers) {
    const field = HEADER_ALIASES[normalizeHeader(header)];
    if (!field || !allowed.has(field) || used.has(field)) continue;
    mapping[field] = header;
    used.add(field);
  }
  return mapping;
}

export function inspectCsvUpload(input: {
  filename: string;
  text: string;
  byteLength: number;
}): CsvInspectSuccess | CsvInspectFailure {
  if (!isCsvFilename(input.filename)) {
    return { ok: false, reason: "not_csv" };
  }
  if (input.byteLength > PARK_OPS_CSV_MAX_BYTES) {
    return { ok: false, reason: "too_large" };
  }
  const encoded = new TextEncoder().encode(input.text);
  if (looksLikeSpreadsheet(encoded) || looksLikeBinaryText(input.text)) {
    return { ok: false, reason: "not_csv" };
  }
  if (encoded.byteLength > PARK_OPS_CSV_MAX_BYTES) {
    return { ok: false, reason: "too_large" };
  }

  const table = parseCsv(input.text);
  if (!table) return { ok: false, reason: "invalid_csv" };
  if (table.headers.length === 0 || table.rows.length === 0) {
    return { ok: false, reason: "empty" };
  }
  if (table.headers.length > PARK_OPS_CSV_MAX_COLUMNS) {
    return { ok: false, reason: "too_many_columns" };
  }
  if (table.rows.length > PARK_OPS_CSV_MAX_ROWS) {
    return { ok: false, reason: "too_many_rows" };
  }
  if (table.headers.some((header) => header === "")) {
    return { ok: false, reason: "invalid_csv" };
  }
  if (new Set(table.headers).size !== table.headers.length) {
    return { ok: false, reason: "invalid_csv" };
  }

  const suggestedKind = suggestKind(table.headers);
  return {
    ok: true,
    headers: table.headers,
    sampleRows: table.rows.slice(0, PARK_OPS_CSV_SAMPLE_ROWS),
    rowCount: table.rows.length,
    suggestedKind,
    suggestedMapping: suggestMapping(table.headers, suggestedKind),
  };
}

export type MappingIssue =
  | "unknown_kind"
  | "unknown_header"
  | "duplicate_field"
  | "missing_site"
  | "missing_pricing_value"
  | "missing_op"
  | "missing_availability_target";

export function validateColumnMapping(
  kind: string,
  headers: string[],
  mapping: Record<string, string>,
): MappingIssue | null {
  if (kind !== "pricing" && kind !== "availability") return "unknown_kind";
  const allowed = new Set<string>(
    kind === "pricing" ? PRICING_FIELDS : AVAILABILITY_FIELDS,
  );
  const headerSet = new Set(headers);
  const seenHeaders = new Set<string>();

  for (const [field, header] of Object.entries(mapping)) {
    if (!allowed.has(field)) return "unknown_header";
    if (!headerSet.has(header)) return "unknown_header";
    if (seenHeaders.has(header)) return "duplicate_field";
    seenHeaders.add(header);
  }

  if (kind === "pricing") {
    if (!mapping.site_id && !mapping.site_name) return "missing_site";
    if (!mapping.price_per_night_base && !mapping.pricing_rules) {
      return "missing_pricing_value";
    }
    return null;
  }

  if (!mapping.op) return "missing_op";
  if (!mapping.block_id && !mapping.site_id && !mapping.site_name) {
    return "missing_availability_target";
  }
  return null;
}

function cell(
  headers: string[],
  row: string[],
  header: string | undefined,
): string {
  if (!header) return "";
  const index = headers.indexOf(header);
  if (index < 0) return "";
  return (row[index] ?? "").trim();
}

function resolveSiteId(
  siteId: string,
  siteName: string,
  sites: SiteRef[],
): string | null {
  if (siteId && isUuid(siteId)) return siteId;
  if (!siteName) return null;
  const matches = sites.filter(
    (site) => site.name.trim().toLowerCase() === siteName.toLowerCase(),
  );
  if (matches.length !== 1) return null;
  return matches[0].id;
}

export type MappedRows =
  | { ok: true; kind: CsvKind; rows: Record<string, unknown>[] }
  | { ok: false; reason: string; row?: number };

export function mapCsvRows(input: {
  kind: CsvKind;
  table: CsvTable;
  mapping: Record<string, string>;
  sites: SiteRef[];
}): MappedRows {
  const issue = validateColumnMapping(input.kind, input.table.headers, input.mapping);
  if (issue) return { ok: false, reason: issue };

  const rows: Record<string, unknown>[] = [];
  for (let index = 0; index < input.table.rows.length; index += 1) {
    const raw = input.table.rows[index];
    if (input.kind === "pricing") {
      const siteId = resolveSiteId(
        cell(input.table.headers, raw, input.mapping.site_id),
        cell(input.table.headers, raw, input.mapping.site_name),
        input.sites,
      );
      if (!siteId) return { ok: false, reason: "unresolved_site", row: index };
      const mapped: Record<string, unknown> = { site_id: siteId };
      if (input.mapping.price_per_night_base) {
        const priceText = cell(
          input.table.headers,
          raw,
          input.mapping.price_per_night_base,
        );
        const price = Number(priceText);
        if (!priceText || !Number.isFinite(price)) {
          return { ok: false, reason: "invalid_price", row: index };
        }
        mapped.price_per_night_base = price;
      }
      if (input.mapping.pricing_rules) {
        const rulesText = cell(
          input.table.headers,
          raw,
          input.mapping.pricing_rules,
        );
        if (rulesText) {
          try {
            const parsed = JSON.parse(rulesText) as unknown;
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              return { ok: false, reason: "invalid_pricing_rules", row: index };
            }
            mapped.pricing_rules = parsed;
          } catch {
            return { ok: false, reason: "invalid_pricing_rules", row: index };
          }
        }
      }
      rows.push(mapped);
      continue;
    }

    const op = cell(input.table.headers, raw, input.mapping.op).toLowerCase();
    const mapped: Record<string, unknown> = { op };
    const blockId = cell(input.table.headers, raw, input.mapping.block_id);
    if (blockId) mapped.block_id = blockId;
    const siteIdText = cell(input.table.headers, raw, input.mapping.site_id);
    const siteName = cell(input.table.headers, raw, input.mapping.site_name);
    if (siteIdText || siteName) {
      const siteId = resolveSiteId(siteIdText, siteName, input.sites);
      if (!siteId) return { ok: false, reason: "unresolved_site", row: index };
      mapped.site_id = siteId;
    } else if (!blockId) {
      return { ok: false, reason: "unresolved_site", row: index };
    }
    const starts = cell(input.table.headers, raw, input.mapping.starts_on);
    const ends = cell(input.table.headers, raw, input.mapping.ends_on);
    const noteHeader = input.mapping.note;
    if (starts) mapped.starts_on = starts;
    if (ends) mapped.ends_on = ends;
    if (noteHeader) {
      const note = cell(input.table.headers, raw, noteHeader);
      mapped.note = note === "" ? null : note;
    }
    rows.push(mapped);
  }

  return { ok: true, kind: input.kind, rows };
}
