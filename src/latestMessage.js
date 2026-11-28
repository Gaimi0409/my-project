const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

function sessionDir() {
  return path.join(os.homedir(), ".cc-connect", "sessions");
}

async function latestSessionFile(projectName = "remote-quote") {
  const entries = await fs.readdir(sessionDir(), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.startsWith(`${projectName}_`) || !entry.name.endsWith(".json")) continue;
    const fullPath = path.join(sessionDir(), entry.name);
    const stat = await fs.stat(fullPath);
    files.push({ fullPath, mtimeMs: stat.mtimeMs });
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files[0]?.fullPath || "";
}

function newestUserMessage(sessionData) {
  const messages = [];
  const sessionKeysById = new Map();
  for (const [sessionKey, sessionId] of Object.entries(sessionData.active_session || {})) {
    sessionKeysById.set(sessionId, sessionKey);
  }

  for (const session of Object.values(sessionData.sessions || {})) {
    for (const item of session.history || []) {
      if (item.role === "user" && item.content) {
        messages.push({
          ...item,
          sessionId: session.id,
          sessionKey: sessionKeysById.get(session.id) || "",
        });
      }
    }
  }

  messages.sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")));
  return messages[0] || null;
}

async function readLatestUserMessage(projectName = "remote-quote", preferredSessionKey = "") {
  const file = await latestSessionFile(projectName);
  if (!file) return { content: "", sessionKey: "" };
  const data = JSON.parse(await fs.readFile(file, "utf8"));
  if (preferredSessionKey) {
    const sessionId = data.active_session?.[preferredSessionKey];
    const session = sessionId ? data.sessions?.[sessionId] : null;
    const messages = (session?.history || []).filter((item) => item.role === "user" && item.content);
    const message = messages[messages.length - 1];
    if (message) {
      return {
        content: message.content,
        sessionKey: preferredSessionKey,
      };
    }
  }
  const message = newestUserMessage(data);
  return {
    content: message?.content || "",
    sessionKey: message?.sessionKey || "",
  };
}

module.exports = {
  readLatestUserMessage,
};
