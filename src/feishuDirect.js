const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const FEISHU_BASE_URL = "https://open.feishu.cn/open-apis";

function parseSessionKey(sessionKey) {
  const parts = String(sessionKey || "").split(":");
  if (parts.length < 3 || parts[0] !== "feishu") return null;
  return {
    chatId: parts[1],
    openId: parts[2],
  };
}

function configPath() {
  return process.env.CC_CONFIG_PATH || path.join(os.homedir(), ".cc-connect", "config.toml");
}

async function readFeishuConfig() {
  const text = await fs.readFile(configPath(), "utf8");
  const appId = text.match(/^\s*app_id\s*=\s*"([^"]+)"/m)?.[1];
  const appSecret = text.match(/^\s*app_secret\s*=\s*"([^"]+)"/m)?.[1];
  if (!appId || !appSecret) throw new Error("缺少飞书 app_id 或 app_secret。");
  return { appId, appSecret };
}

async function readJson(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { code: -1, msg: text };
  }
}

function assertFeishuOk(payload, action) {
  if (payload.code === 0) return payload;
  throw new Error(`${action}失败：${payload.msg || payload.message || JSON.stringify(payload)}`);
}

async function tenantAccessToken() {
  const { appId, appSecret } = await readFeishuConfig();
  const response = await fetch(`${FEISHU_BASE_URL}/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      app_id: appId,
      app_secret: appSecret,
    }),
  });
  const payload = assertFeishuOk(await readJson(response), "获取飞书令牌");
  return payload.tenant_access_token;
}

async function feishuJson(token, endpoint, body) {
  const response = await fetch(`${FEISHU_BASE_URL}${endpoint}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(body),
  });
  return assertFeishuOk(await readJson(response), "发送飞书消息");
}

function fileType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".xlsx" || ext === ".xls" || ext === ".csv") return "xls";
  if (ext === ".doc" || ext === ".docx") return "doc";
  if (ext === ".ppt" || ext === ".pptx") return "ppt";
  if (ext === ".pdf") return "pdf";
  if (ext === ".mp4") return "mp4";
  return "stream";
}

async function uploadFile(token, filePath) {
  const fileName = path.basename(filePath);
  const buffer = await fs.readFile(filePath);
  const form = new FormData();
  form.set("file_type", fileType(filePath));
  form.set("file_name", fileName);
  form.set("file", new Blob([buffer]), fileName);

  const response = await fetch(`${FEISHU_BASE_URL}/im/v1/files`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const payload = assertFeishuOk(await readJson(response), "上传飞书文件");
  const fileKey = payload.data?.file_key;
  if (!fileKey) throw new Error("上传飞书文件失败：没有返回 file_key。");
  return fileKey;
}

async function sendMention(token, chatId, openId) {
  return feishuJson(token, "/im/v1/messages?receive_id_type=chat_id", {
    receive_id: chatId,
    msg_type: "post",
    content: JSON.stringify({
      zh_cn: {
        content: [[
          { tag: "at", user_id: openId, user_name: "报价人" },
          { tag: "text", text: " 报价表" },
        ]],
      },
    }),
  });
}

async function sendFile(token, chatId, fileKey) {
  return feishuJson(token, "/im/v1/messages?receive_id_type=chat_id", {
    receive_id: chatId,
    msg_type: "file",
    content: JSON.stringify({ file_key: fileKey }),
  });
}

async function sendCard(token, chatId, card) {
  return feishuJson(token, "/im/v1/messages?receive_id_type=chat_id", {
    receive_id: chatId,
    msg_type: "interactive",
    content: JSON.stringify(card),
  });
}

async function sendText(token, chatId, text) {
  return feishuJson(token, "/im/v1/messages?receive_id_type=chat_id", {
    receive_id: chatId,
    msg_type: "text",
    content: JSON.stringify({ text }),
  });
}

async function sendFeishuFile({ sessionKey, filePath, mention = true }) {
  const target = parseSessionKey(sessionKey);
  if (!target) return false;

  const token = await tenantAccessToken();
  if (mention && target.openId) {
    await sendMention(token, target.chatId, target.openId);
  }
  const fileKey = await uploadFile(token, filePath);
  await sendFile(token, target.chatId, fileKey);
  return true;
}

function compactSku(row) {
  const parts = [];
  if (row.itemNo) parts.push(row.itemNo);
  if (row.sku) parts.push(row.sku);
  else if (row.code) parts.push(row.code);
  if (!row.sku && row.color) parts.push(row.color);
  return parts.join(" ") || row.groupSearchText || row.searchText || `第${row.rowNumber}行`;
}

function escapeMarkdown(value) {
  return String(value || "")
    .replace(/\\/g, "\\\\")
    .replace(/\*/g, "\\*")
    .replace(/_/g, "\\_")
    .replace(/`/g, "\\`")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

function buildInternalPriceCard({ result, rows, page, pages, mentionOpenId }) {
  const query = result.query || rows[0]?.groupSearchText || rows[0]?.searchText || "底价";
  const titleSuffix = pages > 1 ? ` · ${page}/${pages}` : "";
  const elements = [];

  if (mentionOpenId && page === 1) {
    elements.push({
      tag: "markdown",
      content: `<at id=${mentionOpenId}></at>`,
    });
  }

  if (rows.length === 0) {
    elements.push({
      tag: "markdown",
      content: `没有在内部价格里找到 **${escapeMarkdown(query)}**。\n请补充更准确的产品货号或关键词。`,
    });
  } else {
    let currentGroup = "";
    for (const row of rows) {
      const group = `${row.warehouse} · ${row.sheetName}`;
      if (group !== currentGroup) {
        if (currentGroup) elements.push({ tag: "hr" });
        elements.push({
          tag: "markdown",
          content: `**${escapeMarkdown(group)}**`,
        });
        currentGroup = group;
      }

      const skuText = escapeMarkdown(compactSku(row));
      const bottomText = escapeMarkdown(row.bottomText || row.bottomRule || "未填写");
      const costText = escapeMarkdown(row.costText || "-");
      const ruleText = row.bottomRule && row.bottomRule !== row.bottomText
        ? `（${escapeMarkdown(row.bottomRule)}）`
        : "";

      elements.push({
        tag: "markdown",
        content: `**${skuText}**\n底价 **${bottomText}**${ruleText}\n成本 ${costText}`,
      });
    }
  }

  return {
    schema: "2.0",
    config: {
      wide_screen_mode: true,
    },
    header: {
      template: rows.length === 0 ? "red" : "green",
      title: {
        tag: "plain_text",
        content: rows.length === 0
          ? `未找到底价 · ${query}`
          : `底价参考 · ${query} · ${result.total}个SKU${titleSuffix}`,
      },
    },
    body: {
      elements,
    },
  };
}

async function sendFeishuInternalPriceCards({ sessionKey, result, maxRows = 40, rowsPerCard = 8, mention = true }) {
  const target = parseSessionKey(sessionKey);
  if (!target) return false;

  const token = await tenantAccessToken();
  const rows = (result.matches || []).slice(0, Number(maxRows) || 40);
  const chunkSize = Math.max(1, Math.min(Number(rowsPerCard) || 8, 12));
  const chunks = rows.length
    ? Array.from({ length: Math.ceil(rows.length / chunkSize) }, (_, index) => (
      rows.slice(index * chunkSize, (index + 1) * chunkSize)
    ))
    : [[]];

  for (let index = 0; index < chunks.length; index += 1) {
    const card = buildInternalPriceCard({
      result,
      rows: chunks[index],
      page: index + 1,
      pages: chunks.length,
      mentionOpenId: mention ? target.openId : "",
    });
    if (index === chunks.length - 1 && result.total > rows.length) {
      card.body.elements.push({
        tag: "markdown",
        content: `还有 **${result.total - rows.length}** 个SKU未展示，可输入更具体的货号或关键词。`,
      });
    }
    await sendCard(token, target.chatId, card);
  }
  return true;
}

async function sendFeishuText({ sessionKey, text }) {
  const target = parseSessionKey(sessionKey);
  if (!target) return false;

  const token = await tenantAccessToken();
  await sendText(token, target.chatId, text);
  return true;
}

module.exports = {
  sendFeishuFile,
  sendFeishuInternalPriceCards,
  sendFeishuText,
};
