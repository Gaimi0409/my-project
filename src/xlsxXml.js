const fs = require("node:fs/promises");
const path = require("node:path");
const JSZip = require("jszip");
const {
  columnNameToNumber,
  columnNumberToName,
  compactHeader,
  decodeXml,
  normalizeWorksheetTarget,
  parseAttributes,
  parseRelationships,
  parseWorkbookSheets,
  splitCellRef,
} = require("./xlsxCommon");

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const COST_HEADER_CANDIDATES = ["成本", "成本价", "出厂价"];
// Match empty formatted rows first so the paired-row branch cannot scan the tail for each one.
const ROW_XML_PATTERN = /<row\b[^>]*\/>|<row\b[^>]*>[\s\S]*?<\/row>/g;
const CELL_XML_PATTERN = /<c\b[^>]*\/>|<c\b[^>]*>[\s\S]*?<\/c>/g;
const XF_XML_PATTERN = /<xf\b[^>]*\/>|<xf\b[^>]*>[\s\S]*?<\/xf>/g;
const FORMULA_CELL_REFERENCE_PATTERN = /(?<![A-Za-z0-9_])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_])/g;

function isDeliveryPriceHeader(headerName) {
  const header = compactHeader(headerName);
  return header.includes("\u4ee3\u53d1\u4ef7") || header.includes("\u4ee3\u53d1\u4ef7\u683c");
}

function isReturnCostHeader(headerName) {
  const header = compactHeader(headerName);
  return header.includes("\u9000\u8d27\u6210\u672c");
}

function costHeaderPriority(headerName) {
  const header = compactHeader(headerName);
  const exactPriority = COST_HEADER_CANDIDATES.indexOf(header);
  if (exactPriority !== -1) return exactPriority;
  if (/^成本(?:\(.+\)|（.+）)$/.test(header)) return 0;
  if (header.includes("成本价")) return 1;
  if (/^出厂价(?:\(.+\)|（.+）)?$/.test(header)) return 2;
  return -1;
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function replaceAttribute(tag, name, value) {
  const escaped = escapeXml(value);
  const pattern = new RegExp(`\\s${name}="[^"]*"`);
  if (pattern.test(tag)) return tag.replace(pattern, ` ${name}="${escaped}"`);
  return tag.replace(/\/?>$/, ` ${name}="${escaped}"$&`);
}

function replaceOrAddAttribute(fragment, name, value) {
  const escaped = escapeXml(value);
  const pattern = new RegExp(`\\b${name}="[^"]*"`);
  if (pattern.test(fragment)) return fragment.replace(pattern, `${name}="${escaped}"`);
  return `${fragment} ${name}="${escaped}"`;
}

function roundToOneDecimal(value) {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

function normalizeNumericValue(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return NaN;
  return Math.round((numeric + Number.EPSILON) * 1e12) / 1e12;
}

function numericText(value) {
  const numeric = normalizeNumericValue(value);
  return Number.isFinite(numeric) ? String(numeric) : "";
}

function normalizeForMatch(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "")
    .trim();
}

function cellRefFromTag(tag) {
  const match = /\sr="([A-Z]+\d+)"/i.exec(tag);
  return match ? match[1].toUpperCase() : null;
}

function maskFormulaStrings(formula) {
  const strings = [];
  const masked = String(formula || "").replace(/&quot;[\s\S]*?&quot;|"(?:[^"]|"")*"/g, (text) => {
    const token = `\uE000${strings.length}\uE000`;
    strings.push(text);
    return token;
  });
  return { masked, strings };
}

function restoreFormulaStrings(formula, strings) {
  return formula.replace(/\uE000(\d+)\uE000/g, (match, index) => strings[Number(index)] ?? match);
}

function shiftFormulaColumns(formula, insertColumnNumber) {
  if (!formula) return formula;
  const { masked, strings } = maskFormulaStrings(formula);
  const shifted = masked.replace(FORMULA_CELL_REFERENCE_PATTERN, (match, columnDollar, column, rowDollar, row) => {
    const columnNumber = columnNameToNumber(column);
    if (columnNumber < insertColumnNumber) return match;
    return `${columnDollar}${columnNumberToName(columnNumber + 1)}${rowDollar}${row}`;
  });
  return restoreFormulaStrings(shifted, strings);
}

function formulaReferencesCell(formula, columnNumber, rowNumber) {
  if (!formula) return false;
  const { masked } = maskFormulaStrings(formula);
  return [...masked.matchAll(FORMULA_CELL_REFERENCE_PATTERN)].some((match) => (
    columnNameToNumber(match[2]) === columnNumber && Number(match[4]) === rowNumber
  ));
}

function retargetFormulaCellReference(formula, fromColumnNumber, toColumnNumber, rowNumber) {
  if (!formula) return formula;
  const { masked, strings } = maskFormulaStrings(formula);
  const retargeted = masked.replace(FORMULA_CELL_REFERENCE_PATTERN, (match, columnDollar, column, rowDollar, row) => {
    if (columnNameToNumber(column) !== fromColumnNumber || Number(row) !== rowNumber) return match;
    return `${columnDollar}${columnNumberToName(toColumnNumber)}${rowDollar}${row}`;
  });
  return restoreFormulaStrings(retargeted, strings);
}

function shiftCellReference(ref, insertColumnNumber) {
  const parsed = splitCellRef(ref);
  if (!parsed || parsed.columnNumber < insertColumnNumber) return ref;
  return `${columnNumberToName(parsed.columnNumber + 1)}${parsed.rowNumber}`;
}

function shiftRangeReference(ref, insertColumnNumber) {
  return ref.replace(/(\$?)([A-Z]{1,3})(\$?)(\d+)/g, (match, columnDollar, column, rowDollar, row) => {
    const columnNumber = columnNameToNumber(column);
    if (columnNumber < insertColumnNumber) return match;
    return `${columnDollar}${columnNumberToName(columnNumber + 1)}${rowDollar}${row}`;
  });
}

function parseRangeReference(ref) {
  const [startRef, endRef = startRef] = String(ref || "").split(":");
  const start = splitCellRef(startRef.replace(/\$/g, ""));
  const end = splitCellRef(endRef.replace(/\$/g, ""));
  if (!start || !end) return null;
  return { start, end };
}

function updateDimension(xml, insertColumnNumber) {
  return xml.replace(/<dimension\b([^>]*\bref=")([^"]+)("[^>]*\/>)/, (match, before, ref, after) => {
    return `<dimension${before}${shiftRangeReference(ref, insertColumnNumber)}${after}`;
  });
}

function makeColumnWidthXml(columnNumber, width) {
  return `<col min="${columnNumber}" max="${columnNumber}" width="${width}" customWidth="1"/>`;
}

function updateCols(xml, insertColumnNumber, insertedColumnWidth = null) {
  const widthXml = insertedColumnWidth ? makeColumnWidthXml(insertColumnNumber, insertedColumnWidth) : "";

  if (!/<cols>[\s\S]*?<\/cols>/.test(xml) && widthXml) {
    return xml.replace(/<sheetData\b/, `<cols>${widthXml}</cols><sheetData`);
  }

  return xml.replace(/<cols>([\s\S]*?)<\/cols>/, (match, content) => {
    const shifted = content.replace(/<col\b[^>]*\/>/g, (tag) => {
      let next = tag;
      const minMatch = /\bmin="(\d+)"/.exec(tag);
      const maxMatch = /\bmax="(\d+)"/.exec(tag);
      if (minMatch && Number(minMatch[1]) >= insertColumnNumber) {
        next = replaceAttribute(next, "min", Number(minMatch[1]) + 1);
      }
      if (maxMatch && Number(maxMatch[1]) >= insertColumnNumber) {
        next = replaceAttribute(next, "max", Number(maxMatch[1]) + 1);
      }
      return next;
    });
    return `<cols>${shifted}${widthXml}</cols>`;
  });
}

function updateMergeCells(xml, insertColumnNumber) {
  return xml.replace(/<mergeCell\b[^>]*\/>/g, (tag) => {
    const refMatch = /\bref="([^"]+)"/.exec(tag);
    if (!refMatch) return tag;
    return replaceAttribute(tag, "ref", shiftRangeReference(refMatch[1], insertColumnNumber));
  });
}

function costColumnMergeRefs(sheetXml, costColumnNumber, insertColumnNumber, headerRowNumber) {
  const insertColumnName = columnNumberToName(insertColumnNumber);
  const refs = [];

  for (const match of sheetXml.matchAll(/<mergeCell\b[^>]*\/>/g)) {
    const refMatch = /\bref="([^"]+)"/.exec(match[0]);
    const range = refMatch ? parseRangeReference(refMatch[1]) : null;
    if (!range) continue;

    const isCostOnlyMerge = range.start.columnNumber === costColumnNumber && range.end.columnNumber === costColumnNumber;
    const isVerticalMerge = range.end.rowNumber > range.start.rowNumber;
    if (isCostOnlyMerge && isVerticalMerge) {
      refs.push(`${insertColumnName}${range.start.rowNumber}:${insertColumnName}${range.end.rowNumber}`);
    }
  }

  return refs;
}

function addMergeCells(xml, refs) {
  if (!refs.length) return xml;
  const mergeCells = refs.map((ref) => `<mergeCell ref="${ref}"/>`).join("");

  if (/<mergeCells\b[^>]*>[\s\S]*?<\/mergeCells>/.test(xml)) {
    return xml.replace(/<mergeCells\b([^>]*)>([\s\S]*?)<\/mergeCells>/, (match, attributes, content) => {
      const countMatch = /\bcount="(\d+)"/.exec(attributes);
      const nextCount = countMatch ? Number(countMatch[1]) + refs.length : refs.length;
      const nextAttributes = replaceOrAddAttribute(attributes.trim(), "count", nextCount);
      return `<mergeCells ${nextAttributes}>${content}${mergeCells}</mergeCells>`;
    });
  }

  const newBlock = `<mergeCells count="${refs.length}">${mergeCells}</mergeCells>`;
  if (/<phoneticPr\b/.test(xml)) return xml.replace(/<phoneticPr\b/, `${newBlock}<phoneticPr`);
  if (/<conditionalFormatting\b/.test(xml)) return xml.replace(/<conditionalFormatting\b/, `${newBlock}<conditionalFormatting`);
  if (/<dataValidations\b/.test(xml)) return xml.replace(/<dataValidations\b/, `${newBlock}<dataValidations`);
  if (/<hyperlinks\b/.test(xml)) return xml.replace(/<hyperlinks\b/, `${newBlock}<hyperlinks`);
  if (/<pageMargins\b/.test(xml)) return xml.replace(/<pageMargins\b/, `${newBlock}<pageMargins`);
  return xml.replace("</sheetData>", `</sheetData>${newBlock}`);
}

function updateAutoFilterAndPane(xml, insertColumnNumber) {
  let next = xml.replace(/<autoFilter\b[^>]*\/>/g, (tag) => {
    const refMatch = /\bref="([^"]+)"/.exec(tag);
    if (!refMatch) return tag;
    return replaceAttribute(tag, "ref", shiftRangeReference(refMatch[1], insertColumnNumber));
  });

  next = next.replace(/<pane\b[^>]*\/>/g, (tag) => {
    const topLeftMatch = /\btopLeftCell="([^"]+)"/.exec(tag);
    if (!topLeftMatch) return tag;
    return replaceAttribute(tag, "topLeftCell", shiftCellReference(topLeftMatch[1], insertColumnNumber));
  });

  next = next.replace(/<selection\b[^>]*\/>/g, (tag) => {
    let updated = tag;
    const activeCellMatch = /\bactiveCell="([^"]+)"/.exec(tag);
    if (activeCellMatch) updated = replaceAttribute(updated, "activeCell", shiftCellReference(activeCellMatch[1], insertColumnNumber));
    const sqrefMatch = /\bsqref="([^"]+)"/.exec(tag);
    if (sqrefMatch) updated = replaceAttribute(updated, "sqref", shiftRangeReference(sqrefMatch[1], insertColumnNumber));
    return updated;
  });

  return next;
}

function updateHyperlinks(xml, insertColumnNumber) {
  return xml.replace(/<hyperlink\b[^>]*\/>/g, (tag) => {
    const refMatch = /\bref="([^"]+)"/.exec(tag);
    if (!refMatch) return tag;
    return replaceAttribute(tag, "ref", shiftRangeReference(refMatch[1], insertColumnNumber));
  });
}

function updateDrawingAnchors(xml, insertColumnNumber) {
  const insertColumnIndex = insertColumnNumber - 1;
  return xml.replace(/(<(?:xdr:)?col>)(\d+)(<\/(?:xdr:)?col>)/g, (match, before, value, after) => {
    const columnIndex = Number(value);
    if (!Number.isFinite(columnIndex) || columnIndex < insertColumnIndex) return match;
    return `${before}${columnIndex + 1}${after}`;
  });
}

function relationshipPathForPart(partPath) {
  const directory = path.posix.dirname(partPath);
  const baseName = path.posix.basename(partPath);
  return path.posix.join(directory, "_rels", `${baseName}.rels`);
}

function normalizeRelatedTarget(partPath, target) {
  const cleanTarget = String(target || "").replace(/^\/+/, "");
  if (!cleanTarget) return "";
  if (cleanTarget.startsWith("xl/")) return path.posix.normalize(cleanTarget);
  return path.posix.normalize(path.posix.join(path.posix.dirname(partPath), cleanTarget));
}

async function updateSheetDrawings(zip, sheetPath, sheetXml, insertColumnNumber) {
  const drawingIds = [...sheetXml.matchAll(/<drawing\b[^>]*\br:id="([^"]+)"[^>]*\/>/g)].map((match) => match[1]);
  if (drawingIds.length === 0) return;

  const relationshipsFile = zip.file(relationshipPathForPart(sheetPath));
  if (!relationshipsFile) return;
  const relationships = parseRelationships(await relationshipsFile.async("string"));

  for (const relationshipId of drawingIds) {
    const target = relationships.get(relationshipId);
    if (!target) continue;
    const drawingPath = normalizeRelatedTarget(sheetPath, target);
    const drawingFile = zip.file(drawingPath);
    if (!drawingFile) continue;
    const drawingXml = await drawingFile.async("string");
    zip.file(drawingPath, updateDrawingAnchors(drawingXml, insertColumnNumber));
  }
}

function displayWidth(text) {
  return [...String(text || "")].reduce((sum, char) => sum + (char.charCodeAt(0) > 255 ? 2 : 1), 0);
}

function insertedColumnWidth(outputHeader) {
  return Math.max(14, Math.min(32, Math.ceil(displayWidth(outputHeader) * 0.85)));
}

function headerRowHeight(outputHeader) {
  const lineCount = Math.max(1, Math.ceil(displayWidth(outputHeader) / 12));
  return Math.max(36, Math.min(72, lineCount * 18));
}

function updateRowHeightForWrappedHeader(rowXml, headerRowNumber, outputHeader) {
  return rowXml.replace(/^<row\b[^>]*>/i, (tag) => {
    const attributes = parseAttributes(tag);
    if (Number(attributes.r) !== headerRowNumber) return tag;
    let next = replaceAttribute(tag, "ht", headerRowHeight(outputHeader));
    next = replaceAttribute(next, "customHeight", "1");
    return next;
  });
}

function updateSheetViewsAndFormatting(xml, insertColumnNumber, outputHeader) {
  return updateHyperlinks(updateAutoFilterAndPane(updateMergeCells(updateCols(updateDimension(xml, insertColumnNumber), insertColumnNumber, insertedColumnWidth(outputHeader)), insertColumnNumber), insertColumnNumber), insertColumnNumber);
}

function parseCells(rowXml, rowNumber) {
  const cells = [];
  for (const match of rowXml.matchAll(CELL_XML_PATTERN)) {
    const xml = match[0];
    let ref = cellRefFromTag(xml);
    if (!ref) {
      ref = `${columnNumberToName(cells.length + 1)}${rowNumber}`;
    }
    const parsed = splitCellRef(ref);
    if (parsed) cells.push({ xml, ref, ...parsed });
  }
  return cells.sort((a, b) => a.columnNumber - b.columnNumber);
}

function getCellText(cellXml, sharedStrings) {
  const attributes = parseAttributes(cellXml.match(/^<c\b([^>]*)/i)?.[1] || "");
  const valueMatch = cellXml.match(/<v>([\s\S]*?)<\/v>/);
  const inlineMatch = cellXml.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>[\s\S]*?<\/is>/);

  if (attributes.t === "s" && valueMatch) {
    return sharedStrings[Number(valueMatch[1])] || "";
  }
  if (attributes.t === "inlineStr" && inlineMatch) {
    return decodeXml(inlineMatch[1]);
  }
  return valueMatch ? decodeXml(valueMatch[1]) : "";
}

function updateCellRef(cellXml, ref) {
  if (/\sr="/i.test(cellXml)) return cellXml.replace(/\sr="[^"]+"/i, ` r="${ref}"`);
  return cellXml.replace(/^<c\b/i, `<c r="${ref}"`);
}

function shiftCellXml(cellXml, insertColumnNumber) {
  const ref = cellRefFromTag(cellXml);
  let next = cellXml;
  if (ref) next = updateCellRef(next, shiftCellReference(ref, insertColumnNumber));
  next = next.replace(/<f([^>]*)>([\s\S]*?)<\/f>/g, (match, attributes, formula) => {
    return `<f${attributes}>${shiftFormulaColumns(formula, insertColumnNumber)}</f>`;
  });
  return next;
}

function styleFromLeftCell(cells, insertColumnNumber) {
  const leftCell = [...cells].reverse().find((cell) => cell.columnNumber < insertColumnNumber);
  if (!leftCell) return "";
  const openTag = leftCell.xml.match(/^<c\b[^>]*>/i)?.[0] || "";
  const styleMatch = /\bs="([^"]+)"/.exec(openTag);
  return styleMatch ? ` s="${styleMatch[1]}"` : "";
}

function styleIdFromStyleAttribute(style = "") {
  const styleMatch = /\bs="([^"]+)"/.exec(style);
  const styleId = styleMatch ? Number(styleMatch[1]) : 0;
  return Number.isFinite(styleId) ? styleId : 0;
}

function styleFromRightCell(cells, insertColumnNumber) {
  const rightCell = cells.find((cell) => cell.columnNumber >= insertColumnNumber);
  if (!rightCell) return "";
  const openTag = rightCell.xml.match(/^<c\b[^>]*>/i)?.[0] || "";
  const styleMatch = /\bs="([^"]+)"/.exec(openTag);
  return styleMatch ? ` s="${styleMatch[1]}"` : "";
}

function styleForInsertedCell(cells, insertColumnNumber) {
  return styleFromLeftCell(cells, insertColumnNumber) || styleFromRightCell(cells, insertColumnNumber);
}

function styleIdFromCellXml(cellXml) {
  const openTag = cellXml.match(/^<c\b[^>]*>/i)?.[0] || "";
  const styleMatch = /\bs="([^"]+)"/.exec(openTag);
  return styleMatch ? Number(styleMatch[1]) : 0;
}

function findStyleBases(sheetXml, sharedStrings, costHeader) {
  let headerBaseStyleId = 0;
  let numberBaseStyleId = 0;
  const rows = sheetXml.matchAll(ROW_XML_PATTERN);

  for (const rowMatch of rows) {
    const rowXml = rowMatch[0];
    if (rowXml.endsWith("/>")) continue;
    const rowTag = rowXml.match(/^<row\b[^>]*>/i)?.[0] || "";
    const rowNumber = Number(parseAttributes(rowTag).r);
    if (!Number.isFinite(rowNumber)) continue;
    const cells = parseCells(rowXml, rowNumber);

    if (rowNumber === costHeader.headerRowNumber) {
      const headerCell = cells.find((cell) => cell.columnNumber === costHeader.costColumnNumber);
      if (headerCell) headerBaseStyleId = styleIdFromCellXml(headerCell.xml);
    }

    if (rowNumber > costHeader.headerRowNumber) {
      const costCell = cells.find((cell) => cell.columnNumber === costHeader.costColumnNumber);
      const costText = costCell ? getCellText(costCell.xml, sharedStrings) : "";
      if (costCell && costText !== "" && Number.isFinite(Number(costText))) {
        numberBaseStyleId = styleIdFromCellXml(costCell.xml);
        break;
      }
    }
  }

  return { headerBaseStyleId, numberBaseStyleId };
}

function findHeaderColumnMap(cells, sharedStrings) {
  const headers = new Map();
  for (const cell of cells) {
    const header = compactHeader(getCellText(cell.xml, sharedStrings));
    if (header) headers.set(cell.columnNumber, header);
  }
  const deliveryPriceColumn = [...headers].find(([, header]) => isDeliveryPriceHeader(header))?.[0];
  const returnCostColumn = [...headers].find(([, header]) => isReturnCostHeader(header))?.[0];
  const remarkColumn = [...headers].find(([, header]) => /备注|Remark/i.test(header))?.[0];
  let inferredReturnCostColumn = null;
  if (!returnCostColumn && deliveryPriceColumn && remarkColumn && remarkColumn > deliveryPriceColumn) {
    for (let columnNumber = deliveryPriceColumn + 1; columnNumber < remarkColumn; columnNumber += 1) {
      if (!headers.has(columnNumber)) inferredReturnCostColumn = columnNumber;
    }
  }
  return {
    itemNoColumn: [...headers].find(([, header]) => /货号|ItemNo/i.test(header))?.[0],
    skuColumn: [...headers].find(([, header]) => /名称|SKU|规格|ItemName/i.test(header))?.[0],
    codeColumn: [...headers].find(([, header]) => /产品编码|编码|code/i.test(header))?.[0],
    colorColumn: [...headers].find(([, header]) => /颜色|Color|规格颜色/i.test(header))?.[0],
    deliveryPriceColumn,
    returnCostColumn,
    inferredReturnCostColumn,
  };
}

function buildBottomPriceLookup(rows = []) {
  const lookup = new Map();
  const add = (key, row) => {
    const normalized = normalizeForMatch(key);
    const bottom = Number(row.bottomText);
    if (!normalized || !Number.isFinite(bottom)) return;
    if (!lookup.has(normalized)) lookup.set(normalized, bottom);
  };

  for (const row of rows) {
    add(row.code, row);
    add(row.itemNo, row);
    add([row.itemNo, row.sku, row.color].filter(Boolean).join(" "), row);
    add([row.sku, row.color].filter(Boolean).join(" "), row);
    add(row.sku, row);
  }

  return lookup;
}

function usefulLookupCandidate(value) {
  const normalized = normalizeForMatch(value);
  if (!normalized) return false;
  if (/^\d+(?:\.\d+)?$/.test(normalized)) return normalized.length >= 3;
  return normalized.length >= 2;
}

function bottomPriceForRow(cells, headerColumns, sharedStrings, bottomPriceLookup) {
  if (!bottomPriceLookup || bottomPriceLookup.size === 0) return undefined;
  const valueAt = (columnNumber) => {
    if (!columnNumber) return "";
    const cell = cells.find((item) => item.columnNumber === columnNumber);
    return cell ? getCellText(cell.xml, sharedStrings) : "";
  };

  const splitCandidates = (value) => String(value || "")
    .split(/[\s,，;；、\/]+/g)
    .map((item) => item.trim())
    .filter(Boolean);

  const candidates = [
    valueAt(headerColumns.codeColumn),
    valueAt(headerColumns.itemNoColumn),
    [valueAt(headerColumns.itemNoColumn), valueAt(headerColumns.skuColumn), valueAt(headerColumns.colorColumn)].filter(Boolean).join(" "),
    [valueAt(headerColumns.skuColumn), valueAt(headerColumns.colorColumn)].filter(Boolean).join(" "),
    valueAt(headerColumns.skuColumn),
  ];
  candidates.push(...splitCandidates(valueAt(headerColumns.codeColumn)));
  candidates.push(...splitCandidates(valueAt(headerColumns.itemNoColumn)));

  for (const cell of cells) {
    if (!cell.columnNumber || cell.columnNumber >= headerColumns.costColumnNumber) continue;
    const text = getCellText(cell.xml, sharedStrings);
    if (usefulLookupCandidate(text)) candidates.push(text);
  }

  for (const candidate of candidates) {
    const normalized = normalizeForMatch(candidate);
    if (bottomPriceLookup.has(normalized)) return bottomPriceLookup.get(normalized);
  }

  return undefined;
}

function styleSheetOpenTag(stylesXml) {
  return stylesXml.match(/<styleSheet\b[^>]*>/)?.[0] || '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">';
}

function ensureOneDecimalNumFmt(stylesXml) {
  const existing = stylesXml.match(/<numFmt\b[^>]*formatCode="0\.0"[^>]*numFmtId="(\d+)"[^>]*\/>|<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="0\.0"[^>]*\/>/);
  if (existing) return { stylesXml, numFmtId: Number(existing[1] || existing[2]) };

  const ids = [...stylesXml.matchAll(/\bnumFmtId="(\d+)"/g)].map((match) => Number(match[1])).filter(Number.isFinite);
  const numFmtId = Math.max(164, ...ids.filter((id) => id >= 164).map((id) => id + 1));
  const numFmtXml = `<numFmt numFmtId="${numFmtId}" formatCode="0.0"/>`;

  if (/<numFmts\b[^>]*>[\s\S]*?<\/numFmts>/.test(stylesXml)) {
    const updatedXml = stylesXml.replace(/<numFmts\b([^>]*)>([\s\S]*?)<\/numFmts>/, (match, attributes, content) => {
      const countMatch = /\bcount="(\d+)"/.exec(attributes);
      const count = countMatch ? Number(countMatch[1]) + 1 : 1;
      const nextAttributes = replaceOrAddAttribute(attributes.trim(), "count", count);
      return `<numFmts ${nextAttributes}>${content}${numFmtXml}</numFmts>`;
    });
    return { stylesXml: updatedXml, numFmtId };
  }

  const openTag = styleSheetOpenTag(stylesXml);
  const updatedXml = stylesXml.replace(openTag, `${openTag}<numFmts count="1">${numFmtXml}</numFmts>`);
  return { stylesXml: updatedXml, numFmtId };
}

function getCellXfs(stylesXml) {
  const match = stylesXml.match(/<cellXfs\b([^>]*)>([\s\S]*?)<\/cellXfs>/);
  if (!match) return null;
  const xfs = [...match[2].matchAll(XF_XML_PATTERN)].map((item) => item[0]);
  return { attributes: match[1], content: match[2], xfs };
}

function updateXfAttributes(xfXml, updater) {
  return xfXml.replace(/^<xf\b([^>]*?)(\/?)>/i, (match, attributes, selfClosing) => {
    const nextAttributes = updater(attributes.trim());
    return `<xf${nextAttributes ? ` ${nextAttributes}` : ""}${selfClosing ? "/>" : ">"}`;
  });
}

function addAlignmentWrapText(xfXml) {
  let next = updateXfAttributes(xfXml, (attributes) => replaceOrAddAttribute(attributes, "applyAlignment", "1"));

  if (/<alignment\b[^>]*\/>/.test(next)) {
    return next.replace(/<alignment\b([^>]*)\/>/, (match, attributes) => `<alignment${replaceOrAddAttribute(attributes, "wrapText", "1")}/>`);
  }
  if (/<alignment\b[^>]*>/.test(next)) {
    return next.replace(/<alignment\b([^>]*)>/, (match, attributes) => `<alignment${replaceOrAddAttribute(attributes, "wrapText", "1")}>`);
  }
  if (/\/>$/.test(next)) {
    return next.replace(/\/>$/, '><alignment wrapText="1"/></xf>');
  }
  return next.replace(/^<xf\b[^>]*>/i, (match) => `${match}<alignment wrapText="1"/>`);
}

function addNumberFormat(xfXml, numFmtId) {
  return updateXfAttributes(xfXml, (attributes) => {
    let nextAttributes = replaceOrAddAttribute(attributes, "numFmtId", numFmtId);
    nextAttributes = replaceOrAddAttribute(nextAttributes, "applyNumberFormat", "1");
    return nextAttributes;
  });
}

function appendCellStyle(stylesXml, baseStyleId, transform) {
  const cellXfs = getCellXfs(stylesXml);
  if (!cellXfs || cellXfs.xfs.length === 0) {
    throw new Error("无法读取工作簿样式。");
  }

  const base = cellXfs.xfs[baseStyleId] || cellXfs.xfs[0];
  const newXf = transform(base);
  const newStyleId = cellXfs.xfs.length;
  const count = cellXfs.xfs.length + 1;
  const attributes = replaceOrAddAttribute(cellXfs.attributes.trim(), "count", count);
  const updatedXml = stylesXml.replace(/<cellXfs\b[^>]*>[\s\S]*?<\/cellXfs>/, `<cellXfs ${attributes}>${cellXfs.content}${newXf}</cellXfs>`);
  return { stylesXml: updatedXml, styleId: newStyleId };
}

function appendCellStyleToXfs(stylesXml, transform) {
  const cellXfs = getCellXfs(stylesXml);
  if (!cellXfs || cellXfs.xfs.length === 0) {
    throw new Error("无法读取工作簿样式。");
  }

  const newXf = transform(cellXfs.xfs);
  const newStyleId = cellXfs.xfs.length;
  const count = cellXfs.xfs.length + 1;
  const attributes = replaceOrAddAttribute(cellXfs.attributes.trim(), "count", count);
  const updatedXml = stylesXml.replace(/<cellXfs\b[^>]*>[\s\S]*?<\/cellXfs>/, `<cellXfs ${attributes}>${cellXfs.content}${newXf}</cellXfs>`);
  return { stylesXml: updatedXml, styleId: newStyleId };
}

function ensureQuoteStyles(stylesXml, headerBaseStyleId, numberBaseStyleId) {
  const numFmtResult = ensureOneDecimalNumFmt(stylesXml);
  let nextStylesXml = numFmtResult.stylesXml;

  const headerResult = appendCellStyle(nextStylesXml, headerBaseStyleId, addAlignmentWrapText);
  nextStylesXml = headerResult.stylesXml;

  const numberResult = appendCellStyle(nextStylesXml, numberBaseStyleId, (xfXml) => addNumberFormat(xfXml, numFmtResult.numFmtId));
  nextStylesXml = numberResult.stylesXml;

  return {
    stylesXml: nextStylesXml,
    headerStyle: ` s="${headerResult.styleId}"`,
    numberStyle: ` s="${numberResult.styleId}"`,
    numFmtId: numFmtResult.numFmtId,
  };
}

function ensureNumberStyleFromBase(stylesXml, baseStyleId, numFmtId, cache) {
  const safeBaseStyleId = Number.isFinite(Number(baseStyleId)) ? Number(baseStyleId) : 0;
  if (cache.has(safeBaseStyleId)) return { stylesXml, style: ` s="${cache.get(safeBaseStyleId)}"` };

  const result = appendCellStyleToXfs(stylesXml, (xfs) => addNumberFormat(xfs[safeBaseStyleId] || xfs[0], numFmtId));
  cache.set(safeBaseStyleId, result.styleId);
  return { stylesXml: result.stylesXml, style: ` s="${result.styleId}"` };
}

function styleUsesOneDecimalFormat(stylesXml, styleId, numFmtId) {
  const cellXfs = getCellXfs(stylesXml);
  if (!cellXfs) return false;
  const style = cellXfs.xfs[styleId];
  if (!style) return false;
  const match = /\bnumFmtId="(\d+)"/.exec(style);
  return match && Number(match[1]) === numFmtId;
}

function makeStringCell(ref, value, style = "") {
  return `<c r="${ref}" t="inlineStr"${style}><is><t>${escapeXml(value)}</t></is></c>`;
}

function makeFormulaCell(ref, formula, value, style = "") {
  const cachedValue = Number.isFinite(value) ? `<v>${numericText(value)}</v>` : "";
  return `<c r="${ref}"${style}><f>${escapeXml(formula)}</f>${cachedValue}</c>`;
}

function makeNumberCell(ref, value, style = "") {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return makeBlankCell(ref, style);
  return `<c r="${ref}"${style}><v>${numericText(numeric)}</v></c>`;
}

function makeBlankCell(ref, style = "") {
  return `<c r="${ref}"${style}/>`;
}

function needsOneDecimalFormat(value) {
  return Number.isFinite(value) && !Number.isInteger(roundToOneDecimal(value));
}

function updateFormulaInCell(cellXml, formula) {
  if (/<f\b[^>]*>[\s\S]*?<\/f>/.test(cellXml)) {
    return cellXml.replace(/<f\b[^>]*>[\s\S]*?<\/f>/, `<f>${escapeXml(formula)}</f>`);
  }
  if (/<f\b[^>]*\/>/.test(cellXml)) {
    return cellXml.replace(/<f\b[^>]*\/>/, `<f>${escapeXml(formula)}</f>`);
  }
  return cellXml.replace(/(<c\b[^>]*>)/i, `$1<f>${escapeXml(formula)}</f>`);
}

function updateCellValue(cellXml, value) {
  if (/<v>[\s\S]*?<\/v>/.test(cellXml)) return cellXml.replace(/<v>[\s\S]*?<\/v>/, `<v>${escapeXml(value)}</v>`);
  return cellXml.replace(/(<c\b[^>]*>(?:<f\b[^>]*(?:\/>|>[\s\S]*?<\/f>))?)/i, `$1<v>${escapeXml(value)}</v>`);
}

function updateFormulaCell(cellXml, formula, value) {
  const withFormula = updateFormulaInCell(cellXml, formula);
  if (Number.isFinite(value)) return updateCellValue(withFormula, numericText(value));
  return withFormula.replace(/<v>[\s\S]*?<\/v>/, "");
}

function formulaFromCell(cellXml) {
  const formulaMatch = cellXml.match(/<f\b[^>]*>([\s\S]*?)<\/f>/);
  if (formulaMatch) return decodeXml(formulaMatch[1]);
  return "";
}

function styleAttributeFromCellXml(cellXml) {
  const openTag = cellXml.match(/^<c\b[^>]*>/i)?.[0] || "";
  const styleMatch = /\bs="([^"]+)"/.exec(openTag);
  return styleMatch ? ` s="${styleMatch[1]}"` : "";
}

function styleAttributeForColumn(cells, columnNumber) {
  const cell = cells.find((item) => item.columnNumber === columnNumber);
  return cell ? styleAttributeFromCellXml(cell.xml) : "";
}

function columnAfterInsert(columnNumber, insertColumnNumber) {
  if (!columnNumber) return null;
  return columnNumber >= insertColumnNumber ? columnNumber + 1 : columnNumber;
}

function inferReturnCostColumn(headerColumns, insertColumnNumber) {
  if (headerColumns.returnCostColumn) return headerColumns.returnCostColumn;
  if (!headerColumns.inferredReturnCostColumn) return null;
  if (headerColumns.inferredReturnCostColumn === insertColumnNumber) return null;
  return headerColumns.inferredReturnCostColumn;
}

function replaceCellByRef(rowContent, ref, updater) {
  let found = false;
  const content = rowContent.replace(CELL_XML_PATTERN, (cellXml) => {
    if (cellRefFromTag(cellXml) !== ref) return cellXml;
    found = true;
    return updater(cellXml);
  });
  return { content, found };
}

function updateDependentPriceColumns(rowContent, {
  headerColumns,
  costColumnNumber,
  insertColumnNumber,
  rowNumber,
  sharedStrings,
  originalCostValue,
  newCostValue,
  fallbackStyle,
  returnCostStyle,
}) {
  if (!Number.isFinite(newCostValue)) return rowContent;

  const newCostRef = `${columnNumberToName(insertColumnNumber)}${rowNumber}`;
  let next = rowContent;
  const deliveryColumnNumber = columnAfterInsert(headerColumns.deliveryPriceColumn, insertColumnNumber);
  if (deliveryColumnNumber) {
    const deliveryRef = `${columnNumberToName(deliveryColumnNumber)}${rowNumber}`;
    next = replaceCellByRef(next, deliveryRef, (cellXml) => {
      const formula = formulaFromCell(cellXml);
      if (!formula || !formulaReferencesCell(formula, costColumnNumber, rowNumber)) return cellXml;
      const updatedFormula = retargetFormulaCellReference(formula, costColumnNumber, insertColumnNumber, rowNumber);
      const deliveryValue = Number(getCellText(cellXml, sharedStrings));
      const updatedValue = Number.isFinite(deliveryValue) && Number.isFinite(originalCostValue)
        ? normalizeNumericValue(deliveryValue - originalCostValue + newCostValue)
        : undefined;
      return updateFormulaCell(cellXml, updatedFormula, updatedValue);
    }).content;
  }

  const returnCostColumnNumber = columnAfterInsert(inferReturnCostColumn(headerColumns, insertColumnNumber), insertColumnNumber);
  if (returnCostColumnNumber) {
    const returnCostRef = `${columnNumberToName(returnCostColumnNumber)}${rowNumber}`;
    const result = replaceCellByRef(next, returnCostRef, (cellXml) => {
      const returnCostValue = Number(getCellText(cellXml, sharedStrings));
      if (!headerColumns.returnCostColumn && (!Number.isFinite(returnCostValue) || !Number.isFinite(originalCostValue) || roundToOneDecimal(returnCostValue) !== roundToOneDecimal(originalCostValue))) {
        return cellXml;
      }
      const style = styleAttributeFromCellXml(cellXml) || returnCostStyle || fallbackStyle || "";
      return makeFormulaCell(returnCostRef, newCostRef, newCostValue, style);
    });
    next = result.content;
    if (headerColumns.returnCostColumn && !result.found) {
      next = insertCellIntoRow(next, makeFormulaCell(returnCostRef, newCostRef, newCostValue, returnCostStyle || fallbackStyle || ""), returnCostColumnNumber);
    }
  }

  return next;
}

function updateInferredReturnCostHeader(rowContent, {
  headerColumns,
  insertColumnNumber,
  rowNumber,
  returnCostStyle,
}) {
  if (headerColumns.returnCostColumn || !headerColumns.inferredReturnCostColumn) return rowContent;
  const returnCostColumnNumber = columnAfterInsert(headerColumns.inferredReturnCostColumn, insertColumnNumber);
  if (!returnCostColumnNumber) return rowContent;
  const returnCostRef = `${columnNumberToName(returnCostColumnNumber)}${rowNumber}`;
  const result = replaceCellByRef(rowContent, returnCostRef, (cellXml) => {
    const style = styleAttributeFromCellXml(cellXml) || returnCostStyle || "";
    return makeStringCell(returnCostRef, "\u9000\u8d27\u6210\u672c", style);
  });
  if (result.found) return result.content;
  return insertCellIntoRow(rowContent, makeStringCell(returnCostRef, "\u9000\u8d27\u6210\u672c", returnCostStyle || ""), returnCostColumnNumber);
}

function insertCellIntoRow(rowContent, newCellXml, insertColumnNumber) {
  const cells = [...rowContent.matchAll(CELL_XML_PATTERN)];
  const newRef = cellRefFromTag(newCellXml);
  if (cells.length === 0) {
    const closingIndex = rowContent.search(/<\/row>$/);
    return closingIndex >= 0
      ? `${rowContent.slice(0, closingIndex)}${newCellXml}${rowContent.slice(closingIndex)}`
      : `${rowContent}${newCellXml}`;
  }

  for (const match of cells) {
    const parsed = splitCellRef(cellRefFromTag(match[0]));
    if (newRef && cellRefFromTag(match[0]) === newRef) {
      return `${rowContent.slice(0, match.index)}${newCellXml}${rowContent.slice(match.index + match[0].length)}`;
    }
    if (parsed && parsed.columnNumber > insertColumnNumber) {
      return `${rowContent.slice(0, match.index)}${newCellXml}${rowContent.slice(match.index)}`;
    }
  }

  const last = cells[cells.length - 1];
  const insertAt = last.index + last[0].length;
  return `${rowContent.slice(0, insertAt)}${newCellXml}${rowContent.slice(insertAt)}`;
}

function updateRowSpans(rowTag, insertColumnNumber) {
  const spansMatch = /\bspans="(\d+):(\d+)"/.exec(rowTag);
  if (!spansMatch) return rowTag;
  const start = Number(spansMatch[1]);
  const end = Number(spansMatch[2]);
  const nextStart = start >= insertColumnNumber ? start + 1 : start;
  const nextEnd = end >= insertColumnNumber ? end + 1 : end;
  return replaceAttribute(rowTag, "spans", `${nextStart}:${nextEnd}`);
}

function updateRows(xml, options) {
  const {
    headerRowNumber,
    costColumnNumber,
    insertColumnNumber,
    outputHeader,
    increaseRate,
    discountRate,
    bottomPriceRows,
    bottomPriceMode,
    sharedStrings,
    headerStyle,
    numberStyleForBase,
  } = options;
  let headerColumns = {};
  const carriedLookupValues = {};
  const bottomPriceLookup = buildBottomPriceLookup(bottomPriceRows);

  return xml.replace(ROW_XML_PATTERN, (rowXml) => {
    const openTagMatch = rowXml.match(/^<row\b[^>]*>/i);
    if (!openTagMatch) return rowXml;
    const openTag = openTagMatch[0];
    const rowAttributes = parseAttributes(openTag);
    const rowNumber = Number(rowAttributes.r);
    if (!Number.isFinite(rowNumber)) return rowXml;

    const selfClosing = /\/>$/.test(rowXml);
    let content = selfClosing ? rowXml.replace(/\/>$/, ">") + "</row>" : rowXml;
    const cells = parseCells(content, rowNumber);
    const shifted = content.replace(CELL_XML_PATTERN, (cellXml) => shiftCellXml(cellXml, insertColumnNumber));
    content = shifted.replace(/^<row\b[^>]*>/i, (tag) => updateRowSpans(tag, insertColumnNumber));

    const style = styleForInsertedCell(cells, insertColumnNumber);
    const hasRightSideCells = cells.some((cell) => cell.columnNumber >= insertColumnNumber);
    const newRef = `${columnNumberToName(insertColumnNumber)}${rowNumber}`;
    let newCell = "";
    let originalCostValue;
    let newCostValue;

      if (rowNumber === headerRowNumber) {
      headerColumns = {
        ...findHeaderColumnMap(cells, sharedStrings),
        costColumnNumber,
      };
      newCell = makeStringCell(newRef, outputHeader, headerStyle || style);
    } else if (rowNumber > headerRowNumber) {
      for (const [name, columnNumber] of Object.entries(headerColumns)) {
        if (!columnNumber || name === "costColumnNumber") continue;
        const cell = cells.find((item) => item.columnNumber === columnNumber);
        const text = cell ? getCellText(cell.xml, sharedStrings).trim() : "";
        if (text) carriedLookupValues[name] = text;
      }
      const lookupCells = cells.slice();
      for (const columnNumber of [
        headerColumns.itemNoColumn,
        headerColumns.skuColumn,
        headerColumns.codeColumn,
        headerColumns.colorColumn,
      ]) {
        if (!columnNumber || cells.some((cell) => cell.columnNumber === columnNumber)) continue;
        const text = carriedLookupValues[
          Object.entries(headerColumns).find(([, value]) => value === columnNumber)?.[0]
        ];
        if (text) {
          lookupCells.push({
            xml: `<c r="${columnNumberToName(columnNumber)}${rowNumber}" t="inlineStr"><is><t>${escapeXml(text)}</t></is></c>`,
            ref: `${columnNumberToName(columnNumber)}${rowNumber}`,
            columnNumber,
            rowNumber,
          });
        }
      }
      const bottomPrice = bottomPriceForRow(lookupCells, headerColumns, sharedStrings, bottomPriceLookup);
      if (bottomPrice !== undefined) {
        const costCell = cells.find((cell) => cell.columnNumber === costColumnNumber);
        const costText = costCell ? getCellText(costCell.xml, sharedStrings) : "";
        const costValue = Number(costText);
        if (costText !== "" && Number.isFinite(costValue)) originalCostValue = costValue;
        const increaseBase = Number.isFinite(originalCostValue) ? originalCostValue : bottomPrice;
        newCostValue = normalizeNumericValue(increaseBase * increaseRate + bottomPrice);
        const numericStyle = numberStyleForBase
          ? numberStyleForBase(styleIdFromStyleAttribute(style))
          : style;
        if (Number.isFinite(originalCostValue)) {
          const costRef = `${columnNumberToName(costColumnNumber)}${rowNumber}`;
          newCell = makeFormulaCell(newRef, `${costRef}*${increaseRate}+${bottomPrice}`, newCostValue, numericStyle || style);
        } else {
          newCell = makeNumberCell(newRef, newCostValue, numericStyle || style);
        }
      } else if (bottomPriceMode) {
        newCell = style ? makeBlankCell(newRef, style) : "";
      } else {
        const costCell = cells.find((cell) => cell.columnNumber === costColumnNumber);
        const costText = costCell ? getCellText(costCell.xml, sharedStrings) : "";
        const costValue = Number(costText);
        if (costText !== "" && Number.isFinite(costValue)) {
          originalCostValue = costValue;
          newCostValue = normalizeNumericValue(costValue * increaseRate + costValue * discountRate);
          const numericStyle = numberStyleForBase
            ? numberStyleForBase(styleIdFromStyleAttribute(style))
            : style;
          const costRef = `${columnNumberToName(costColumnNumber)}${rowNumber}`;
          const formula = `${costRef}*${increaseRate}+${costRef}*${discountRate}`;
          newCell = makeFormulaCell(
            newRef,
            formula,
            newCostValue,
            numericStyle || style,
          );
        }
      }
      if (!newCell && style) {
        newCell = makeBlankCell(newRef, style);
      }
    } else if (style && hasRightSideCells) {
      newCell = makeBlankCell(newRef, style);
    }

    if (!newCell) return content;
    let withInsertedCell = insertCellIntoRow(content, newCell, insertColumnNumber);
    if (rowNumber === headerRowNumber) {
      withInsertedCell = updateInferredReturnCostHeader(withInsertedCell, {
        headerColumns,
        insertColumnNumber,
        rowNumber,
        returnCostStyle: styleAttributeForColumn(cells, inferReturnCostColumn(headerColumns, insertColumnNumber)),
      });
    }
    const withDependentColumns = updateDependentPriceColumns(withInsertedCell, {
      headerColumns,
      costColumnNumber,
      insertColumnNumber,
      rowNumber,
      sharedStrings,
      originalCostValue,
      newCostValue,
      fallbackStyle: style,
      returnCostStyle: styleAttributeForColumn(cells, inferReturnCostColumn(headerColumns, insertColumnNumber)),
    });
    return rowNumber === headerRowNumber ? updateRowHeightForWrappedHeader(withDependentColumns, headerRowNumber, outputHeader) : withDependentColumns;
  });
}

async function readSharedStrings(zip) {
  const file = zip.file("xl/sharedStrings.xml");
  if (!file) return [];
  const xml = await file.async("string");
  const strings = [];
  for (const match of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const text = [...match[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)]
      .map((part) => part[1])
      .map(decodeXml)
      .join("");
    strings.push(text);
  }
  return strings;
}

function findCostHeader(sheetXml, sharedStrings) {
  const matches = [];
  const rows = sheetXml.matchAll(ROW_XML_PATTERN);
  for (const rowMatch of rows) {
    const rowXml = rowMatch[0];
    if (rowXml.endsWith("/>")) continue;
    const rowTag = rowXml.match(/^<row\b[^>]*>/i)?.[0] || "";
    const rowNumber = Number(parseAttributes(rowTag).r);
    if (!Number.isFinite(rowNumber)) continue;
    const cells = parseCells(rowXml, rowNumber);
    for (const cell of cells) {
      const headerName = getCellText(cell.xml, sharedStrings).trim();
      const priority = costHeaderPriority(headerName);
      if (priority !== -1) {
        matches.push({
          headerRowNumber: rowNumber,
          costColumnNumber: cell.columnNumber,
          costCell: cell.ref,
          headerName,
          priority,
        });
      }
    }
  }

  return matches.sort((a, b) => a.priority - b.priority || a.headerRowNumber - b.headerRowNumber || a.costColumnNumber - b.costColumnNumber)[0] || null;
}

async function inspectWorkbook(filePath) {
  const zip = await JSZip.loadAsync(await fs.readFile(filePath));
  const workbookXml = await zip.file("xl/workbook.xml").async("string");
  const relationshipsXml = await zip.file("xl/_rels/workbook.xml.rels").async("string");
  const sharedStrings = await readSharedStrings(zip);
  const relationships = parseRelationships(relationshipsXml);
  const sheets = parseWorkbookSheets(workbookXml);

  const result = [];
  for (const sheet of sheets) {
    const target = relationships.get(sheet.relationshipId);
    if (!target) continue;
    const sheetPath = normalizeWorksheetTarget(target);
    const sheetFile = zip.file(sheetPath);
    if (!sheetFile) continue;
    const xml = await sheetFile.async("string");
    const costHeader = findCostHeader(xml, sharedStrings);
    result.push({ ...sheet, sheetPath, costHeader });
  }
  return result;
}

async function createQuotedWorkbook({
  sourcePath,
  outputPath,
  outputHeader,
  increaseRate,
  discountRate,
  bottomPriceRows,
  bottomPriceMode = false,
}) {
  const zip = await JSZip.loadAsync(await fs.readFile(sourcePath));
  const workbookXml = await zip.file("xl/workbook.xml").async("string");
  const relationshipsXml = await zip.file("xl/_rels/workbook.xml.rels").async("string");
  const stylesFile = zip.file("xl/styles.xml");
  let stylesXml = stylesFile ? await stylesFile.async("string") : null;
  const sharedStrings = await readSharedStrings(zip);
  const relationships = parseRelationships(relationshipsXml);
  const sheets = parseWorkbookSheets(workbookXml);
  const changedSheets = [];

  const targetSheets = sheets.slice(0, 1);
  for (const sheet of targetSheets) {
    const target = relationships.get(sheet.relationshipId);
    if (!target) continue;
    const sheetPath = normalizeWorksheetTarget(target);
    const sheetFile = zip.file(sheetPath);
    if (!sheetFile) continue;

    const sheetXml = await sheetFile.async("string");
    const costHeader = findCostHeader(sheetXml, sharedStrings);
    if (!costHeader) continue;

    let headerStyle = "";
    let numberStyleForBase = null;
    if (stylesXml) {
      const bases = findStyleBases(sheetXml, sharedStrings, costHeader);
      const quoteStyles = ensureQuoteStyles(stylesXml, bases.headerBaseStyleId, bases.numberBaseStyleId);
      stylesXml = quoteStyles.stylesXml;
      headerStyle = quoteStyles.headerStyle;
      const numberStyleCache = new Map([[bases.numberBaseStyleId, Number(quoteStyles.numberStyle.match(/\d+/)?.[0] || 0)]]);
      numberStyleForBase = (baseStyleId) => {
        const result = ensureNumberStyleFromBase(stylesXml, baseStyleId, quoteStyles.numFmtId, numberStyleCache);
        stylesXml = result.stylesXml;
        return result.style;
      };
    }

    const insertColumnNumber = costHeader.costColumnNumber + 1;
    const copiedMergeRefs = costColumnMergeRefs(sheetXml, costHeader.costColumnNumber, insertColumnNumber, costHeader.headerRowNumber);
    await updateSheetDrawings(zip, sheetPath, sheetXml, insertColumnNumber);
    let updated = updateSheetViewsAndFormatting(sheetXml, insertColumnNumber, outputHeader);
    updated = addMergeCells(updated, copiedMergeRefs);
    updated = updateRows(updated, {
      headerRowNumber: costHeader.headerRowNumber,
      costColumnNumber: costHeader.costColumnNumber,
      insertColumnNumber,
      outputHeader,
      increaseRate,
      discountRate,
      bottomPriceRows,
      bottomPriceMode,
      sharedStrings,
      headerStyle,
      numberStyleForBase,
    });
    zip.file(sheetPath, updated.startsWith("<?xml") ? updated : `${XML_DECLARATION}\n${updated}`);
    changedSheets.push({
      name: sheet.name,
      sheetPath,
      costCell: costHeader.costCell,
      costHeaderName: costHeader.headerName,
      insertedColumn: columnNumberToName(insertColumnNumber),
      headerCell: `${columnNumberToName(insertColumnNumber)}${costHeader.headerRowNumber}`,
    });
  }

  if (changedSheets.length === 0) {
    throw new Error("没有在第一个工作表中找到表头“成本”“成本价”或“出厂价”。");
  }

  zip.file(
    "xl/workbook.xml",
    workbookXml.replace(/<calcPr\b[^>]*\/>/, "").replace(
      "</workbook>",
      '<calcPr calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/></workbook>',
    ),
  );
  zip.remove("xl/calcChain.xml");
  if (stylesXml) zip.file("xl/styles.xml", stylesXml);

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const buffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
  await fs.writeFile(outputPath, buffer);
  return { outputPath, changedSheets };
}

module.exports = {
  inspectWorkbook,
  createQuotedWorkbook,
  columnNumberToName,
};
