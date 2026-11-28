const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");

const TEST_OUTPUT_ROOT = "D:\\Codex\\\u5ba2\u6237\u62a5\u4ef7\u8f93\u51fa\\\u6d4b\u8bd5";
process.env.QUOTE_OUTPUT_ROOT = TEST_OUTPUT_ROOT;
fs.mkdirSync(TEST_OUTPUT_ROOT, { recursive: true });

const { parseArgs } = require("../src/args");
const { configSummary } = require("../src/config");
const { createQuote, defaultHeader, searchProducts } = require("../src/quoteService");
const { parseQuoteRequest } = require("../src/quoteRequestParser");
const { findQuoteFiles } = require("../src/fileIndex");
const { interpretBottomRule, searchInternalPrices } = require("../src/internalPriceService");
const { percentText, supportPercentFromDiscount } = require("../src/priceText");
const { createQuotedWorkbook } = require("../src/xlsxXml");
const JSZip = require("jszip");

test("parseArgs handles flags, values, and positional text", () => {
  assert.deepEqual(parseArgs(["--text", "6029底价多少", "--dry-run", "extra"]), {
    text: "6029底价多少",
    "dry-run": true,
    _: ["extra"],
  });
});

test("price text helpers keep business wording stable", () => {
  assert.equal(percentText(10), "10");
  assert.equal(percentText(8.5), "8.5");
  assert.equal(supportPercentFromDiscount(92), 8);
});

function cellValue(sheetXml, ref) {
  const match = sheetXml.match(new RegExp(`<c\\b[^>]*\\br="${ref}"[^>]*(?:/>|>[\\s\\S]*?<v>([\\s\\S]*?)</v>[\\s\\S]*?</c>)`));
  return match ? match[1] || "" : "";
}

function cellXml(sheetXml, ref) {
  for (const match of sheetXml.matchAll(/<c\b[^>]*\/>|<c\b[^>]*>[\s\S]*?<\/c>/g)) {
    if (new RegExp(`\\br="${ref}"(?=\\s|/|>)`).test(match[0])) return match[0];
  }
  return "";
}

function cellFormula(sheetXml, ref) {
  const xml = cellXml(sheetXml, ref);
  const match = xml.match(/<f\b[^>]*>([\s\S]*?)<\/f>/);
  return match ? match[1] : "";
}

function cellInlineText(sheetXml, ref) {
  const xml = cellXml(sheetXml, ref);
  const match = xml.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>[\s\S]*?<\/is>/);
  return match ? match[1] : "";
}

function mergeRefs(sheetXml) {
  return [...sheetXml.matchAll(/<mergeCell\b[^>]*\bref="([^"]+)"/g)].map((match) => match[1]);
}

function duplicateCellRefs(sheetXml) {
  const duplicates = [];
  for (const row of sheetXml.matchAll(/<row\b[^>]*(?:\/>|>[\s\S]*?<\/row>)/g)) {
    const seen = new Set();
    for (const cell of row[0].matchAll(/<c\b[^>]*\br="([^"]+)"/g)) {
      if (seen.has(cell[1])) duplicates.push(cell[1]);
      seen.add(cell[1]);
    }
  }
  return duplicates;
}

function styleIdForCell(sheetXml, ref) {
  const xml = cellXml(sheetXml, ref);
  const match = /\bs="(\d+)"/.exec(xml);
  return match ? Number(match[1]) : 0;
}

function cellXfs(stylesXml) {
  const content = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] || "";
  return [...content.matchAll(/<xf\b[^>]*\/>|<xf\b[^>]*>[\s\S]*?<\/xf>/g)].map((match) => match[0]);
}

function styleFonts(stylesXml) {
  const content = stylesXml.match(/<fonts\b[^>]*>([\s\S]*?)<\/fonts>/)?.[1] || "";
  return [...content.matchAll(/<font\b[^>]*\/>|<font\b[^>]*>[\s\S]*?<\/font>/g)].map((match) => match[0]);
}

function styleAttribute(xfs, styleId, name) {
  return new RegExp(`\\b${name}="(\\d+)"`).exec(xfs[styleId] || "")?.[1] || "0";
}

async function firstDrawingColumns(zip) {
  const workbookXml = await zip.file("xl/workbook.xml").async("string");
  const relationshipsXml = await zip.file("xl/_rels/workbook.xml.rels").async("string");
  const { parseRelationships, parseWorkbookSheets, normalizeWorksheetTarget } = require("../src/xlsxCommon");
  const relationships = parseRelationships(relationshipsXml);
  const firstSheet = parseWorkbookSheets(workbookXml)[0];
  const sheetPath = normalizeWorksheetTarget(relationships.get(firstSheet.relationshipId));
  const sheetRelsFile = zip.file(`xl/worksheets/_rels/${path.basename(sheetPath)}.rels`);
  if (!sheetRelsFile) return [];
  const sheetRels = parseRelationships(await sheetRelsFile.async("string"));
  const drawingTarget = [...sheetRels.values()].find((target) => target.includes("drawing"));
  if (!drawingTarget) return [];
  const drawingPath = drawingTarget.startsWith("../") ? `xl/${drawingTarget.slice(3)}` : `xl/worksheets/${drawingTarget}`;
  const drawingXml = await zip.file(drawingPath).async("string");
  return [...drawingXml.matchAll(/<(?:xdr:)?col>(\d+)<\/(?:xdr:)?col>/g)].map((match) => Number(match[1]));
}

async function writeFixtureWorkbook(filePath, sheetXml) {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`);
  zip.folder("_rels").file(".rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`);
  zip.folder("xl").file("workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
</workbook>`);
  zip.folder("xl").folder("_rels").file("workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`);
  zip.folder("xl").file("styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
</styleSheet>`);
  zip.folder("xl").folder("worksheets").file("sheet1.xml", sheetXml);
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, await zip.generateAsync({ type: "nodebuffer" }));
}

test("quote headers treat blank support as no discount", () => {
  assert.equal(defaultHeader(100, 10), "10月15日涨价10%");
  assert.equal(defaultHeader(90, 0), "扶持10%");
  assert.equal(defaultHeader(100, 0), "报价");
});

test("internal bottom price rules support offsets and chosen ranges", () => {
  assert.equal(interpretBottomRule("便宜1块", 10).text, "9");
  assert.equal(interpretBottomRule("便宜2", 10).text, "8");
  assert.equal(interpretBottomRule("35/38", 10).text, "35-38");
  assert.equal(interpretBottomRule("35/38", 10, { bottomPriceValue: 35 }).text, "35");
  assert.equal(interpretBottomRule("35-38", 10, { bottomPriceValue: 38 }).text, "38");
});

test("bottom price quote applies selected increase and names it in the output file", async () => {
  let quote;

  try {
    quote = await createQuote({
      product: "6011",
      bottomPriceMode: true,
      increasePercent: 10,
    });

    assert.match(path.basename(quote.outputPath), /10月15日涨价10%/);
    assert.equal(quote.outputHeader, "10月15日涨价10%（扶持价）");

    const zip = await JSZip.loadAsync(fs.readFileSync(quote.outputPath));
    const sheetXml = await zip.file(quote.changedSheets[0].sheetPath).async("string");
    const insertedColumn = quote.changedSheets[0].insertedColumn;
    const costColumn = quote.changedSheets[0].costCell.match(/[A-Z]+/)?.[0];
    const firstFormulaRow = Number(quote.changedSheets[0].headerCell.match(/\d+/)?.[0]) + 2;
    const quoteCell = `${insertedColumn}${firstFormulaRow}`;
    assert.equal(cellFormula(sheetXml, quoteCell), `${costColumn}${firstFormulaRow}*0.1+6.5`);
    assert.equal(cellValue(sheetXml, quoteCell), "7.15");
  } finally {
    if (quote?.outputPath) fs.rmSync(quote.outputPath, { force: true });
  }
});

test("quote output can be grouped by coworker name before date folder", async () => {
  let quote;

  try {
    quote = await createQuote({
      product: "6011",
      operatorName: "大雄",
      increasePercent: 10,
      discountPercent: 100,
    });

    const relative = path.relative(TEST_OUTPUT_ROOT, quote.outputPath).split(path.sep);
    assert.equal(relative[0], "大雄的报价");
    assert.match(relative[1], /^\d+月\d+日$/);
    assert.doesNotMatch(path.basename(quote.outputPath), /大雄的报价/);
    assert.equal(quote.operatorName, "大雄");
  } finally {
    if (quote?.outputPath) fs.rmSync(quote.outputPath, { force: true });
  }
});

test("inserted quote column preserves border cells above the header", async () => {
  let quote;

  try {
    quote = await createQuote({
      product: "6028",
      bottomPriceMode: true,
      increasePercent: 10,
    });

    const zip = await JSZip.loadAsync(fs.readFileSync(quote.outputPath));
    const sheetXml = await zip.file(quote.changedSheets[0].sheetPath).async("string");
    const insertedColumn = quote.changedSheets[0].insertedColumn;

    assert.ok(cellXml(sheetXml, `${insertedColumn}1`), "inserted column should keep the top border row");
    assert.ok(cellXml(sheetXml, `${insertedColumn}2`), "inserted column should keep the row above the header");
  } finally {
    if (quote?.outputPath) fs.rmSync(quote.outputPath, { force: true });
  }
});

test("quote insertion ignores contact text that mentions ex-factory price", async () => {
  const tempDir = fs.mkdtempSync(path.join(TEST_OUTPUT_ROOT, "contact-header-"));
  const sourcePath = path.join(tempDir, "source.xlsx");
  const outputPath = path.join(tempDir, "output.xlsx");

  try {
    await writeFixtureWorkbook(sourcePath, `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:M5"/>
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>联系人：出厂价以报价表为准</t></is></c></row>
    <row r="3"><c r="A3" t="inlineStr"><is><t>货号</t></is></c><c r="L3" t="inlineStr"><is><t>成本</t></is></c><c r="M3" t="inlineStr"><is><t>代发价</t></is></c></row>
    <row r="5"><c r="A5" t="inlineStr"><is><t>TEST6035</t></is></c><c r="L5"><v>70</v></c><c r="M5"><v>75</v></c></row>
  </sheetData>
</worksheet>`);
    const quote = await createQuotedWorkbook({
      sourcePath,
      outputPath,
      outputHeader: "扶持价",
      bottomPriceMode: true,
      increaseRate: 0.1,
      discountRate: 1,
      bottomPriceRows: [{ itemNo: "TEST6035", bottomText: "58" }],
    });

    assert.equal(quote.changedSheets[0].costHeaderName, "成本");
    assert.equal(quote.changedSheets[0].insertedColumn, "M");

    const zip = await JSZip.loadAsync(fs.readFileSync(quote.outputPath));
    const sheetXml = await zip.file(quote.changedSheets[0].sheetPath).async("string");
    const costColumn = quote.changedSheets[0].costCell.match(/[A-Z]+/)?.[0];
    const firstFormulaRow = Number(quote.changedSheets[0].headerCell.match(/\d+/)?.[0]) + 2;
    const quoteCell = `${quote.changedSheets[0].insertedColumn}${firstFormulaRow}`;
    assert.equal(cellFormula(sheetXml, quoteCell), `${costColumn}${firstFormulaRow}*0.1+58`);
    assert.equal(cellValue(sheetXml, quoteCell), "65");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("bottom price quote matches merged names and multi-code cells", async () => {
  const tempDir = fs.mkdtempSync(path.join(TEST_OUTPUT_ROOT, "merged-product-codes-"));
  const sourcePath = path.join(tempDir, "source.xlsx");
  const outputPath = path.join(tempDir, "output.xlsx");

  try {
    await writeFixtureWorkbook(sourcePath, `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A10:L22"/>
  <sheetData>
    <row r="10"><c r="A10" t="inlineStr"><is><t>货号</t></is></c><c r="B10" t="inlineStr"><is><t>名称</t></is></c><c r="C10" t="inlineStr"><is><t>产品编码</t></is></c><c r="L10" t="inlineStr"><is><t>成本</t></is></c></row>
    <row r="12"><c r="A12" t="inlineStr"><is><t>TEST6008</t></is></c><c r="B12" t="inlineStr"><is><t>双桶白</t></is></c><c r="C12" t="inlineStr"><is><t>CODE_A / CODE_B</t></is></c><c r="L12"><v>18.5</v></c></row>
    <row r="13"><c r="L13"><v>18.5</v></c></row>
    <row r="14"><c r="B14" t="inlineStr"><is><t>双桶灰</t></is></c><c r="C14" t="inlineStr"><is><t>CODE_C</t></is></c><c r="L14"><v>19</v></c></row>
    <row r="22"><c r="A22" t="inlineStr"><is><t>TEST6008-2</t></is></c><c r="B22" t="inlineStr"><is><t>加大号</t></is></c><c r="C22" t="inlineStr"><is><t>CODE_D</t></is></c><c r="L22"><v>21.5</v></c></row>
  </sheetData>
  <mergeCells count="3"><mergeCell ref="A12:A14"/><mergeCell ref="B12:B13"/><mergeCell ref="C12:C13"/></mergeCells>
</worksheet>`);
    const quote = await createQuotedWorkbook({
      sourcePath,
      outputPath,
      outputHeader: "扶持价",
      bottomPriceMode: true,
      increaseRate: 0.1,
      discountRate: 1,
      bottomPriceRows: [
        { code: "CODE_B", bottomText: "16" },
        { code: "CODE_C", bottomText: "16.5" },
        { code: "CODE_D", bottomText: "19" },
      ],
    });

    const zip = await JSZip.loadAsync(fs.readFileSync(quote.outputPath));
    const sheetXml = await zip.file(quote.changedSheets[0].sheetPath).async("string");
    const insertedColumn = quote.changedSheets[0].insertedColumn;
    const costColumn = quote.changedSheets[0].costCell.match(/[A-Z]+/)?.[0];
    assert.equal(cellFormula(sheetXml, `${insertedColumn}12`), `${costColumn}12*0.1+16`);
    assert.equal(cellValue(sheetXml, `${insertedColumn}12`), "17.85");
    assert.equal(cellFormula(sheetXml, `${insertedColumn}13`), `${costColumn}13*0.1+16`);
    assert.equal(cellValue(sheetXml, `${insertedColumn}13`), "17.85");
    assert.equal(cellFormula(sheetXml, `${insertedColumn}14`), `${costColumn}14*0.1+16.5`);
    assert.equal(cellValue(sheetXml, `${insertedColumn}14`), "18.4");
    assert.equal(cellFormula(sheetXml, `${insertedColumn}22`), `${costColumn}22*0.1+19`);
    assert.equal(cellValue(sheetXml, `${insertedColumn}22`), "21.15");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("inserted quote column keeps row fill colors and shifts images", async () => {
  let quote;

  try {
    const sourcePath = (await findQuoteFiles("190-196实色条纹箱")).find((file) => file.name.includes("190-196实色"))?.fullPath;
    quote = await createQuote({
      product: "190",
      sourcePath,
      increasePercent: 10,
      discountPercent: 92,
    });

    const sourceZip = await JSZip.loadAsync(fs.readFileSync(sourcePath));
    const sourceDrawingColumns = await firstDrawingColumns(sourceZip);
    const zip = await JSZip.loadAsync(fs.readFileSync(quote.outputPath));
    const sheetXml = await zip.file(quote.changedSheets[0].sheetPath).async("string");
    const stylesXml = await zip.file("xl/styles.xml").async("string");
    const xfs = cellXfs(stylesXml);
    const fonts = styleFonts(stylesXml);

    for (const row of [3, 4, 7, 8]) {
      const costStyle = styleIdForCell(sheetXml, `G${row}`);
      const quoteStyle = styleIdForCell(sheetXml, `H${row}`);
      assert.equal(styleAttribute(xfs, quoteStyle, "fillId"), styleAttribute(xfs, costStyle, "fillId"), `row ${row} fill`);
      assert.equal(styleAttribute(xfs, quoteStyle, "borderId"), styleAttribute(xfs, costStyle, "borderId"), `row ${row} border`);
      assert.equal(styleAttribute(xfs, quoteStyle, "fontId"), styleAttribute(xfs, costStyle, "fontId"), `row ${row} font`);
      assert.equal(
        fonts[Number(styleAttribute(xfs, quoteStyle, "fontId"))],
        fonts[Number(styleAttribute(xfs, costStyle, "fontId"))],
        `row ${row} font details`,
      );
    }

    const outputDrawingColumns = await firstDrawingColumns(zip);
    assert.deepEqual(
      outputDrawingColumns,
      sourceDrawingColumns.map((column) => (column >= 7 ? column + 1 : column)),
    );
  } finally {
    if (quote?.outputPath) fs.rmSync(quote.outputPath, { force: true });
  }
});

test("quote cells display one decimal but keep precise formula values", async () => {
  const tempDir = fs.mkdtempSync(path.join(TEST_OUTPUT_ROOT, "one-decimal-cache-"));
  const sourcePath = path.join(tempDir, "source.xlsx");
  const outputPath = path.join(tempDir, "output.xlsx");

  try {
    await writeFixtureWorkbook(sourcePath, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:B3"/>
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>SKU</t></is></c>
      <c r="B1" t="inlineStr"><is><t>成本</t></is></c>
    </row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>A</t></is></c><c r="B2"><v>10.04</v></c></row>
    <row r="3"><c r="A3" t="inlineStr"><is><t>B</t></is></c><c r="B3"><v>10.05</v></c></row>
  </sheetData>
</worksheet>`);

    await createQuotedWorkbook({
      sourcePath,
      outputPath,
      outputHeader: "报价",
      increaseRate: 0,
      discountRate: 1,
      bottomPriceRows: [],
      bottomPriceMode: false,
    });

    const zip = await JSZip.loadAsync(fs.readFileSync(outputPath));
    const sheetXml = await zip.file("xl/worksheets/sheet1.xml").async("string");
    const stylesXml = await zip.file("xl/styles.xml").async("string");
    const xfs = cellXfs(stylesXml);
    const styleNumFmtIds = [...stylesXml.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="0\.0"|<numFmt\b[^>]*formatCode="0\.0"[^>]*numFmtId="(\d+)"/g)]
      .map((match) => match[1] || match[2]);
    const quoteStyle = styleIdForCell(sheetXml, "C2");
    const quoteNumFmtId = styleAttribute(xfs, quoteStyle, "numFmtId");
    assert.equal(cellFormula(sheetXml, "C2"), "B2*0+B2*1");
    assert.equal(cellValue(sheetXml, "C2"), "10.04");
    assert.equal(cellValue(sheetXml, "C3"), "10.05");
    assert.ok(styleNumFmtIds.includes(quoteNumFmtId), "quote cells should use the one-decimal display format");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("cell image DISPIMG formulas keep image ids and relationships", async () => {
  const tempDir = fs.mkdtempSync(path.join(TEST_OUTPUT_ROOT, "cell-images-"));
  const sourcePath = path.join(tempDir, "source.xlsx");
  const outputPath = path.join(tempDir, "output.xlsx");
  const sourceImageId = "ID_SYNTHETIC_CELL_IMAGE";

  try {
    await writeFixtureWorkbook(sourcePath, `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:C2"/>
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>货号</t></is></c><c r="B1" t="inlineStr"><is><t>成本</t></is></c><c r="C1" t="inlineStr"><is><t>图片</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>TEST1</t></is></c><c r="B2"><v>10</v></c><c r="C2" t="str"><f>_xlfn.DISPIMG(&quot;${sourceImageId}&quot;,1)</f><v/></c></row>
  </sheetData>
</worksheet>`);
    const sourceZip = await JSZip.loadAsync(fs.readFileSync(sourcePath));
    const imageBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1cAAAAASUVORK5CYII=", "base64");
    const cellImages = `<?xml version="1.0" encoding="UTF-8"?><etc:cellImages xmlns:etc="http://www.wps.cn/officeDocument/2017/etCustomData" xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="${sourceImageId}"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill></xdr:pic></etc:cellImage></etc:cellImages>`;
    const cellImageRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image3.png"/></Relationships>';
    sourceZip.file("xl/cellimages.xml", cellImages);
    sourceZip.file("xl/_rels/cellimages.xml.rels", cellImageRels);
    sourceZip.file("xl/media/image3.png", imageBytes);
    sourceZip.file("[Content_Types].xml", (await sourceZip.file("[Content_Types].xml").async("string")).replace("</Types>", '<Default Extension="png" ContentType="image/png"/><Override PartName="/xl/cellimages.xml" ContentType="application/vnd.wps-officedocument.cellimage+xml"/></Types>'));
    sourceZip.file("xl/_rels/workbook.xml.rels", (await sourceZip.file("xl/_rels/workbook.xml.rels").async("string")).replace("</Relationships>", '<Relationship Id="rIdCellImages" Type="http://www.wps.cn/officeDocument/2017/relationships/cellImage" Target="cellimages.xml"/></Relationships>'));
    fs.writeFileSync(sourcePath, await sourceZip.generateAsync({ type: "nodebuffer" }));

    const quote = await createQuotedWorkbook({
      sourcePath,
      outputPath,
      outputHeader: "报价",
      increaseRate: 0.1,
      discountRate: 0.95,
      bottomPriceRows: [],
    });

    const zip = await JSZip.loadAsync(fs.readFileSync(quote.outputPath));
    const sheetXml = await zip.file(quote.changedSheets[0].sheetPath).async("string");
    assert.match(sheetXml, new RegExp(`DISPIMG\\(&quot;${sourceImageId}&quot;,1\\)`));
    assert.ok(zip.file("xl/cellimages.xml"));
    assert.ok(zip.file("xl/_rels/cellimages.xml.rels"));
    assert.ok(zip.file("xl/media/image3.png"));
    assert.match(await zip.file("xl/cellimages.xml").async("string"), new RegExp(sourceImageId));
    assert.equal(await zip.file("xl/cellimages.xml").async("string"), cellImages);
    assert.equal(await zip.file("xl/_rels/cellimages.xml.rels").async("string"), cellImageRels);
    assert.deepEqual(await zip.file("xl/media/image3.png").async("nodebuffer"), imageBytes);
    assert.match(cellFormula(sheetXml, "D2"), /DISPIMG/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("dependent delivery and return cost columns use inserted quote cost", async () => {
  const tempDir = fs.mkdtempSync(path.join(TEST_OUTPUT_ROOT, "dependent-columns-"));
  const sourcePath = path.join(tempDir, "source.xlsx");
  const outputPath = path.join(tempDir, "output.xlsx");

  try {
    await writeFixtureWorkbook(sourcePath, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:F3"/>
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>货号</t></is></c>
      <c r="B1" t="inlineStr"><is><t>成本</t></is></c>
      <c r="C1" t="inlineStr"><is><t>包装费</t></is></c>
      <c r="D1" t="inlineStr"><is><t>代发价</t></is></c>
      <c r="E1" t="inlineStr"><is><t>退货成本</t></is></c>
      <c r="F1" t="inlineStr"><is><t>备注</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>SKU1</t></is></c>
      <c r="B2"><v>10</v></c>
      <c r="C2"><v>2</v></c>
      <c r="D2"><f>B2+C2</f><v>12</v></c>
      <c r="E2"><v>99</v></c>
      <c r="F2" t="inlineStr"><is><t>ok</t></is></c>
    </row>
  </sheetData>
</worksheet>`);

    await createQuotedWorkbook({
      sourcePath,
      outputPath,
      outputHeader: "扶持价",
      increaseRate: 0.1,
      discountRate: 0.9,
      bottomPriceRows: [],
      bottomPriceMode: false,
    });

    const zip = await JSZip.loadAsync(fs.readFileSync(outputPath));
    const sheetXml = await zip.file("xl/worksheets/sheet1.xml").async("string");
    assert.equal(cellFormula(sheetXml, "C2"), "B2*0.1+B2*0.9");
    assert.equal(cellValue(sheetXml, "C2"), "10");
    assert.equal(cellFormula(sheetXml, "E2"), "C2+D2");
    assert.equal(cellValue(sheetXml, "E2"), "12");
    assert.equal(cellFormula(sheetXml, "F2"), "C2");
    assert.equal(cellValue(sheetXml, "F2"), "10");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("inferred blank return cost header is named and mirrors inserted quote cost", async () => {
  const tempDir = fs.mkdtempSync(path.join(TEST_OUTPUT_ROOT, "inferred-return-cost-"));
  const sourcePath = path.join(tempDir, "source.xlsx");
  const outputPath = path.join(tempDir, "output.xlsx");

  try {
    await writeFixtureWorkbook(sourcePath, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:G4"/>
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>标题</t></is></c></row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>货号</t></is></c>
      <c r="B2" t="inlineStr"><is><t>成本</t></is></c>
      <c r="C2" t="inlineStr"><is><t>包材运费</t></is></c>
      <c r="D2" t="inlineStr"><is><t>代发价</t></is></c>
      <c r="E2"/>
      <c r="F2" t="inlineStr"><is><t>备注</t></is></c>
    </row>
    <row r="3">
      <c r="A3" t="inlineStr"><is><t>SKU1</t></is></c>
      <c r="B3"><v>6.5</v></c>
      <c r="C3"><v>4.5</v></c>
      <c r="D3"><f>B3+C3</f><v>11</v></c>
      <c r="E3"><v>6.5</v></c>
      <c r="F3" t="inlineStr"><is><t>ok</t></is></c>
    </row>
  </sheetData>
  <mergeCells count="1"><mergeCell ref="B2:B3"/></mergeCells>
</worksheet>`);

    await createQuotedWorkbook({
      sourcePath,
      outputPath,
      outputHeader: "10月15日涨价10%（扶持5%）",
      increaseRate: 0.1,
      discountRate: 0.95,
      bottomPriceRows: [],
      bottomPriceMode: false,
    });

    const zip = await JSZip.loadAsync(fs.readFileSync(outputPath));
    const sheetXml = await zip.file("xl/worksheets/sheet1.xml").async("string");
    assert.ok(mergeRefs(sheetXml).includes("C2:C3"));
    assert.equal(cellInlineText(sheetXml, "F2"), "退货成本");
    assert.equal(cellFormula(sheetXml, "E3"), "C3+D3");
    assert.equal(cellFormula(sheetXml, "F3"), "C3");
    assert.equal(cellValue(sheetXml, "F3"), "6.825");
    assert.deepEqual(duplicateCellRefs(sheetXml), []);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("config exposes usable quote directories", () => {
  const config = configSummary();
  assert.match(config.sourceRoot, /客户报价$/);
  assert.match(config.internalPriceRoot, /内部价格（不外发）$/);
  assert.ok(path.isAbsolute(config.outputRoot));
  assert.equal(config.outputRoot, TEST_OUTPUT_ROOT);
});

test("config.local.json may be saved with UTF-8 BOM", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "quote-config-bom-"));
  const configPath = path.join(tempDir, "config.local.json");
  fs.writeFileSync(configPath, `\uFEFF${JSON.stringify({
    sourceRoot: "D:\\Codex\\客户报价",
    outputRoot: path.join(tempDir, "输出"),
    internalPriceRoot: "D:\\Codex\\内部价格（不外发）",
  })}`, "utf8");

  const result = spawnSync(process.execPath, ["-e", "console.log(require('./src/config').SOURCE_ROOT)"], {
    cwd: path.resolve(__dirname, ".."),
    env: {
      ...process.env,
      QUOTE_CONFIG_PATH: configPath,
    },
    encoding: "utf8",
    windowsHide: true,
  });

  try {
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /客户报价/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("quote parser recognizes common product requests", async () => {
  const cases = [
    ["妙立619涨10%打95折", "619"],
    ["6029底价多少", "6029"],
    ["619底价报价表", "619"],
    ["619不要涨价打95折", "619"],
    ["619扶持8个点报价表", "619"],
  ];

  for (const [text, product] of cases) {
    const parsed = await parseQuoteRequest(text);
    assert.equal(parsed.product, product, text);
  }

  for (const date of ["10月15日", "4月1日"]) {
    const parsed = await parseQuoteRequest(`星优6050不参加${date}涨价10%`);
    assert.deepEqual(parsed.products, ["6050"]);
    assert.equal(parsed.customerName, "星优");
    assert.equal(parsed.skipIncrease, true);
    assert.equal(parsed.increasePercent, 0);
    assert.equal(parsed.discountPercent, undefined);
  }
});

test("quote parser treats no rebate wording as zero support quote rule", async () => {
  const cases = [
    "轻松空间，无返点",
    "轻松空间不返点",
    "轻松空间无扶持",
    "轻松空间不打折",
    "轻松空间原价",
  ];

  for (const text of cases) {
    const parsed = await parseQuoteRequest(text);
    assert.equal(parsed.customerName, "轻松空间", text);
    assert.equal(parsed.discountPercent, 100, text);
  }
});

test("quote keyword search prefers all requested name words", async () => {
  const matches = await findQuoteFiles("大头熊药箱");
  assert.ok(matches.length > 0, "大头熊药箱 should match quote files");
  assert.match(matches[0].name, /8501/);
  assert.match(matches[0].name, /药箱/);

  const parsed = await parseQuoteRequest("星优大头熊药箱涨10%打95折");
  assert.equal(parsed.product, "大头熊药箱");
  assert.equal(parsed.customerName, "星优");
});

test("broad keyword quote request asks user to choose a file", () => {
  const tempContext = path.join(os.tmpdir(), `quote-context-choice-${Date.now()}.json`);
  const result = spawnSync(process.execPath, [
    "src/sendQuote.js",
    "--text",
    "星优大头熊涨10%打95折报价表",
    "--dry-run",
    "--session",
    "test:keyword-choice",
  ], {
    cwd: path.resolve(__dirname, ".."),
    env: {
      ...process.env,
      QUOTE_CONTEXT_PATH: tempContext,
    },
    encoding: "utf8",
    windowsHide: true,
  });

  try {
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /多个可能的报价表/);
    assert.match(result.stdout, /7151/);
    assert.match(result.stdout, /8501/);
  } finally {
    fs.rmSync(tempContext, { force: true });
  }
});

test("file choice follow-up can select by product code", () => {
  const tempContext = path.join(os.tmpdir(), `quote-context-choice-follow-${Date.now()}.json`);
  const env = {
    ...process.env,
    QUOTE_CONTEXT_PATH: tempContext,
  };
  const first = spawnSync(process.execPath, [
    "src/sendQuote.js",
    "--text",
    "星优大头熊涨10%打95折报价表",
    "--dry-run",
    "--session",
    "test:keyword-choice-follow",
  ], {
    cwd: path.resolve(__dirname, ".."),
    env,
    encoding: "utf8",
    windowsHide: true,
  });
  const second = spawnSync(process.execPath, [
    "src/sendQuote.js",
    "--text",
    "8501",
    "--dry-run",
    "--session",
    "test:keyword-choice-follow",
  ], {
    cwd: path.resolve(__dirname, ".."),
    env,
    encoding: "utf8",
    windowsHide: true,
  });

  try {
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.match(second.stdout, /8501-大头熊PP药箱/);
    assert.doesNotMatch(second.stdout, /7151-大头熊PP整理箱/);
  } finally {
    fs.rmSync(tempContext, { force: true });
  }
});

test("broad keyword bottom price asks for file choice before searching internal prices", () => {
  const tempContext = path.join(os.tmpdir(), `quote-context-bottom-choice-${Date.now()}.json`);
  const env = {
    ...process.env,
    QUOTE_CONTEXT_PATH: tempContext,
  };
  const first = spawnSync(process.execPath, [
    "src/sendQuote.js",
    "--text",
    "大头熊底价",
    "--dry-run",
    "--session",
    "test:bottom-keyword-choice",
  ], {
    cwd: path.resolve(__dirname, ".."),
    env,
    encoding: "utf8",
    windowsHide: true,
  });
  const second = spawnSync(process.execPath, [
    "src/sendQuote.js",
    "--text",
    "8501",
    "--dry-run",
    "--session",
    "test:bottom-keyword-choice",
  ], {
    cwd: path.resolve(__dirname, ".."),
    env,
    encoding: "utf8",
    windowsHide: true,
  });

  try {
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.match(first.stdout, /多个可能的报价表/);
    assert.match(first.stdout, /7151/);
    assert.match(first.stdout, /8501/);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.match(second.stdout, /底价参考：8501/);
    assert.doesNotMatch(second.stdout, /7151 小号/);
  } finally {
    fs.rmSync(tempContext, { force: true });
  }
});

test("customer plus no rebate after bottom price creates a quote file", () => {
  const tempContext = path.join(os.tmpdir(), `quote-context-no-rebate-${Date.now()}.json`);
  const env = {
    ...process.env,
    QUOTE_CONTEXT_PATH: tempContext,
  };
  const first = spawnSync(process.execPath, [
    "src/sendQuote.js",
    "--text",
    "大头熊药箱底价",
    "--dry-run",
    "--session",
    "test:no-rebate-follow",
  ], {
    cwd: path.resolve(__dirname, ".."),
    env,
    encoding: "utf8",
    windowsHide: true,
  });
  const second = spawnSync(process.execPath, [
    "src/sendQuote.js",
    "--text",
    "轻松空间，无返点",
    "--dry-run",
    "--session",
    "test:no-rebate-follow",
  ], {
    cwd: path.resolve(__dirname, ".."),
    env,
    encoding: "utf8",
    windowsHide: true,
  });

  try {
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.match(first.stdout, /底价参考/);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.match(second.stdout, /【轻松空间】8501-大头熊PP药箱/);
    assert.match(second.stdout, /10月15日涨价10%/);
    assert.doesNotMatch(second.stdout, /底价参考/);
    assert.doesNotMatch(second.stdout, /扶持\d/);
  } finally {
    fs.rmSync(tempContext, { force: true });
  }
});

test("no rebate quote follow-up keeps variant selection context", () => {
  const tempContext = path.join(os.tmpdir(), `quote-context-no-rebate-variant-${Date.now()}.json`);
  const env = {
    ...process.env,
    QUOTE_CONTEXT_PATH: tempContext,
  };
  const first = spawnSync(process.execPath, [
    "src/sendQuote.js",
    "--text",
    "16底价",
    "--dry-run",
    "--session",
    "test:no-rebate-variant",
  ], {
    cwd: path.resolve(__dirname, ".."),
    env,
    encoding: "utf8",
    windowsHide: true,
  });
  const second = spawnSync(process.execPath, [
    "src/sendQuote.js",
    "--text",
    "轻松空间，无返点",
    "--dry-run",
    "--session",
    "test:no-rebate-variant",
  ], {
    cwd: path.resolve(__dirname, ".."),
    env,
    encoding: "utf8",
    windowsHide: true,
  });
  const third = spawnSync(process.execPath, [
    "src/sendQuote.js",
    "--text",
    "透明",
    "--dry-run",
    "--session",
    "test:no-rebate-variant",
  ], {
    cwd: path.resolve(__dirname, ".."),
    env,
    encoding: "utf8",
    windowsHide: true,
  });

  try {
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.match(first.stdout, /实色、透明|透明、实色/);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.match(second.stdout, /实色、透明|透明、实色/);
    assert.equal(third.status, 0, third.stderr || third.stdout);
    const outputs = JSON.parse(third.stdout);
    assert.ok(outputs.length > 0);
    for (const output of outputs) {
      assert.ok(output.outputFileName.startsWith("【轻松空间】"));
      assert.match(output.outputFileName, /161-165S/);
      assert.match(output.sourcePath, /透明/);
      assert.doesNotMatch(output.sourcePath, /实色/);
    }
    assert.doesNotMatch(third.stdout, /底价参考/);
  } finally {
    fs.rmSync(tempContext, { force: true });
  }
});

test("bottom price variant choice filters the selected color version", () => {
  const tempContext = path.join(os.tmpdir(), `quote-context-bottom-variant-${Date.now()}.json`);
  const env = {
    ...process.env,
    QUOTE_CONTEXT_PATH: tempContext,
  };
  const first = spawnSync(process.execPath, [
    "src/sendQuote.js",
    "--text",
    "轻松空间，16，底价多少",
    "--dry-run",
    "--session",
    "test:bottom-variant",
  ], {
    cwd: path.resolve(__dirname, ".."),
    env,
    encoding: "utf8",
    windowsHide: true,
  });
  const second = spawnSync(process.execPath, [
    "src/sendQuote.js",
    "--text",
    "透明",
    "--dry-run",
    "--session",
    "test:bottom-variant",
  ], {
    cwd: path.resolve(__dirname, ".."),
    env,
    encoding: "utf8",
    windowsHide: true,
  });

  try {
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.match(first.stdout, /实色、透明|透明、实色/);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.match(second.stdout, /底价参考：161-165s · 透明/);
    assert.match(second.stdout, /透白/);
    assert.doesNotMatch(second.stdout, /白灰/);
  } finally {
    fs.rmSync(tempContext, { force: true });
  }
});

test("follow-up only messages intentionally need stored context", async () => {
  const cases = [
    "我要报价表",
    "客户名改星优，新增列不要写底价，写扶持价",
    "这两个文件客户名字改成可乐",
  ];

  for (const text of cases) {
    const parsed = await parseQuoteRequest(text);
    assert.equal(parsed.product, "", text);
  }
});

test("real local quote and internal price indexes can find known products", async () => {
  const quoteFiles = await searchProducts("619");
  assert.ok(quoteFiles.length > 0, "619 should match at least one quote file");
  assert.ok(quoteFiles[0].name.includes("619"), "top quote match should include 619");

  const prices = await searchInternalPrices("6029", { limit: 5 });
  assert.ok(prices.total > 0, "6029 should match internal price rows");
  assert.ok(prices.matches.length > 0, "limited matches should be returned");
});

test("quote-send dry-run returns bottom price text without Feishu side effects", () => {
  const tempContext = path.join(os.tmpdir(), `quote-context-test-${Date.now()}.json`);
  const result = spawnSync(process.execPath, [
    "src/sendQuote.js",
    "--text",
    "6029底价多少",
    "--dry-run",
  ], {
    cwd: path.resolve(__dirname, ".."),
    env: {
      ...process.env,
      QUOTE_CONTEXT_PATH: tempContext,
    },
    encoding: "utf8",
    windowsHide: true,
  });

  try {
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /底价参考|底价/);
  } finally {
    fs.rmSync(tempContext, { force: true });
  }
});
