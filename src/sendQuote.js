const path = require("node:path");
const { spawn } = require("node:child_process");
const { parseArgs } = require("./args");
const { createQuote } = require("./quoteService");
const { readQuoteContext, saveQuoteContext } = require("./conversationContext");
const { parseQuoteRequest } = require("./quoteRequestParser");
const { readLatestUserMessage } = require("./latestMessage");
const { sendFeishuFile, sendFeishuInternalPriceCards, sendFeishuText } = require("./feishuDirect");
const { findQuoteFiles } = require("./fileIndex");
const { ambiguousRebateRange, formatInternalPriceReport, searchInternalPrices } = require("./internalPriceService");
const { percentText, supportPercentFromDiscount } = require("./priceText");

const SOURCE_VARIANT_ALIASES = [
  { label: "实色", aliases: ["实色", "纯色", "素色"] },
  { label: "透明", aliases: ["透明", "透明色", "透色"] },
  { label: "中古风", aliases: ["中古风", "中古色", "中古"] },
  { label: "黑白", aliases: ["黑白", "黑白色"] },
  { label: "奶白", aliases: ["奶白", "奶白色"] },
  { label: "木板", aliases: ["木板", "木板款", "木板色", "木纹"] },
  { label: "白色", aliases: ["白色", "白"] },
  { label: "黑色", aliases: ["黑色", "黑"] },
  { label: "灰色", aliases: ["灰色", "灰"] },
  { label: "红色", aliases: ["红色", "红"] },
  { label: "蓝色", aliases: ["蓝色", "蓝"] },
  { label: "绿色", aliases: ["绿色", "绿"] },
  { label: "黄色", aliases: ["黄色", "黄"] },
  { label: "粉色", aliases: ["粉色", "粉"] },
  { label: "米色", aliases: ["米色", "米白"] },
  { label: "木纹", aliases: ["原木", "胡桃"] },
];

function ccConnectPath() {
  const appData = process.env.APPDATA;
  if (!appData) return null;
  return path.join(appData, "npm", "node_modules", "cc-connect", "run.js");
}

function runCommand(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(new Error((stderr || stdout || `cc-connect send failed with code ${code}`).trim()));
    });
  });
}

function hasExplicitQuoteFormula(args, parsed) {
  return (
    args.increase !== undefined
    || args.increasePercent !== undefined
    || args.discount !== undefined
    || args.discountPercent !== undefined
    || args.skipIncrease !== undefined
    || args["skip-increase"] !== undefined
    || parsed.increasePercent !== undefined
    || parsed.discountPercent !== undefined
    || parsed.skipIncrease === true
  );
}

function normalizedText(value) {
  return String(value || "").normalize("NFKC").replace(/\s+/g, "");
}

function normalizeLoose(value) {
  return normalizedText(value).toLowerCase();
}

function wantsQuoteFile(text) {
  const value = normalizedText(text);
  return /报价表|报价文件|报价单|报价excel|excel|xlsx|表格|发表|发我表|给我表|做表|生成表|我要报价|新增列|新列/.test(value)
    || (/报价/.test(value) && /(发我|给我|发送|发一下|做|生成|重新|重发|再发|一份|文件|表)/.test(value))
    || wantsRenameLastQuote(text);
}

function wantsBottomPriceOnly(text) {
  const value = normalizedText(text);
  return /(底价|最低价|成本价|成本|内部价)/.test(value) && !wantsQuoteFile(value);
}

function wantsBottomPriceQuoteFile(text) {
  const value = normalizedText(text);
  return wantsQuoteFile(value) && /(底价|最低价|成本价|成本|内部价)/.test(value) && !rejectsBottomPriceMode(value);
}

function wantsSupportPriceQuoteFile(text) {
  const value = normalizedText(text);
  return /(扶持价|支持价|扶持价格|支持价格)/.test(value) && !wantsBottomPriceQuoteFile(value);
}

function rejectsBottomPriceMode(text) {
  const value = normalizedText(text);
  return /不要(?:写|用|按)?底价|别(?:写|用|按)?底价|不是底价|改(?:成|为)?扶持价|写扶持价|按扶持价/.test(value);
}

function wantsContextFollowUp(text) {
  const value = normalizedText(text);
  return /(刚才|刚刚|前面|上面|上一|上一个|这个|这些|这两个|这几|这张|那张|重新|重发|再发|再来|改|换|客户叫|客户名|客户名字|客户名称|文件名|文件名称|新增列|新列|扶持价|支持价|底价|最低价|成本价|内部价|报价|报价表|表格|excel|xlsx|发我|给我|多少钱|多少|几钱|什么价|啥价|按这个|照这个|上次|之前)/i.test(value);
}

function wantsRenameLastQuote(text) {
  const value = normalizedText(text);
  return /(客户叫|客户名|客户名字|客户名称|客人).*(改成|改为|换成|换为|叫|是|为)|(?:这两个|这些|这几|刚才|上面|文件名|文件名称).*(客户|名字|名称).*(改成|改为|换成|换为)/.test(value);
}

function asksQuoteSummary(text) {
  const value = normalizedText(text);
  const asksSupport = /(扶持|支持|返点|返).*(几个点|多少点|多少个点|多少%|多少)|几个点/.test(value);
  const asksIncrease = /(有没有|是否|有无|是不是|是不是有|含不含|算不算).*(涨价|加价)|(?:涨价|加价).*(吗|没有|没|是否|有无)|有没有涨价|涨没涨/.test(value);
  return asksSupport || asksIncrease;
}

function quoteSummaryText(context) {
  const increase = context.increasePercent === undefined ? 10 : Number(context.increasePercent);
  const support = supportPercentFromDiscount(context.discountPercent === undefined ? 92 : context.discountPercent);
  const parts = [];

  if (Number.isFinite(support)) {
    parts.push(`这张表是扶持${percentText(support)}%`);
  }

  if (Number.isFinite(increase)) {
    parts.push(increase === 0 ? "没有涨价" : `有按10月15日涨价${percentText(increase)}%`);
  }

  if (!parts.length) return "我还没有上一张报价表的规则记录，请把产品编号和报价要求再发我一下。";
  return `${parts.join("，")}。`;
}

function explicitSupportPercent(parsed) {
  const support = supportPercentFromDiscount(parsed.discountPercent);
  return Number.isFinite(support) ? support : undefined;
}

function friendlyMissingProductMessage(rawText, context) {
  if (context.products?.length) {
    return "我知道你在接着上面聊，但这句话没看出是要底价还是报价表。你可以说“按刚才的产品发报价表”或“刚才那个底价多少”。";
  }
  const value = normalizedText(rawText);
  if (/(报价表|表格|excel|xlsx|报价|底价|价格|多少钱|多少)/.test(value)) {
    return "请把产品编号或关键词一起发来，例如“6029底价多少”或“星优6029返5%报价表”。";
  }
  return "我可以帮你查底价、做报价表，也可以接着上文修改客户名、扶持点或表格列名。请先发产品编号或关键词。";
}

function requestedOutputHeader(args, supportPriceQuoteRequested) {
  if (args.header || args.outputHeader) return args.header || args.outputHeader;
  return supportPriceQuoteRequested ? "扶持价" : undefined;
}

function sourcePathFolder(filePath) {
  return path.dirname(String(filePath || ""));
}

function sourceVariantLabel(file) {
  const base = String(file?.name || "").replace(/\.xlsx$/i, "");
  for (const variant of SOURCE_VARIANT_ALIASES) {
    if (variant.aliases.some((alias) => base.includes(alias))) return variant.label;
  }

  const afterProduct = base.match(/^\d+(?:[-~至到]\d+)*[-_\s]*(.+?)(?:\s*(?:报价表|价格表|报价|价格|表))?$/i)?.[1];
  if (afterProduct) {
    const cleaned = afterProduct
      .replace(/(?:报价表|价格表|报价|价格|表)$/g, "")
      .replace(/(?:抽屉柜|条纹箱|箱|柜|色系|系列|款)$/g, "")
      .replace(/\s+/g, "")
      .trim();
    if (cleaned) return cleaned;
  }

  const withoutProduct = base
    .replace(/\d+(?:[-~至到]\d+)*/g, " ")
    .replace(/报价表|价格表|报价|价格|表/g, " ")
    .replace(/\s+/g, "")
    .trim();
  return withoutProduct || base;
}

function uniqueSourceVariants(files) {
  const seen = new Set();
  const variants = [];
  for (const file of files || []) {
    const label = sourceVariantLabel(file);
    const key = label.toLowerCase();
    if (!label || seen.has(key)) continue;
    seen.add(key);
    variants.push({ label, file });
  }
  return variants;
}

function isAllVariantsRequested(text) {
  const value = normalizeLoose(text);
  return /(全部|全都|都要|都发|一起发|三个都|3个都|所有|每个|全发)/.test(value);
}

function asksVariantCount(text) {
  const value = normalizeLoose(text);
  return /(不是|不对|几个|多少个|有几|数量|数错)/.test(value);
}

function requestedVariantLabels(text, files = []) {
  const value = normalizeLoose(text);
  const labels = [];
  for (const variant of SOURCE_VARIANT_ALIASES) {
    if (variant.aliases.some((alias) => value.includes(normalizeLoose(alias)))) {
      labels.push(variant.label);
    }
  }

  for (const item of uniqueSourceVariants(files)) {
    if (value.includes(normalizeLoose(item.label))) labels.push(item.label);
  }

  return [...new Set(labels)];
}

function selectFilesByVariantLabels(files, labels) {
  if (!labels?.length) return [];
  const labelSet = new Set(labels.map((label) => label.toLowerCase()));
  return (files || []).filter((file) => labelSet.has(sourceVariantLabel(file).toLowerCase()));
}

function siblingQuoteFiles(matches) {
  const top = matches?.[0];
  if (!top) return [];
  if (isWarehouseRootFile(top)) return [top];
  const folder = sourcePathFolder(top.fullPath);
  const minScore = Math.max(600, Number(top.score || 0) * 0.92);
  return (matches || [])
    .filter((file) => sourcePathFolder(file.fullPath) === folder)
    .filter((file) => Number(file.score || 0) >= minScore)
    .sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
}

function isWarehouseRootFile(file) {
  const relativeFolder = path.dirname(String(file?.relativePath || ""));
  return relativeFolder === "." || relativeFolder === String(file?.warehouse || "");
}

function shouldAskSourceVariant({ rawText, siblingFiles, selectedLabels, context }) {
  if (!siblingFiles || siblingFiles.length <= 1) return false;
  if (selectedLabels.length > 0 || isAllVariantsRequested(rawText)) return false;
  if (context.pendingQuote === "source-variant") return false;
  return true;
}

function variantQuestionText(files) {
  const labels = uniqueSourceVariants(files).map((item) => item.label);
  return `这个产品同一个文件夹里有${labels.length}个报价表：${labels.join("、")}。需要哪几个？也可以回复“都要”。`;
}

function pendingFileChoiceContext(context) {
  return context.lastIntent === "awaiting-file-choice" && context.pendingQuote === "file-choice";
}

function fileChoiceMode(context) {
  return context.fileChoiceMode || "quote-file";
}

function pendingRebateContext(context) {
  return context.lastIntent === "awaiting-rebate-percent" && context.pendingQuote === "rebate-range";
}

function pendingSourceVariantContext(context) {
  return context.lastIntent === "awaiting-source-variant" && context.pendingQuote === "source-variant";
}

function sourceVariantMode(context) {
  return context.sourceVariantMode || "quote-file";
}

function lastSourceFiles(context) {
  return Array.isArray(context.lastSourceFiles)
    ? context.lastSourceFiles.filter((file) => file?.fullPath)
    : [];
}

function effectiveQuoteFields({ args, parsed, context, usesContextProduct, rebatePercent, pendingSourceVariant, pendingFileChoice }) {
  const discountFromRebate = Number.isFinite(Number(rebatePercent)) ? 100 - Number(rebatePercent) : undefined;
  return {
    customerName: contextCustomerName({ args, parsed, context, usesContextProduct, pendingSourceVariant, pendingFileChoice }),
    increasePercent: args.increase || args.increasePercent || parsed.increasePercent || (usesContextProduct ? context.increasePercent : undefined),
    discountPercent: args.discount || args.discountPercent || parsed.discountPercent || discountFromRebate || (usesContextProduct ? context.discountPercent : undefined),
  };
}

function contextCustomerName({ args, parsed, context, usesContextProduct, pendingSourceVariant, pendingFileChoice }) {
  if (args.customer || args.customerName) return args.customer || args.customerName;
  if (pendingSourceVariant) return context.customerName || "";
  if (pendingFileChoice) return parsed.customerName || context.customerName || "";
  return parsed.customerName || (usesContextProduct ? context.customerName : "");
}

function uniqueProducts(values) {
  const seen = new Set();
  const products = [];
  for (const value of values.flat().filter(Boolean)) {
    const product = String(value).trim();
    const key = product.toLowerCase();
    if (!product || seen.has(key)) continue;
    seen.add(key);
    products.push(product);
  }
  return products;
}

function contextProducts(parsed, context, shouldUseContext) {
  if (parsed.products?.length) return [];
  if (!shouldUseContext) return [];
  return context.products || (context.product ? [context.product] : []);
}

function optionDisplayName(file) {
  return String(file?.name || "")
    .replace(/\.xlsx$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function choiceQuestionText(files) {
  const lines = (files || []).slice(0, 8).map((file, index) => `${index + 1}. ${optionDisplayName(file)}`);
  return `我找到多个可能的报价表，请回复序号或产品编号：\n${lines.join("\n")}`;
}

function candidateIdentity(file) {
  return `${file?.fullPath || ""}`;
}

function distinctFileCandidates(matches) {
  const seen = new Set();
  const candidates = [];
  for (const file of matches || []) {
    const key = candidateIdentity(file);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    candidates.push(file);
  }
  return candidates;
}

function closeTopFileCandidates(matches, limit = 8) {
  const candidates = distinctFileCandidates(matches);
  const topScore = Number(candidates[0]?.score || 0);
  if (!topScore) return [];
  return candidates
    .filter((file) => Number(file.score || 0) >= Math.max(600, topScore * 0.92))
    .slice(0, limit);
}

function leadingProductCode(file) {
  return optionDisplayName(file).match(/([A-Za-z]*\d+(?:[-~至到]\d+)*[A-Za-z]*)/i)?.[1]?.toLowerCase() || "";
}

function allShareLeadingProductCode(files) {
  const codes = (files || []).map(leadingProductCode).filter(Boolean);
  return codes.length === files.length && new Set(codes).size === 1;
}

function shouldAskFileChoice({ rawText, matches, pendingFileChoice }) {
  if (pendingFileChoice) return false;
  if (isAllVariantsRequested(rawText)) return false;
  const candidates = closeTopFileCandidates(matches);
  return candidates.length > 1 && !allShareLeadingProductCode(candidates);
}

function numberFromChoiceText(text) {
  const value = normalizeLoose(text);
  const numeric = value.match(/^(?:第)?(\d{1,2})(?:个|号|项|款)?$/)?.[1];
  if (numeric) return Number(numeric);

  const chinese = [
    ["一", 1],
    ["二", 2],
    ["两", 2],
    ["三", 3],
    ["四", 4],
    ["五", 5],
    ["六", 6],
    ["七", 7],
    ["八", 8],
  ];
  for (const [word, number] of chinese) {
    if (value === word || value.includes(`第${word}`) || value.includes(`${word}个`) || value.includes(`${word}款`)) {
      return number;
    }
  }
  return null;
}

function selectPendingFileChoice(text, options = []) {
  if (!options.length) return null;
  const choiceNumber = numberFromChoiceText(text);
  if (choiceNumber && options[choiceNumber - 1]) return options[choiceNumber - 1];

  const value = normalizeLoose(text);
  if (!value) return null;

  const scored = options
    .map((file) => {
      const nameHaystack = normalizeLoose(file.name || "");
      const pathHaystack = normalizeLoose(file.relativePath || "");
      const code = String(file.name || "").match(/[A-Za-z]*\d+[A-Za-z]*/)?.[0] || "";
      let score = 0;
      if (code && value.includes(normalizeLoose(code))) score += 1000;
      if (nameHaystack.includes(value)) score += 800 + value.length;
      else if (pathHaystack.includes(value)) score += 120 + value.length;
      for (const part of value.match(/[A-Za-z]*\d+[A-Za-z]*/g) || []) {
        if (nameHaystack.includes(part)) score += 500 + part.length;
        else if (pathHaystack.includes(part)) score += 80 + part.length;
      }
      for (const char of new Set([...value].filter((item) => /[\u4e00-\u9fff]/.test(item)))) {
        if (nameHaystack.includes(char)) score += 5;
        else if (pathHaystack.includes(char)) score += 1;
      }
      return { file, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  if (!scored.length) return null;
  if (scored.length > 1 && scored[0].score === scored[1].score) return null;
  return scored[0].file;
}

function productQueryFromFile(file) {
  return leadingProductCode(file) || optionDisplayName(file);
}

function sourceFileRecord(file) {
  return {
    fullPath: file.fullPath,
    name: file.name,
    relativePath: file.relativePath,
  };
}

function sourceVariantAliases(label) {
  const normalizedLabel = normalizeLoose(label);
  const match = SOURCE_VARIANT_ALIASES.find((item) => (
    normalizeLoose(item.label) === normalizedLabel
    || item.aliases.some((alias) => normalizeLoose(alias) === normalizedLabel)
  ));
  const aliases = match ? [match.label, ...match.aliases] : [label];
  if (normalizedLabel === normalizeLoose("透明")) aliases.push("透白", "透黑", "透色");
  if (normalizedLabel === normalizeLoose("实色")) aliases.push("白灰", "深灰", "米白", "奶白", "纯色", "素色");
  return [...new Set(aliases.filter(Boolean).map(normalizeLoose))];
}

function filterInternalPriceResultBySourceVariant(result, file) {
  const label = sourceVariantLabel(file);
  const aliases = sourceVariantAliases(label);
  const negativeAliases = label === "透明" ? sourceVariantAliases("实色") : sourceVariantAliases("透明");
  const matches = (result.matches || []).filter((row) => {
    const haystack = normalizeLoose([
      row.groupSearchText,
      row.searchText,
      row.sku,
      row.color,
      row.sheetName,
    ].filter(Boolean).join(" "));
    if (aliases.some((alias) => alias && haystack.includes(alias))) return true;
    return !negativeAliases.some((alias) => alias && haystack.includes(alias))
      && normalizeLoose(row.groupSearchText || row.searchText).includes(normalizeLoose(label));
  });

  if (!matches.length) return result;
  return {
    ...result,
    query: `${productQueryFromFile(file)} · ${label}`,
    matches,
    total: matches.length,
  };
}

async function internalPriceResultForTarget(target, args) {
  const result = await searchInternalPrices(target.product, {
    warehouse: args.warehouse || "",
    limit: target.file ? Math.max(Number(args.limit || 0), 500) : (args.limit || 80),
    bottomPriceValue: args.bottomPriceValue || args["bottom-price-value"],
  });
  return target.file ? filterInternalPriceResultBySourceVariant(result, target.file) : result;
}

async function sendTextFallback({ projectName, targetSession, text }) {
  if (await sendFeishuText({ sessionKey: targetSession, text })) {
    return;
  }

  const ccConnect = ccConnectPath();
  const command = ccConnect ? process.execPath : "cc-connect";
  const commandArgs = ccConnect ? [ccConnect] : [];
  const sendArgs = [
    ...commandArgs,
    "send",
    "--project",
    projectName,
  ];
  if (targetSession) sendArgs.push("--session", targetSession);
  sendArgs.push("--text", text);
  await runCommand(command, sendArgs);
}

async function sendFileFallback({ projectName, targetSession, filePath }) {
  const ccConnect = ccConnectPath();
  const command = ccConnect ? process.execPath : "cc-connect";
  const commandArgs = ccConnect ? [ccConnect] : [];
  const sendArgs = [
    ...commandArgs,
    "send",
    "--project",
    projectName,
  ];
  if (targetSession) sendArgs.push("--session", targetSession);
  sendArgs.push("--file", filePath);
  await runCommand(command, sendArgs);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const projectName = process.env.CC_CONNECT_PROJECT || "remote-quote";
  let rawText = args.text || args.message || args.prompt || args._?.join(" ");
  let targetSession = args.session || args.s || process.env.CC_SESSION_KEY || process.env.CC_HOOK_SESSION_KEY || "";
  if (args.latestMessage || args["latest-message"]) {
    const latest = await readLatestUserMessage(projectName, targetSession);
    rawText = latest.content;
    targetSession = targetSession || latest.sessionKey;
  }
  const parsed = rawText ? await parseQuoteRequest(rawText) : {};
  const quoteFileRequested = wantsQuoteFile(rawText) || wantsSupportPriceQuoteFile(rawText) || rejectsBottomPriceMode(rawText);
  const bottomPriceQuoteRequested = wantsBottomPriceQuoteFile(rawText);
  const supportPriceQuoteRequested = wantsSupportPriceQuoteFile(rawText) || rejectsBottomPriceMode(rawText);
  const context = await readQuoteContext(targetSession);
  const pendingSourceVariantFromContext = pendingSourceVariantContext(context);
  const pendingFileChoiceFromContext = pendingFileChoiceContext(context);
  const pendingSourceVariantMode = pendingSourceVariantFromContext ? sourceVariantMode(context) : "";

  if (asksQuoteSummary(rawText) && context.products?.length) {
    const text = quoteSummaryText(context);
    if (args.dryRun || args["dry-run"]) {
      console.log(text);
      return;
    }
    await sendTextFallback({ projectName, targetSession, text });
    return;
  }

  const shouldUseContextProducts = quoteFileRequested
    || wantsContextFollowUp(rawText)
    || pendingSourceVariantFromContext
    || pendingFileChoiceFromContext
    || Boolean(parsed.customerName)
    || hasExplicitQuoteFormula(args, parsed);
  const usesContextProduct = (
    pendingSourceVariantFromContext
    || pendingFileChoiceFromContext
    || (!parsed.products?.length && !parsed.product && shouldUseContextProducts)
  ) && Boolean(context.products?.length || context.product);
  const products = uniqueProducts([
    args.product,
    args.p,
    pendingSourceVariantFromContext || pendingFileChoiceFromContext ? undefined : parsed.products,
    pendingSourceVariantFromContext || pendingFileChoiceFromContext ? undefined : parsed.product,
    pendingSourceVariantFromContext || pendingFileChoiceFromContext
      ? (context.products || (context.product ? [context.product] : []))
      : contextProducts(parsed, context, shouldUseContextProducts),
    !rawText ? args._?.[0] : undefined,
  ]);
  const product = products[0];

  if (!product) {
    throw new Error(friendlyMissingProductMessage(rawText, context));
  }

  const pendingRebate = pendingRebateContext(context) && usesContextProduct;
  const pendingSourceVariant = pendingSourceVariantFromContext && usesContextProduct;
  const pendingFileChoice = pendingFileChoiceFromContext && usesContextProduct;
  const pendingFileChoiceMode = pendingFileChoice ? fileChoiceMode(context) : "";
  const rebatePercent = pendingRebate ? explicitSupportPercent(parsed) : undefined;
  const shouldCreateQuote = quoteFileRequested
    || pendingRebate
    || (pendingSourceVariant && pendingSourceVariantMode !== "bottom-price")
    || (pendingFileChoice && pendingFileChoiceMode !== "bottom-price")
    || hasExplicitQuoteFormula(args, parsed)
    || args.forceQuote
    || args["force-quote"];
  const bottomPriceMode = supportPriceQuoteRequested
    ? false
    : bottomPriceQuoteRequested
      || (quoteFileRequested && !hasExplicitQuoteFormula(args, parsed) && context.lastIntent === "bottom-price")
      || (quoteFileRequested && !hasExplicitQuoteFormula(args, parsed) && context.bottomPriceMode === true && !rejectsBottomPriceMode(rawText))
      || pendingRebate;

  let bottomPriceSourceFiles = [];
  let bottomPriceContextSourceFiles = [];
  if (!shouldCreateQuote && !args.sourcePath) {
    const sourceMatches = pendingFileChoice && Array.isArray(context.fileOptions)
      ? context.fileOptions
      : await findQuoteFiles(product, args.warehouse || "");
    const chosenPendingFile = pendingFileChoice
      ? selectPendingFileChoice(rawText, context.fileOptions)
      : null;
    const pendingBottomSourceVariant = pendingSourceVariant && pendingSourceVariantMode === "bottom-price";
    const bottomSiblings = pendingBottomSourceVariant && Array.isArray(context.sourceOptions)
      ? context.sourceOptions
      : siblingQuoteFiles(sourceMatches);
    const labels = requestedVariantLabels(rawText, bottomSiblings);
    const selected = isAllVariantsRequested(rawText)
      ? bottomSiblings
      : selectFilesByVariantLabels(bottomSiblings, labels);

    if (pendingFileChoice && pendingFileChoiceMode === "bottom-price" && !chosenPendingFile) {
      const text = `${choiceQuestionText(context.fileOptions)}\n请直接回复序号，例如“1”，也可以回复产品编号。`;
      if (args.dryRun || args["dry-run"]) {
        console.log(text);
        return;
      }
      await sendTextFallback({ projectName, targetSession, text });
      return;
    }

    if (chosenPendingFile && pendingFileChoiceMode === "bottom-price") {
      products.splice(0, products.length, productQueryFromFile(chosenPendingFile));
      bottomPriceContextSourceFiles = [chosenPendingFile];
    } else if (pendingBottomSourceVariant && selected.length === 0) {
      const text = `${variantQuestionText(bottomSiblings)} 请直接回复颜色/版本名，例如“透明”或“都要”。`;
      if (args.dryRun || args["dry-run"]) {
        console.log(text);
        return;
      }
      await sendTextFallback({ projectName, targetSession, text });
      return;
    } else if (pendingBottomSourceVariant) {
      bottomPriceSourceFiles = selected;
      bottomPriceContextSourceFiles = selected;
    } else if (!pendingFileChoice && shouldAskFileChoice({
      rawText,
      matches: sourceMatches,
      pendingFileChoice,
    })) {
      const candidates = closeTopFileCandidates(sourceMatches);
      const text = choiceQuestionText(candidates);
      await saveQuoteContext(targetSession, {
        products,
        customerName: args.customer || args.customerName || parsed.customerName || context.customerName || "",
        increasePercent: args.increase || args.increasePercent || parsed.increasePercent || context.increasePercent,
        discountPercent: args.discount || args.discountPercent || parsed.discountPercent || context.discountPercent,
        lastIntent: "awaiting-file-choice",
        pendingQuote: "file-choice",
        fileChoiceMode: "bottom-price",
        bottomPriceMode: true,
        fileOptions: candidates,
        sourceOptions: [],
        rawText,
      });
      if (args.dryRun || args["dry-run"]) {
        console.log(text);
        return;
      }
      await sendTextFallback({ projectName, targetSession, text });
      return;
    } else if (shouldAskSourceVariant({
      rawText,
      siblingFiles: bottomSiblings,
      selectedLabels: labels,
      context,
    })) {
      const text = variantQuestionText(bottomSiblings);
      await saveQuoteContext(targetSession, {
        products,
        customerName: args.customer || args.customerName || parsed.customerName || context.customerName || "",
        increasePercent: args.increase || args.increasePercent || parsed.increasePercent || context.increasePercent,
        discountPercent: args.discount || args.discountPercent || parsed.discountPercent || context.discountPercent,
        lastIntent: "awaiting-source-variant",
        pendingQuote: "source-variant",
        sourceVariantMode: "bottom-price",
        bottomPriceMode: true,
        sourceOptions: bottomSiblings,
        rawText,
      });
      if (args.dryRun || args["dry-run"]) {
        console.log(text);
        return;
      }
      await sendTextFallback({ projectName, targetSession, text });
      return;
    }
  }

  let sourceFiles = [];
  if (shouldCreateQuote && !args.sourcePath) {
    const sourceMatches = pendingFileChoice && Array.isArray(context.fileOptions)
      ? context.fileOptions
      : await findQuoteFiles(product, args.warehouse || "");
    const chosenPendingFile = pendingFileChoice
      ? selectPendingFileChoice(rawText, context.fileOptions)
      : null;
    if (pendingFileChoice && !chosenPendingFile) {
      const text = `${choiceQuestionText(context.fileOptions)}\n请直接回复序号，例如“1”，也可以回复产品编号。`;
      if (args.dryRun || args["dry-run"]) {
        console.log(text);
        return;
      }
      await sendTextFallback({ projectName, targetSession, text });
      return;
    }
    if (chosenPendingFile) sourceFiles = [chosenPendingFile];

    const siblings = pendingSourceVariant && Array.isArray(context.sourceOptions)
      ? context.sourceOptions
      : (chosenPendingFile ? [chosenPendingFile] : siblingQuoteFiles(sourceMatches));
    const labels = requestedVariantLabels(rawText, siblings);
    const selected = isAllVariantsRequested(rawText)
      ? siblings
      : selectFilesByVariantLabels(siblings, labels);
    const renameLastQuote = wantsRenameLastQuote(rawText);
    const previousFiles = lastSourceFiles(context);

    if (pendingSourceVariant && selected.length === 0) {
      const text = asksVariantCount(rawText)
        ? `${variantQuestionText(siblings)} 刚才如果数量不对，以这个文件夹实际文件数为准。`
        : `${variantQuestionText(siblings)} 请直接回复颜色/版本名，例如“透明和中古风”或“都要”。`;
      await saveQuoteContext(targetSession, {
        products,
        customerName: args.customer || args.customerName || parsed.customerName || context.customerName || "",
        increasePercent: args.increase || args.increasePercent || parsed.increasePercent || context.increasePercent,
        discountPercent: args.discount || args.discountPercent || parsed.discountPercent || context.discountPercent,
        lastIntent: "awaiting-source-variant",
        pendingQuote: "source-variant",
        sourceVariantMode: "quote-file",
        bottomPriceMode,
        sourceOptions: siblings,
        rawText,
      });
      if (args.dryRun || args["dry-run"]) {
        console.log(text);
        return;
      }
      await sendTextFallback({ projectName, targetSession, text });
      return;
    }

    const reusePreviousFiles = previousFiles.length
      && usesContextProduct
      && !parsed.product
      && !parsed.products?.length
      && !chosenPendingFile
      && !pendingSourceVariant
      && !pendingFileChoice;

    if (renameLastQuote && previousFiles.length) {
      sourceFiles = previousFiles;
    } else if (reusePreviousFiles) {
      sourceFiles = previousFiles;
    } else if (!sourceFiles.length && shouldAskFileChoice({
      rawText,
      matches: sourceMatches,
      pendingFileChoice,
    })) {
      const candidates = closeTopFileCandidates(sourceMatches);
      const text = choiceQuestionText(candidates);
      await saveQuoteContext(targetSession, {
        products,
        customerName: args.customer || args.customerName || parsed.customerName || context.customerName || "",
        increasePercent: args.increase || args.increasePercent || parsed.increasePercent || context.increasePercent,
        discountPercent: args.discount || args.discountPercent || parsed.discountPercent || context.discountPercent,
        lastIntent: "awaiting-file-choice",
        pendingQuote: "file-choice",
        fileChoiceMode: "quote-file",
        bottomPriceMode,
        fileOptions: candidates,
        sourceOptions: [],
        rawText,
      });
      if (args.dryRun || args["dry-run"]) {
        console.log(text);
        return;
      }
      await sendTextFallback({ projectName, targetSession, text });
      return;
    } else if (shouldAskSourceVariant({
      rawText,
      siblingFiles: siblings,
      selectedLabels: labels,
      context,
    })) {
      const text = variantQuestionText(siblings);
      await saveQuoteContext(targetSession, {
        products,
        customerName: args.customer || args.customerName || parsed.customerName || context.customerName || "",
        increasePercent: args.increase || args.increasePercent || parsed.increasePercent || context.increasePercent,
        discountPercent: args.discount || args.discountPercent || parsed.discountPercent || context.discountPercent,
        lastIntent: "awaiting-source-variant",
        pendingQuote: "source-variant",
        sourceVariantMode: "quote-file",
        bottomPriceMode,
        sourceOptions: siblings,
        rawText,
      });
      if (args.dryRun || args["dry-run"]) {
        console.log(text);
        return;
      }
      await sendTextFallback({ projectName, targetSession, text });
      return;
    }

    if (!sourceFiles.length) sourceFiles = selected;
  }

  if (shouldCreateQuote && bottomPriceMode && !Number.isFinite(Number(rebatePercent))) {
    const ranges = [];
    const internalTargets = bottomPriceSourceFiles.length
      ? bottomPriceSourceFiles.map((file) => ({ product: productQueryFromFile(file), file }))
      : products.map((currentProduct) => ({ product: currentProduct, file: null }));

    for (const target of internalTargets) {
      const result = await internalPriceResultForTarget(target, args);
      const range = ambiguousRebateRange(result);
      if (range) ranges.push(range);
    }
    if (ranges.length) {
      const range = ranges.reduce((merged, item) => ({
        min: Math.min(merged.min, item.min),
        max: Math.max(merged.max, item.max),
      }));
      const text = `这个产品底价是返点${percentText(range.min)}%-${percentText(range.max)}%，需要先确认按返几个点做报价表？`;
      await saveQuoteContext(targetSession, {
        products,
        customerName: args.customer || args.customerName || parsed.customerName || context.customerName || "",
        increasePercent: args.increase || args.increasePercent || parsed.increasePercent || context.increasePercent,
        discountPercent: args.discount || args.discountPercent || parsed.discountPercent || context.discountPercent,
        lastIntent: "awaiting-rebate-percent",
        pendingQuote: "rebate-range",
        bottomPriceMode: true,
        rawText,
      });
      if (args.dryRun || args["dry-run"]) {
        console.log(text);
        return;
      }
      await sendTextFallback({ projectName, targetSession, text });
      return;
    }
  }

  if (product && !shouldCreateQuote) {
    const reports = [];
    const internalTargets = bottomPriceSourceFiles.length
      ? bottomPriceSourceFiles.map((file) => ({ product: productQueryFromFile(file), file }))
      : products.map((currentProduct) => ({ product: currentProduct, file: null }));

    for (const [targetIndex, target] of internalTargets.entries()) {
      const result = await internalPriceResultForTarget(target, args);
      const report = formatInternalPriceReport(result, { maxRows: args.maxRows || args.limit || 40 });

      if (args.dryRun || args["dry-run"]) {
        reports.push(report);
        continue;
      }

      let sentCard = false;
      try {
        sentCard = await sendFeishuInternalPriceCards({
          sessionKey: targetSession,
          result,
          maxRows: args.maxRows || args.limit || 40,
          rowsPerCard: args.rowsPerCard || args["rows-per-card"] || 8,
          mention: targetIndex === 0,
        });
      } catch (error) {
        console.error(`底价卡片发送失败，改发文字：${error.message}`);
      }

      if (!sentCard) {
        await sendTextFallback({ projectName, targetSession, text: report });
      }
    }

    const savedBottomPriceMode = wantsBottomPriceOnly(rawText)
      || pendingFileChoiceMode === "bottom-price"
      || pendingSourceVariantMode === "bottom-price"
      || context.bottomPriceMode === true;
    const savedLastSourceFiles = bottomPriceContextSourceFiles.length
      ? bottomPriceContextSourceFiles.map(sourceFileRecord)
      : lastSourceFiles(context);

    if (args.dryRun || args["dry-run"]) {
      await saveQuoteContext(targetSession, {
        products,
        customerName: parsed.customerName || context.customerName || "",
        lastIntent: savedBottomPriceMode ? "bottom-price" : "product-reference",
        bottomPriceMode: savedBottomPriceMode,
        pendingQuote: "",
        fileOptions: [],
        fileChoiceMode: "",
        sourceOptions: [],
        sourceVariantMode: "",
        lastSourceFiles: savedLastSourceFiles,
        rawText,
      });
      console.log(reports.join("\n\n---\n\n"));
      return;
    }

    await saveQuoteContext(targetSession, {
      products,
      customerName: parsed.customerName || context.customerName || "",
      lastIntent: savedBottomPriceMode ? "bottom-price" : "product-reference",
      bottomPriceMode: savedBottomPriceMode,
      pendingQuote: "",
      fileOptions: [],
      fileChoiceMode: "",
      sourceOptions: [],
      sourceVariantMode: "",
      lastSourceFiles: savedLastSourceFiles,
      rawText,
    });
    return;
  }

  const quotes = [];
  const fields = effectiveQuoteFields({
    args,
    parsed,
    context,
    usesContextProduct,
    rebatePercent,
    pendingSourceVariant,
    pendingFileChoice,
  });
  const quoteTargets = sourceFiles.length
    ? sourceFiles.map((file) => ({ product, sourcePath: file.fullPath }))
    : products.map((currentProduct) => ({ product: currentProduct, sourcePath: args.sourcePath }));
  for (const target of quoteTargets) {
    const quote = await createQuote({
      product: target.product,
      customerName: fields.customerName,
      warehouse: args.warehouse,
      increasePercent: fields.increasePercent,
      discountPercent: fields.discountPercent,
      skipIncrease: args.skipIncrease || args["skip-increase"] || parsed.skipIncrease,
      outputHeader: requestedOutputHeader(args, supportPriceQuoteRequested),
      bottomPriceMode,
      rebatePercent,
      sourcePath: target.sourcePath,
    });
    quotes.push(quote);
  }

  if (args.dryRun || args["dry-run"]) {
    await saveQuoteContext(targetSession, {
      products,
      customerName: fields.customerName || "",
      increasePercent: fields.increasePercent,
      discountPercent: fields.discountPercent,
      lastIntent: bottomPriceMode ? "bottom-price-quote-file" : "quote-file",
      bottomPriceMode,
        pendingQuote: "",
        fileOptions: [],
        fileChoiceMode: "",
        sourceOptions: [],
      lastSourceFiles: quotes.map((quote) => ({
        fullPath: quote.source.fullPath,
        name: quote.source.name,
        relativePath: quote.source.relativePath,
      })),
      rawText,
    });
    console.log(JSON.stringify(quotes.map((quote) => ({
      outputPath: quote.outputPath,
      outputFileName: path.basename(quote.outputPath),
      sourcePath: quote.source.fullPath,
      changedSheets: quote.changedSheets,
    })), null, 2));
    return;
  }

  for (let index = 0; index < quotes.length; index += 1) {
    const quote = quotes[index];
    if (!await sendFeishuFile({ sessionKey: targetSession, filePath: quote.outputPath, mention: index === 0 })) {
      await sendFileFallback({ projectName, targetSession, filePath: quote.outputPath });
    }
  }

  await saveQuoteContext(targetSession, {
    products,
    customerName: fields.customerName || "",
    increasePercent: fields.increasePercent,
    discountPercent: fields.discountPercent,
    lastIntent: bottomPriceMode ? "bottom-price-quote-file" : "quote-file",
    bottomPriceMode,
    pendingQuote: "",
    fileOptions: [],
    fileChoiceMode: "",
    sourceOptions: [],
    lastSourceFiles: quotes.map((quote) => ({
      fullPath: quote.source.fullPath,
      name: quote.source.name,
      relativePath: quote.source.relativePath,
    })),
    rawText,
  });
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
