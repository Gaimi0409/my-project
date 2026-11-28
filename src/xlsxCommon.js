const path = require("node:path");

function columnNameToNumber(name) {
  let number = 0;
  for (const char of String(name || "").toUpperCase()) {
    number = number * 26 + (char.charCodeAt(0) - 64);
  }
  return number;
}

function columnNumberToName(number) {
  let name = "";
  let current = number;
  while (current > 0) {
    const remainder = (current - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    current = Math.floor((current - 1) / 26);
  }
  return name;
}

function splitCellRef(ref) {
  const match = /^([A-Z]+)(\d+)$/i.exec(ref || "");
  if (!match) return null;
  return {
    columnName: match[1].toUpperCase(),
    columnNumber: columnNameToNumber(match[1]),
    rowNumber: Number(match[2]),
  };
}

function parseAttributes(fragment) {
  const attributes = {};
  for (const match of String(fragment || "").matchAll(/([A-Za-z_:][\w:.-]*)="([^"]*)"/g)) {
    attributes[match[1]] = match[2];
  }
  return attributes;
}

function decodeXml(value) {
  return String(value || "")
    .replace(/&#(\d+);/g, (match, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (match, code) => String.fromCharCode(Number.parseInt(code, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function compactHeader(value) {
  return String(value || "").normalize("NFKC").replace(/\s+/g, "").trim();
}

function parseWorkbookSheets(workbookXml) {
  const sheets = [];
  for (const match of String(workbookXml || "").matchAll(/<sheet\b([^>]*)\/>/g)) {
    const attributes = parseAttributes(match[1]);
    sheets.push({
      name: attributes.name,
      sheetId: attributes.sheetId,
      relationshipId: attributes["r:id"],
    });
  }
  return sheets;
}

function parseRelationships(relationshipsXml) {
  const relationships = new Map();
  for (const match of String(relationshipsXml || "").matchAll(/<Relationship\b([^>]*)\/>/g)) {
    const attributes = parseAttributes(match[1]);
    if (attributes.Id && attributes.Target) {
      relationships.set(attributes.Id, attributes.Target);
    }
  }
  return relationships;
}

function normalizeWorksheetTarget(target) {
  const withoutLeadingSlash = String(target || "").replace(/^\/+/, "");
  if (withoutLeadingSlash.startsWith("xl/")) return withoutLeadingSlash;
  return path.posix.normalize(`xl/${withoutLeadingSlash}`);
}

module.exports = {
  columnNameToNumber,
  columnNumberToName,
  compactHeader,
  decodeXml,
  normalizeWorksheetTarget,
  parseAttributes,
  parseRelationships,
  parseWorkbookSheets,
  splitCellRef,
};
