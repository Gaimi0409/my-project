const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const TEST_ROOT = path.resolve("D:\\Codex\\客户报价输出\\测试");
const PROJECT_ROOT = path.resolve(__dirname, "..");

function runIsolated(t, script) {
  fs.mkdirSync(TEST_ROOT, { recursive: true });
  const sandbox = fs.mkdtempSync(path.join(TEST_ROOT, "data-refresh-"));
  const sourceRoot = path.join(sandbox, "客户报价");
  const internalRoot = path.join(sandbox, "内部价格（不外发）");
  fs.mkdirSync(sourceRoot);
  fs.mkdirSync(internalRoot);
  t.after(() => {
    const relative = path.relative(TEST_ROOT, sandbox);
    assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
    fs.rmSync(sandbox, { recursive: true, force: true });
  });
  const result = spawnSync(process.execPath, ["-e", `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    (async () => { ${script} })().catch(error => { console.error(error); process.exitCode = 1; });
  `], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      QUOTE_CONFIG_PATH: path.join(sandbox, "no-local-config.json"),
      QUOTE_DATA_ROOT: sandbox,
      QUOTE_SOURCE_ROOT: sourceRoot,
      QUOTE_INTERNAL_PRICE_ROOT: internalRoot,
      QUOTE_OUTPUT_ROOT: path.join(sandbox, "generated"),
      INTERNAL_PRICE_CACHE_PATH: path.join(sandbox, "price-cache.json"),
      QUOTE_CONTEXT_PATH: path.join(sandbox, "quote-context.json"),
      QUOTE_FILE_INDEX_TTL_MS: "60000",
    },
    encoding: "utf8",
    timeout: 30000,
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout || result.error?.message);
}

test("refresh sees renamed quote files immediately and the HTTP endpoint reports current sources", (t) => {
  runIsolated(t, `
    const root = path.join(process.env.QUOTE_SOURCE_ROOT, '台州仓');
    fs.mkdirSync(root);
    const original = path.join(root, 'TEST100-old.xlsx');
    const renamed = path.join(root, 'TEST100-new.xlsx');
    fs.writeFileSync(original, 'index-only fixture');
    const { listQuoteFiles } = require('./src/fileIndex');
    assert.equal((await listQuoteFiles())[0].fullPath, original);
    fs.renameSync(original, renamed);
    assert.equal((await listQuoteFiles())[0].fullPath, original, 'a normal request still has the TTL snapshot');
    const app = require('./src/server');
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
      const url = 'http://127.0.0.1:' + server.address().port;
      const response = await fetch(url + '/api/data/refresh', {method:'POST'});
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const data = await response.json();
      assert.equal(data.quoteFiles, 1);
      assert.equal(data.internalPriceFiles, 0);
      assert.equal(data.internalPriceRows, 0);
      assert.equal(data.warehouses['台州仓'].quoteFiles, 1);
      const result = await (await fetch(url + '/api/products?q=TEST100')).json();
      assert.equal(result.files[0].fullPath, renamed);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  `);
});

test("internal prices detect same-size replacements with restored modification times and empty folders", (t) => {
  runIsolated(t, `
    const JSZip = require('jszip');
    const { listInternalPriceRows } = require('./src/internalPriceService');
    assert.deepEqual(await listInternalPriceRows(), []);
    const target = path.join(process.env.QUOTE_INTERNAL_PRICE_ROOT, '台州仓.xlsx');
    async function workbook(bottom) {
      const zip = new JSZip();
      zip.file('xl/workbook.xml', '<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>');
      zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>');
      zip.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData>' +
        '<row r="1"><c r="A1" t="inlineStr"><is><t>搜索列</t></is></c><c r="B1" t="inlineStr"><is><t>成本</t></is></c><c r="C1" t="inlineStr"><is><t>底价</t></is></c></row>' +
        '<row r="2"><c r="A2" t="inlineStr"><is><t>TEST100</t></is></c><c r="B2"><v>10</v></c><c r="C2"><v>' + bottom + '</v></c></row>' +
        '</sheetData></worksheet>');
      return zip.generateAsync({type:'nodebuffer', compression:'STORE'});
    }
    fs.writeFileSync(target, await workbook(9));
    assert.equal((await listInternalPriceRows())[0].bottomText, '9');
    const original = fs.statSync(target);
    await new Promise(resolve => setTimeout(resolve, 25));
    fs.writeFileSync(target, await workbook(8));
    fs.utimesSync(target, original.atime, original.mtime);
    assert.equal(fs.statSync(target).size, original.size);
    assert.ok(Math.abs(fs.statSync(target).mtimeMs - original.mtimeMs) < 1);
    assert.equal((await listInternalPriceRows())[0].bottomText, '8');
    const payload = JSON.parse(fs.readFileSync(process.env.INTERNAL_PRICE_CACHE_PATH, 'utf8'));
    payload.rows[0].bottomText = '999';
    fs.writeFileSync(process.env.INTERNAL_PRICE_CACHE_PATH, JSON.stringify(payload));
    assert.equal((await listInternalPriceRows({refresh:true}))[0].bottomText, '8', 'forced refresh bypasses saved rows');
    fs.unlinkSync(target);
    assert.deepEqual(await listInternalPriceRows(), []);
  `);
});

test("missing source contexts are rejected and pruning keeps a recoverable copy", (t) => {
  runIsolated(t, `
    const { readQuoteContext, pruneQuoteContexts } = require('./src/conversationContext');
    const validFile = path.join(process.env.QUOTE_SOURCE_ROOT, 'TEST100.xlsx');
    fs.writeFileSync(validFile, 'index-only fixture');
    const valid = {products:['TEST100'], updatedAt:new Date().toISOString(), lastSourceFiles:[{fullPath:validFile}]};
    const missing = {...valid, lastSourceFiles:[{fullPath:path.join(process.env.QUOTE_SOURCE_ROOT, 'missing.xlsx')}]};
    const expired = {...valid, updatedAt:'2020-01-01T00:00:00.000Z'};
    const original = JSON.stringify({valid, missing, expired});
    fs.writeFileSync(process.env.QUOTE_CONTEXT_PATH, original);
    assert.deepEqual((await readQuoteContext('valid')).products, ['TEST100']);
    assert.deepEqual(await readQuoteContext('missing'), {});
    const result = await pruneQuoteContexts();
    assert.equal(result.removed, 2);
    assert.equal(result.kept, 1);
    assert.equal(fs.readFileSync(result.backupPath, 'utf8'), original);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(process.env.QUOTE_CONTEXT_PATH, 'utf8'))), ['valid']);
    fs.renameSync(validFile, validFile + '.renamed');
    assert.deepEqual(await readQuoteContext('valid'), {});
  `);
});

test("annotated cost headers and large empty worksheet tails remain readable", (t) => {
  runIsolated(t, `
    const JSZip = require('jszip');
    const { inspectWorkbook, createQuotedWorkbook } = require('./src/xlsxXml');
    const source = path.join(process.env.QUOTE_SOURCE_ROOT, 'TEST100.xlsx');
    const output = path.join(process.env.QUOTE_OUTPUT_ROOT, 'TEST100.xlsx');
    const zip = new JSZip();
    zip.file('xl/workbook.xml', '<workbook><sheets><sheet name="产品" sheetId="1" r:id="rId1"/><sheet name="配件" sheetId="2" r:id="rId2"/></sheets></workbook>');
    zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>');
    zip.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>货号</t></is></c><c r="B1" t="inlineStr"><is><t>成本   （带标）</t></is></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>TEST100</t></is></c><c r="B2"><v>10</v></c></row>' +
      '</sheetData></worksheet>');
    const blankRows = Array.from({length:100000}, (_, i) => '<row r="' + (i+1) + '" customFormat="1"/>').join('');
    zip.file('xl/worksheets/sheet2.xml', '<worksheet><sheetData>' + blankRows + '</sheetData></worksheet>');
    fs.writeFileSync(source, await zip.generateAsync({type:'nodebuffer'}));
    const sheets = await inspectWorkbook(source);
    assert.equal(sheets.length, 2);
    assert.equal(sheets[0].costHeader.costCell, 'B1');
    assert.equal(sheets[1].costHeader, null);
    await createQuotedWorkbook({sourcePath:source,outputPath:output,outputHeader:'扶持价',increaseRate:0.1,discountRate:1});
    const quoted = await JSZip.loadAsync(fs.readFileSync(output));
    const xml = await quoted.file('xl/worksheets/sheet1.xml').async('string');
    assert.ok(xml.includes('<f>B2*0.1+B2*1</f><v>11</v>'));
    assert.equal(await quoted.file('xl/worksheets/sheet2.xml').async('string'), '<worksheet><sheetData>' + blankRows + '</sheetData></worksheet>');
  `);
});
