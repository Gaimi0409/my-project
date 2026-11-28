const { findQuoteFiles, findQuoteFilesInList, listQuoteFiles } = require("./fileIndex");

const NOISE_WORDS = [
  "远程报价软件",
  "自动报价软件",
  "报价机器人",
  "机器人",
  "智能体",
  "报价表",
  "报价",
  "扶持",
  "支持",
  "返点",
  "返",
  "底价",
  "最低价",
  "成本价",
  "内部价",
  "扶持价",
  "支持价",
  "产品名称",
  "产品名",
  "产品",
  "客户名称",
  "客户名",
  "客户",
  "客人",
  "名字",
  "名称",
  "帮我",
  "给我",
  "发我",
  "发一下",
  "发",
  "做一份",
  "做个",
  "生成",
  "一份",
  "一下",
  "新增列",
  "新列",
  "不要写",
  "不要",
  "写",
  "改成",
  "改为",
  "换成",
  "换为",
  "表格",
  "表",
];

const PRODUCT_LABEL_RE = /(?:产品名称|产品名|产品|货号|款号|型号|编号|款)\s*[:：]?\s*([A-Za-z0-9\u4e00-\u9fff_-]+)/i;
const CUSTOMER_LABEL_RE = /(?:客户名字|客户名称|客户名|客户|客人)\s*(?:名字|名称)?\s*(?:叫|改成|改为|改|换成|换为|是|为|=|:|：)?\s*([A-Za-z0-9\u4e00-\u9fff_-]+)/i;
const NUMBER_SOURCE = "(?:[+-]|负)?(?:\\d+(?:\\.\\d+)?|[零〇一二两三四五六七八九十百]+(?:点[零〇一二两三四五六七八九]+)?)";
const POINT_UNIT_SOURCE = "%|百分点|个点|点";
const DISCOUNT_UNIT_SOURCE = `折|${POINT_UNIT_SOURCE}`;
const CHINESE_DIGITS = new Map([
  ["零", 0],
  ["〇", 0],
  ["一", 1],
  ["二", 2],
  ["两", 2],
  ["三", 3],
  ["四", 4],
  ["五", 5],
  ["六", 6],
  ["七", 7],
  ["八", 8],
  ["九", 9],
]);

function normalizeText(text) {
  return String(text || "")
    .normalize("NFKC")
    .replace(/<at\b[^>]*>.*?<\/at>/gi, " ")
    .replace(/\./g, (match, offset, source) => (/\d/.test(source[offset - 1] || "") && /\d/.test(source[offset + 1] || "") ? "." : " "))
    .replace(/[，、。；;,]/g, " ")
    .replace(new RegExp(`百分之\\s*(${NUMBER_SOURCE})`, "g"), " $1%")
    .replace(/(\d)\s*折\s*(\d)(?!\d)/g, "$1.$2折")
    .replace(/([零〇一二两三四五六七八九])\s*折\s*([零〇一二两三四五六七八九])(?=\D|$)/g, "$1点$2折")
    .replace(/\s+/g, " ")
    .trim();
}

function parseChineseInteger(value) {
  const chars = [...String(value || "")];
  if (!chars.length) return 0;
  if (chars.every((char) => CHINESE_DIGITS.has(char))) {
    return Number(chars.map((char) => CHINESE_DIGITS.get(char)).join(""));
  }

  let total = 0;
  let current = 0;
  for (const char of chars) {
    if (CHINESE_DIGITS.has(char)) {
      current = CHINESE_DIGITS.get(char);
    } else if (char === "十") {
      total += (current || 1) * 10;
      current = 0;
    } else if (char === "百") {
      total += (current || 1) * 100;
      current = 0;
    } else {
      return undefined;
    }
  }
  return total + current;
}

function parseChineseNumeric(value) {
  let raw = String(value || "").trim();
  let sign = 1;
  if (raw.startsWith("-") || raw.startsWith("负")) {
    sign = -1;
    raw = raw.slice(1);
  } else if (raw.startsWith("+")) {
    raw = raw.slice(1);
  }

  const [integerPart, decimalPart, extra] = raw.split("点");
  if (extra !== undefined) return undefined;
  const integer = parseChineseInteger(integerPart || "零");
  if (integer === undefined) return undefined;
  if (decimalPart === undefined) return sign * integer;
  const decimalDigits = [...decimalPart].map((char) => CHINESE_DIGITS.get(char));
  if (decimalDigits.some((digit) => digit === undefined)) return undefined;
  return sign * Number(`${integer}.${decimalDigits.join("")}`);
}

function parseNumeric(value) {
  const raw = String(value || "").replace(/,/g, "").trim();
  const numeric = Number(raw.replace(/^负/, "-").replace(/点/g, "."));
  if (Number.isFinite(numeric)) return numeric;
  const chineseNumeric = parseChineseNumeric(raw);
  return Number.isFinite(chineseNumeric) ? chineseNumeric : undefined;
}

function normalizeDiscount(value, matchedText, unit = "") {
  const numeric = parseNumeric(value);
  if (numeric === undefined) return undefined;
  const text = String(matchedText || "");
  const looksLikeDeduction = /(打折|折扣|优惠|扶持|让利|让点|让|少|减免|减价|减|降价|降|下浮|扣点|扣|返点|返利|返现|返|回扣|补贴|补|抹掉|抹|去掉|去|便宜|让步|优惠点|扶持点)/.test(text);
  const looksLikePointDeduction = new RegExp(`(?:打|按|给|做到|做成)\\s*${NUMBER_SOURCE}\\s*(?:${POINT_UNIT_SOURCE})`).test(text);
  const explicitFold = unit === "折" || new RegExp(`(?:打|按|给|做到|做成)?\\s*${NUMBER_SOURCE}\\s*折`).test(text);
  const hasPercentUnit = !explicitFold && (unit === "%" || text.includes("%") || /百分点|个点|点/.test(text));

  if (explicitFold && numeric <= 10) return Math.round(numeric * 1000) / 100;
  if (explicitFold) return numeric;
  if (hasPercentUnit && !explicitFold && numeric > 0 && numeric < 50) {
    return Math.round((100 - numeric) * 100) / 100;
  }
  if (hasPercentUnit && numeric > 0 && numeric < 50 && (looksLikeDeduction || looksLikePointDeduction)) {
    return Math.round((100 - numeric) * 100) / 100;
  }
  if (!explicitFold && looksLikeDeduction && numeric > 0 && numeric < 20) {
    return Math.round((100 - numeric) * 100) / 100;
  }
  return numeric;
}

function collectFirstMatch(text, patterns, valueFormatter = parseNumeric) {
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    const match = pattern.exec(text);
    if (!match) continue;
    const value = valueFormatter(match[1], match[0], match[2] || "");
    if (value === undefined) continue;
    return {
      value,
      span: [match.index, match.index + match[0].length],
    };
  }
  return null;
}

function collectTrailingChinesePointDiscount(text) {
  const pattern = new RegExp(`([零〇一二两三四五六七八九十百]+)\\s*(${POINT_UNIT_SOURCE})`, "g");
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const previousChar = match.index > 0 ? text[match.index - 1] : "";
    if (!/[\u4e00-\u9fff]/.test(previousChar)) continue;
    if (match[1].length <= 1 || /[十百]/.test(match[1])) continue;
    const tail = match[1].slice(-1);
    if (!CHINESE_DIGITS.has(tail)) continue;
    const value = normalizeDiscount(tail, `${tail}${match[2]}`, match[2]);
    if (value === undefined) continue;
    return {
      value,
      span: [match.index + match[1].length - 1, match.index + match[0].length],
    };
  }
  return null;
}

function normalizeTrailingChineseFoldValue(value) {
  const raw = String(value || "");
  if (!raw) return "";
  if (raw.includes("点")) {
    const pointIndex = raw.lastIndexOf("点");
    return `${raw.slice(Math.max(0, pointIndex - 1), pointIndex)}${raw.slice(pointIndex)}`;
  }

  const lastTwo = raw.slice(-2);
  if (lastTwo.length === 2 && [...lastTwo].every((char) => CHINESE_DIGITS.has(char))) {
    const twoDigitValue = parseChineseNumeric(lastTwo);
    if (twoDigitValue >= 60 && twoDigitValue <= 99) return lastTwo;
  }

  const numeric = parseChineseNumeric(raw);
  if (Number.isFinite(numeric) && numeric >= 60 && numeric <= 99) return raw;
  return raw.slice(-1);
}

function collectTrailingChineseFoldDiscount(text) {
  const pattern = /([零〇一二两三四五六七八九十百]+(?:点[零〇一二两三四五六七八九]+)?)\s*折/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const previousChar = match.index > 0 ? text[match.index - 1] : "";
    if (!/[\u4e00-\u9fff]/.test(previousChar)) continue;
    const valueText = normalizeTrailingChineseFoldValue(match[1]);
    const value = normalizeDiscount(valueText, `${valueText}折`, "折");
    if (value === undefined) continue;
    return {
      value,
      span: [match.index + match[1].length - valueText.length, match.index + match[0].length],
    };
  }
  return null;
}

function parsePriceParts(text) {
  const skipIncreaseMatch = /(?:不涨价\s*10%?|不涨\s*10%?|不加价\s*10%?|(?:不参加|不参与)\s*(?:(?:10月15日|4月1日)\s*)?(?:涨价|加价)(?:\s*10%?)?|不涨价|不涨|不加价)/.exec(text);
  const skipIncrease = Boolean(skipIncreaseMatch);
  const skipIncreaseSpan = skipIncreaseMatch && [skipIncreaseMatch.index, skipIncreaseMatch.index + skipIncreaseMatch[0].length];
  const increase = collectFirstMatch(text, [
    new RegExp(`(?:成本上调|成本上浮|涨价|加价|提价|上调|上浮|提高|提升|涨|加)\\s*(${NUMBER_SOURCE})\\s*(?:${POINT_UNIT_SOURCE})?`, "i"),
    new RegExp(`(${NUMBER_SOURCE})\\s*(?:${POINT_UNIT_SOURCE})\\s*(?:成本上调|成本上浮|涨价|加价|提价|上调|上浮|提高|提升|涨|加)`, "i"),
  ]);

  const discountText = blankSpans(text, [skipIncreaseSpan, increase?.span].filter(Boolean));
  const noDiscount = collectNoDiscount(discountText);
  const labeledDiscount = collectFirstMatch(discountText, [
    new RegExp(`(?:打折|折扣|扶持|优惠|让利|让点|让|少|减免|减价|减|降价|降|下浮|扣点|扣|返点|返利|返现|返|回扣|补贴|补|抹掉|抹|去掉|去|便宜|让步|优惠点|扶持点)\\s*(${NUMBER_SOURCE})\\s*(${DISCOUNT_UNIT_SOURCE})?`, "i"),
    new RegExp(`(?:打|按|给|做到|做成)\\s*(${NUMBER_SOURCE})\\s*(${DISCOUNT_UNIT_SOURCE})?`, "i"),
  ], normalizeDiscount);
  const discount = noDiscount || labeledDiscount || collectTrailingChinesePointDiscount(discountText) || collectTrailingChineseFoldDiscount(discountText) || collectFirstMatch(discountText, [
    new RegExp(`(${NUMBER_SOURCE})\\s*(${DISCOUNT_UNIT_SOURCE})\\s*(?:折扣|优惠|扶持|让利|让点|让|少|减免|减价|减|降价|降|下浮|扣点|扣|返点|返利|返现|返|回扣|补贴|补|抹掉|抹|去掉|去|便宜|让步|优惠点|扶持点)?`, "i"),
  ], normalizeDiscount) || collectTrailingChinesePointDiscount(discountText) || collectTrailingChineseFoldDiscount(discountText);

  return {
    increasePercent: skipIncrease ? 0 : increase?.value,
    discountPercent: discount?.value,
    spans: [
      skipIncreaseSpan,
      increase?.span,
      discount?.span,
    ].filter(Boolean),
    skipIncrease,
  };
}

function collectNoDiscount(text) {
  const match = /(?:无|不|没有|没|免|0)\s*(?:返点|返利|返现|返|扶持|支持|优惠|折扣|打折|扣点)|(?:原价|不打折|不要返点|不要返|不用返点|不用返)/i.exec(text);
  if (!match) return null;
  return {
    value: 100,
    span: [match.index, match.index + match[0].length],
  };
}

function blankSpans(text, spans) {
  const chars = [...text];
  for (const [start, end] of spans) {
    for (let index = start; index < end && index < chars.length; index += 1) {
      chars[index] = " ";
    }
  }
  return chars.join("");
}

function scoreMatchList(matches) {
  if (!matches.length) return 0;
  return Number(matches[0].score || 0);
}

function digitProductCandidates(text, spans) {
  const withoutPrices = blankSpans(text, spans);
  const candidates = [];
  for (const match of withoutPrices.matchAll(/[A-Za-z]*\d+[A-Za-z]*/g)) {
    const part = match[0];
    const parts = [part, ...(part.match(/\d+/g) || [])];
    for (const candidate of parts) {
      if (!candidate || candidate.length < 2) continue;
      candidates.push({
        product: candidate,
        index: match.index,
      });
    }
  }
  return candidates;
}

async function productsFromDigits(text, spans, files) {
  const candidates = digitProductCandidates(text, spans);
  const byTopFile = new Map();

  for (const candidate of candidates) {
    const matches = files ? findQuoteFilesInList(files, candidate.product) : await findQuoteFiles(candidate.product);
    const score = scoreMatchList(matches);
    if (score <= 0) continue;

    const topFile = matches[0]?.fullPath || candidate.product;
    const current = byTopFile.get(topFile);
    if (!current || score > current.score || candidate.product.length > current.product.length) {
      byTopFile.set(topFile, {
        product: candidate.product,
        token: candidate.product,
        score,
        index: candidate.index,
        topFile,
      });
    }
  }

  return [...byTopFile.values()].sort((a, b) => a.index - b.index || b.score - a.score);
}

async function productsFromText(text, spans, files) {
  const cleanedInput = cleanForMatch(blankSpans(text, spans));
  if (!cleanedInput) return [];

  const quoteFiles = files || await listQuoteFiles();
  const candidates = [];
  const chars = [...cleanedInput];
  const maxLength = Math.min(24, chars.length);

  for (let start = 0; start < chars.length; start += 1) {
    for (let length = 2; length <= maxLength && start + length <= chars.length; length += 1) {
      const token = chars.slice(start, start + length).join("");
      if (!usefulProductToken(token)) continue;

      const matches = findQuoteFilesInList(quoteFiles, token);
      const topScore = scoreMatchList(matches);
      if (topScore < 300) continue;

      candidates.push({
        product: token,
        token,
        score: topScore + token.length * 20,
        index: start,
        end: start + length,
        topFile: matches[0]?.fullPath || token,
      });
    }
  }

  return selectProductTextCandidates(candidates);
}

function selectProductTextCandidates(candidates) {
  const selected = [];
  const sorted = [...candidates].sort((a, b) => (
    b.score - a.score
    || (b.end - b.index) - (a.end - a.index)
    || a.index - b.index
  ));

  for (const candidate of sorted) {
    if (selected.some((item) => rangesOverlap(item.index, item.end, candidate.index, candidate.end))) continue;
    selected.push(candidate);
    if (selected.length >= 8) break;
  }

  return selected.sort((a, b) => a.index - b.index || b.score - a.score);
}

function rangesOverlap(leftStart, leftEnd, rightStart, rightEnd) {
  return leftStart < rightEnd && rightStart < leftEnd;
}

async function inferProducts(text, spans) {
  const withoutPrices = blankSpans(text, spans);
  const files = await listQuoteFiles();
  const labeled = withoutPrices.match(PRODUCT_LABEL_RE);
  if (labeled?.[1]) {
    const labeledDigitProducts = await productsFromDigits(labeled[1], [], files);
    if (labeledDigitProducts.length) return labeledDigitProducts.map((product) => ({ ...product, score: product.score + 10000 }));

    return [{ product: labeled[1], token: labeled[1], score: 10000, index: labeled.index }];
  }

  const digitProducts = await productsFromDigits(text, spans, files);
  if (digitProducts.length) return digitProducts;

  return productsFromText(text, spans, files);
}

function cleanForMatch(value) {
  let text = normalizeText(value).toLowerCase()
    .replace(/(?:这|那)\s*[零一二两三四五六七八九十\d]*\s*(?:个|份|张)?\s*(?:文件|报价表|表格)/g, " ");
  for (const word of NOISE_WORDS) {
    text = text.replaceAll(word.toLowerCase(), " ");
  }
  return text
    .replace(/(?:成本上调|成本上浮|涨价|加价|提价|上调|上浮|提高|提升|涨|加|打折|折扣|打|按|扶持|优惠|折)/g, " ")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "")
    .trim();
}

function longestCommonSubstring(a, b) {
  if (!a || !b) return "";
  let previous = new Array(b.length + 1).fill(0);
  let bestLength = 0;
  let bestEnd = 0;

  for (let i = 1; i <= a.length; i += 1) {
    const current = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j += 1) {
      if (a[i - 1] !== b[j - 1]) continue;
      current[j] = previous[j - 1] + 1;
      if (current[j] > bestLength) {
        bestLength = current[j];
        bestEnd = i;
      }
    }
    previous = current;
  }

  return a.slice(bestEnd - bestLength, bestEnd);
}

function usefulProductToken(token) {
  if (!token) return false;
  if (/^\d+$/.test(token)) return token.length >= 2;
  if (/^[a-z0-9]+$/i.test(token)) return token.length >= 3;
  if (["价格", "报价", "代发价", "扶持价", "含税", "新"].includes(token)) return false;
  return token.length >= 2;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function trimNoise(value) {
  let text = normalizeText(value);
  for (const word of NOISE_WORDS) {
    text = text.replace(new RegExp(escapeRegExp(word), "g"), " ");
  }
  return text
    .replace(/(?:无|不|没有|没|免|0)\s*(?:返点|返利|返现|返|扶持|支持|优惠|折扣|打折|扣点)/gi, " ")
    .replace(/(?:原价|不打折|不要返点|不要返|不用返点|不用返)/gi, " ")
    .replace(/(?:底价报价表|最低价报价表|成本价报价表|内部价报价表|报价文件|报价单|报价excel|报价表|底价|最低价|成本价|内部价|成本|扶持价|支持价|新增列|新列|价格|excel|xlsx|表格|多少|几钱|多少钱|什么价|啥价|查询|查|发我|给我|我要|要|不要写|不要|写|按)/gi, " ")
    .replace(/(?:发一下|发一份|发一个|发)/gi, " ")
    .replace(/(?:扶持|支持|返点|返)/gi, " ")
    .replace(/@/g, " ")
    .replace(/[涨加打折扣价%0-9.]+/g, " ")
    .replace(/^(?:和|与|及|跟|同|还有|以及|加上|、)+/g, " ")
    .replace(/(?:和|与|及|跟|同|还有|以及|加上|、)+$/g, " ")
    .replace(/(?:是|为|给|的|要|了|吗|呢|吧|下)$/g, " ")
    .replace(/^(?:那就|就按|按这个|这个|那|就)+/g, " ")
    .replace(/^[是为给的要了吧]+/g, " ")
    .replace(/\s+/g, "")
    .replace(/^[是为给的要了吗呢吧下]+/g, "")
    .replace(/[是为给的要了吗呢吧下]+$/g, "")
    .trim();
}

function inferCustomerName(text, spans, productTokens = []) {
  const labeled = text.match(CUSTOMER_LABEL_RE);
  if (labeled?.[1]) return trimNoise(labeled[1]);

  let remaining = blankSpans(text, spans);
  for (const productToken of productTokens.filter(Boolean)) {
    remaining = remaining.replace(new RegExp(escapeRegExp(productToken), "ig"), " ");
  }

  const parts = normalizeText(remaining)
    .split(/\s+/)
    .map(trimNoise)
    .filter((part) => part && !/^\d+$/.test(part) && part.length <= 20);

  return parts[0] || "";
}

async function parseQuoteRequest(message) {
  const text = normalizeText(message);
  const price = parsePriceParts(text);
  const products = await inferProducts(text, price.spans);
  const customerName = inferCustomerName(text, price.spans, products.map((product) => product.token));
  const product = products[0];

  return {
    rawText: text,
    product: product?.product || "",
    products: products.map((item) => item.product),
    customerName,
    increasePercent: price.increasePercent,
    discountPercent: price.discountPercent,
    skipIncrease: price.skipIncrease,
  };
}

module.exports = {
  parseQuoteRequest,
};
