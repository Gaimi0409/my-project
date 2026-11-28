const SETTINGS_KEY = "quote-assistant-settings-v3";
let searchSequence = 0;

const state = {
  internalPrices: [],
  matches: [],
  selectedPath: "",
  settings: {
    operatorName: "",
  },
};

const elements = {
  setupPanel: document.querySelector("#setupPanel"),
  setupForm: document.querySelector("#setupForm"),
  setupOperatorName: document.querySelector("#setupOperatorName"),
  appShell: document.querySelector("#appShell"),
  operatorBadge: document.querySelector("#operatorBadge"),
  settingsButton: document.querySelector("#settingsButton"),
  form: document.querySelector("#quoteForm"),
  warehouse: document.querySelector("#warehouse"),
  product: document.querySelector("#product"),
  customerName: document.querySelector("#customerName"),
  increasePercent: document.querySelector("#increasePercent"),
  discountPercent: document.querySelector("#discountPercent"),
  skipIncrease: document.querySelector("#skipIncrease"),
  bottomPriceMode: document.querySelector("#bottomPriceMode"),
  bottomPriceValue: document.querySelector("#bottomPriceValue"),
  outputHeader: document.querySelector("#outputHeader"),
  sourcePath: document.querySelector("#sourcePath"),
  formulaPreview: document.querySelector("#formulaPreview"),
  internalPrices: document.querySelector("#internalPrices"),
  matches: document.querySelector("#matches"),
  priceCount: document.querySelector("#priceCount"),
  matchCount: document.querySelector("#matchCount"),
  result: document.querySelector("#result"),
  refreshButton: document.querySelector("#refreshButton"),
};

function debounce(fn, delay = 260) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

function isOwnerLocalhost() {
  return ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname);
}

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    state.settings = {
      ...state.settings,
      ...saved,
    };
    state.settings.operatorName = String(state.settings.operatorName || "").trim();
  } catch {
    localStorage.removeItem(SETTINGS_KEY);
  }
}

function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
}

async function loadServerSettings() {
  if (isOwnerLocalhost() || state.settings.operatorName.trim()) return;
  try {
    const response = await fetch("/api/operator-settings");
    if (!response.ok) return;
    const payload = await response.json();
    const operatorName = String(payload.operatorName || "").trim();
    if (!operatorName) return;
    state.settings.operatorName = operatorName;
    saveSettings();
  } catch {
    // Browser storage remains the primary setting store; server storage is only a fallback.
  }
}

async function saveServerSettings() {
  if (isOwnerLocalhost()) return;
  try {
    await fetch("/api/operator-settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operatorName: state.settings.operatorName }),
    });
  } catch {
    // The name is already saved in this browser, so setup should still stay out of the way.
  }
}

function supportPercent() {
  const value = Number(elements.discountPercent.value || 0);
  if (!Number.isFinite(value)) return "";
  return Math.min(Math.max(value, 0), 100);
}

function supportText(value) {
  if (!Number.isFinite(value)) return "";
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100).replace(/\.?0+$/, "");
}

function percentText(value) {
  const numeric = Number(value || 0);
  if (!Number.isFinite(numeric)) return "";
  const rounded = Math.round(numeric * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded).replace(/\.?0+$/, "");
}

function outputHeaderText(skipIncrease, increasePercent, support) {
  const increaseText = !skipIncrease && Number(increasePercent) !== 0
    ? `10月15日涨价${percentText(increasePercent)}%`
    : "";
  const supportLabel = Number.isFinite(support) && support > 0
    ? `扶持${supportText(support)}%`
    : "";
  if (increaseText && supportLabel) return `${increaseText}（${supportLabel}）`;
  return increaseText || supportLabel || "报价";
}

function bottomPriceHeaderText(skipIncrease, increasePercent) {
  const increaseText = !skipIncrease && Number(increasePercent) !== 0
    ? `10月15日涨价${percentText(increasePercent)}%`
    : "";
  return increaseText ? `${increaseText}（扶持价）` : "扶持价";
}

function updateHeaderAndFormula() {
  const skipIncrease = elements.skipIncrease.checked;
  const bottomPriceMode = elements.bottomPriceMode.checked;
  const increasePercent = skipIncrease ? 0 : Number(elements.increasePercent.value || 0);
  const increase = increasePercent / 100;
  const support = supportPercent();
  const discount = (100 - support) / 100;
  const focused = document.activeElement === elements.outputHeader;

  elements.increasePercent.disabled = skipIncrease;
  elements.discountPercent.disabled = bottomPriceMode;
  elements.bottomPriceValue.disabled = !bottomPriceMode;
  elements.formulaPreview.textContent = bottomPriceMode
    ? `按内部底价匹配SKU，${skipIncrease ? "不参加涨价" : `成本上涨${percentText(elements.increasePercent.value)}%`}后直接写入新列`
    : `=成本*${increase}+成本*${discount}`;
  if (!focused) {
    elements.outputHeader.value = bottomPriceMode
      ? bottomPriceHeaderText(skipIncrease, elements.increasePercent.value)
      : outputHeaderText(skipIncrease, elements.increasePercent.value, support);
  }
}

function showResult(type, title, message, downloadUrl = "") {
  elements.result.hidden = false;
  elements.result.className = `result ${type}`;
  elements.result.replaceChildren();

  const heading = document.createElement("h2");
  heading.textContent = title;
  const paragraph = document.createElement("p");
  paragraph.textContent = message;
  elements.result.append(heading, paragraph);

  if (downloadUrl) {
    const link = document.createElement("a");
    link.className = "download-button";
    link.href = downloadUrl;
    link.textContent = "下载报价表";
    elements.result.appendChild(link);
  }
}

function startBrowserDownload(downloadUrl, fileName) {
  if (!downloadUrl) return;
  const link = document.createElement("a");
  link.href = downloadUrl;
  if (fileName) link.download = fileName;
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function openSetup() {
  elements.appShell.hidden = true;
  elements.setupPanel.hidden = false;
  elements.setupOperatorName.value = state.settings.operatorName;
}

function openApp() {
  elements.setupPanel.hidden = true;
  elements.appShell.hidden = false;
  if (isOwnerLocalhost()) {
    elements.operatorBadge.textContent = "本机使用";
    elements.settingsButton.hidden = true;
    return;
  }
  elements.settingsButton.hidden = false;
  elements.operatorBadge.textContent = `${state.settings.operatorName}的报价`;
}

function hasUsableSettings() {
  return isOwnerLocalhost() || Boolean(state.settings.operatorName.trim());
}

function renderInternalPrices() {
  elements.internalPrices.innerHTML = "";
  if (state.internalPrices.length === 0) {
    elements.priceCount.textContent = elements.product.value.trim() ? "未找到内部底价" : "输入产品后自动查询";
    return;
  }

  elements.priceCount.textContent = `${state.internalPrices.length} 个SKU`;
  let currentGroup = "";
  for (const item of state.internalPrices) {
    const group = `${item.warehouse} · ${item.sheetName}`;
    if (group !== currentGroup) {
      const heading = document.createElement("div");
      heading.className = "price-group";
      heading.textContent = group;
      elements.internalPrices.appendChild(heading);
      currentGroup = group;
    }

    const row = document.createElement("div");
    row.className = "price-item";
    const sku = [item.itemNo, item.sku || item.code || item.color].filter(Boolean).join(" ") || item.groupSearchText || item.searchText;
    const bottom = item.bottomText || item.bottomRule || "未填写";
    const rule = item.bottomRule && item.bottomRule !== bottom ? `（${item.bottomRule}）` : "";
    const skuElement = document.createElement("span");
    skuElement.className = "price-sku";
    skuElement.textContent = sku;
    const meta = document.createElement("span");
    meta.className = "price-meta";
    meta.textContent = `成本 ${item.costText || "-"}${item.raisedPriceText ? ` · 涨后 ${item.raisedPriceText}` : ""}`;
    const price = document.createElement("strong");
    price.textContent = `底价 ${bottom}${rule}`;
    row.append(skuElement, meta, price);
    elements.internalPrices.appendChild(row);
  }
}

function renderMatches() {
  elements.matches.innerHTML = "";
  if (state.matches.length === 0) {
    elements.matchCount.textContent = elements.product.value.trim() ? "未找到匹配表格" : "输入产品后自动匹配";
    return;
  }

  elements.matchCount.textContent = `${state.matches.length} 个匹配`;
  for (const file of state.matches) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `match-item ${file.fullPath === state.selectedPath ? "selected" : ""}`;
    const name = document.createElement("span");
    name.className = "match-name";
    name.textContent = file.name;
    const filePath = document.createElement("span");
    filePath.className = "match-path";
    filePath.textContent = file.relativePath;
    button.append(name, filePath);
    button.addEventListener("click", () => {
      state.selectedPath = file.fullPath;
      elements.sourcePath.value = file.fullPath;
      renderMatches();
    });
    elements.matches.appendChild(button);
  }
}

async function loadConfig() {
  const selectedWarehouse = elements.warehouse.value;
  const response = await fetch("/api/config", { cache: "no-store" });
  const config = await response.json();
  if (!response.ok) throw new Error(config.message || "读取数据目录失败。");
  const allWarehouses = document.createElement("option");
  allWarehouses.value = "";
  allWarehouses.textContent = "全部仓库";
  elements.warehouse.replaceChildren(allWarehouses);
  for (const warehouse of config.warehouses || []) {
    const option = document.createElement("option");
    option.value = warehouse;
    option.textContent = warehouse;
    elements.warehouse.appendChild(option);
  }
  elements.warehouse.value = (config.warehouses || []).includes(selectedWarehouse) ? selectedWarehouse : "";
}

async function searchProducts() {
  const sequence = ++searchSequence;
  const query = elements.product.value.trim();
  if (!query) {
    state.internalPrices = [];
    state.matches = [];
    state.selectedPath = "";
    elements.sourcePath.value = "";
    renderInternalPrices();
    renderMatches();
    return;
  }

  const params = new URLSearchParams({
    q: query,
    warehouse: elements.warehouse.value,
  });
  if (elements.bottomPriceValue.value.trim()) {
    params.set("bottomPriceValue", elements.bottomPriceValue.value.trim());
  }
  try {
    const [response, internalResponse] = await Promise.all([
      fetch(`/api/products?${params}`, { cache: "no-store" }),
      fetch(`/api/internal-prices?${params}`, { cache: "no-store" }),
    ]);
    const [payload, internalPayload] = await Promise.all([response.json(), internalResponse.json()]);
    if (!response.ok) throw new Error(payload.message || "读取报价表失败。");
    if (!internalResponse.ok) throw new Error(internalPayload.message || "读取内部价格失败。");
    if (sequence !== searchSequence) return;
    state.internalPrices = internalPayload.matches || [];
    state.matches = payload.files || [];
    state.selectedPath = state.matches[0]?.fullPath || "";
    elements.sourcePath.value = state.selectedPath;
    renderInternalPrices();
    renderMatches();
  } catch (error) {
    if (sequence !== searchSequence) return;
    state.internalPrices = [];
    state.matches = [];
    state.selectedPath = "";
    elements.sourcePath.value = "";
    renderInternalPrices();
    renderMatches();
    showResult("error", "数据读取失败", error.message);
    return false;
  }
}

async function refreshDataSources() {
  searchSequence += 1;
  elements.refreshButton.disabled = true;
  elements.refreshButton.textContent = "…";
  try {
    const response = await fetch("/api/data/refresh", { method: "POST" });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.message || "刷新失败，请确认表格已保存。 ");
    await loadConfig();
    if (await searchProducts() === false) return;
    showResult("success", "数据已刷新", `已重新读取 ${payload.quoteFiles} 份报价表、${payload.internalPriceFiles} 份内部价格表，共 ${payload.internalPriceRows} 条内部价格记录。`);
  } catch (error) {
    showResult("error", "刷新失败", error.message);
  } finally {
    elements.refreshButton.disabled = false;
    elements.refreshButton.textContent = "↻";
  }
}

async function submitQuote(event) {
  event.preventDefault();
  const ownerLocalhost = isOwnerLocalhost();
  if (!hasUsableSettings()) {
    openSetup();
    return;
  }

  const button = elements.form.querySelector("button[type='submit']");
  button.disabled = true;
  button.textContent = "正在生成...";
  elements.result.hidden = true;

  try {
    const body = Object.fromEntries(new FormData(elements.form).entries());
    const support = supportPercent();
    if (!ownerLocalhost) body.operatorName = state.settings.operatorName;
    body.discountPercent = String(100 - support);
    if (elements.bottomPriceMode.checked) {
      body.bottomPriceMode = "true";
      body.discountPercent = "100";
    }
    const response = await fetch("/api/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error(payload.message || "生成失败");

    const sheetText = payload.changedSheets
      .map((sheet) => `${sheet.name}：${sheet.headerCell}`)
      .join("，");
    if (ownerLocalhost) {
      showResult(
        "ok",
        "报价表已生成",
        `源文件：${payload.source.relativePath}。新列已写入 ${sheetText}。已自动保存到：${payload.outputRelativePath || payload.outputFileName}。`,
      );
    } else {
      startBrowserDownload(payload.downloadUrl, payload.outputFileName);
      showResult(
        "ok",
        "报价表已生成",
        `源文件：${payload.source.relativePath}。新列已写入 ${sheetText}。浏览器已开始下载报价表。`,
        payload.downloadUrl,
      );
    }
  } catch (error) {
    showResult("error", "生成失败", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "生成报价表";
  }
}

async function submitSetup(event) {
  event.preventDefault();
  const operatorName = elements.setupOperatorName.value.trim();
  if (!operatorName) return;
  state.settings.operatorName = operatorName;
  saveSettings();
  await saveServerSettings();
  openApp();
}

const debouncedSearch = debounce(searchProducts);

function bindEvents() {
  elements.product.addEventListener("input", debouncedSearch);
  elements.warehouse.addEventListener("change", searchProducts);
  elements.increasePercent.addEventListener("input", updateHeaderAndFormula);
  elements.discountPercent.addEventListener("input", updateHeaderAndFormula);
  elements.skipIncrease.addEventListener("change", updateHeaderAndFormula);
  elements.bottomPriceMode.addEventListener("change", () => {
    updateHeaderAndFormula();
    searchProducts();
  });
  elements.bottomPriceValue.addEventListener("input", debounce(() => {
    updateHeaderAndFormula();
    searchProducts();
  }, 220));
  elements.refreshButton.addEventListener("click", refreshDataSources);
  elements.settingsButton.addEventListener("click", openSetup);
  elements.setupForm.addEventListener("submit", submitSetup);
  elements.form.addEventListener("submit", submitQuote);
}

async function init() {
  loadSettings();
  await loadServerSettings();
  updateHeaderAndFormula();
  if (hasUsableSettings()) openApp();
  else openSetup();
  loadConfig().then(searchProducts).catch((error) => {
    showResult("error", "启动失败", error.message);
  });
}

bindEvents();
init();
