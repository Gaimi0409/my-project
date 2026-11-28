const fs = require("node:fs");
const path = require("node:path");
const { isBuiltin, createRequire } = require("node:module");

const SOURCE_ROOTS = [
  ".gitignore", ".gitattributes", "AGENTS.md", "README.md",
  "BACKUP_CHECK.md", "MIGRATION_FOR_NEW_CODEX.md", "COLLABORATION.md", "config.example.json",
  "package.json", "package-lock.json", "首次安装.bat", "启动网页工具.bat",
  "飞书助手自检.bat", "打包发布.bat", "public", "scripts", "src", "test",
];
const EXCLUDED_DIRS = new Set([".git", "node_modules", "dist", "logs", "output", "coverage", ".cc-connect"]);
const SOURCE_EXTENSIONS = new Set([".js", ".json", ".md", ".css", ".html", ".ps1", ".vbs", ".bat", ".cmd"]);

function isExcluded(name) {
  return EXCLUDED_DIRS.has(name) || name.startsWith("~$")
    || /^(?:\.env(?:\..*)?|config\.(?:local\.json|toml))$/i.test(name)
    || /(?:\.log|\.bak(?:-.*)?)$/i.test(name);
}

function collectSourceFiles(root) {
  const files = [];
  function visit(relative) {
    const absolute = path.join(root, relative);
    const stat = fs.lstatSync(absolute);
    if (stat.isSymbolicLink()) throw new Error(`源码目录不能包含符号链接：${relative}`);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(absolute).sort()) {
        if (!isExcluded(name)) visit(path.join(relative, name));
      }
    } else {
      if (!SOURCE_ROOTS.includes(relative) && !SOURCE_EXTENSIONS.has(path.extname(relative))) {
        throw new Error(`发现未列入源码类型的文件，请先检查：${relative}`);
      }
      files.push(relative.replace(/\\/g, "/"));
    }
  }
  for (const entry of SOURCE_ROOTS) {
    if (!fs.existsSync(path.join(root, entry))) throw new Error(`缺少必需源码：${entry}`);
    visit(entry);
  }
  return files.sort();
}

function verifySource(root) {
  const files = collectSourceFiles(root);
  const names = new Set(files);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
  if (pkg.name !== lock.name || pkg.version !== lock.version
    || JSON.stringify(pkg.dependencies) !== JSON.stringify(lock.packages?.[""]?.dependencies)) {
    throw new Error("package.json 和 package-lock.json 不一致。");
  }
  for (const [name, command] of Object.entries(pkg.scripts || {})) {
    for (const match of command.matchAll(/\bnode\s+(?:--[\w-]+\s+)*([\w./-]+\.js)\b/g)) {
      if (!names.has(match[1])) throw new Error(`npm 命令 ${name} 引用了缺失的源码：${match[1]}`);
    }
  }
  const dependencies = { ...pkg.dependencies, ...pkg.devDependencies };
  let imports = 0;
  for (const file of files.filter((name) => name.endsWith(".js"))) {
    const absolute = path.join(root, file);
    const requireFromFile = createRequire(absolute);
    const text = fs.readFileSync(absolute, "utf8");
    // Skip quoted examples and comments before finding literal CommonJS imports.
    const tokens = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*|\brequire\(\s*["']([^"']+)["']\s*\)/g;
    for (const match of text.matchAll(tokens)) {
      if (!match[1]) continue;
      const target = match[1];
      imports += 1;
      if (target.startsWith(".")) {
        const resolved = requireFromFile.resolve(target);
        const relative = path.relative(root, resolved).replace(/\\/g, "/");
        if (!names.has(relative)) throw new Error(`${file} 引用了源码包外的文件：${target}`);
      } else if (!isBuiltin(target)) {
        const packageName = target.startsWith("@") ? target.split("/").slice(0, 2).join("/") : target.split("/")[0];
        if (!dependencies[packageName]) throw new Error(`${file} 使用了未声明依赖：${packageName}`);
      }
    }
  }
  const html = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  for (const match of html.matchAll(/(?:src|href)=["']\/?([^"'?#]+)(?:[?#][^"']*)?["']/g)) {
    if (/^(?:https?:|data:|\/)/.test(match[1])) continue;
    if (!names.has(`public/${match[1]}`)) throw new Error(`页面引用了缺失的静态资源：${match[1]}`);
  }
  return { files, imports };
}

module.exports = { SOURCE_ROOTS, collectSourceFiles, verifySource };
