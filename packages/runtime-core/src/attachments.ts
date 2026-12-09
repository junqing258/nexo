import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AttachmentKind, MessageAttachment } from "@nexo/shared";

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
};

const TEXT_MIME_BY_EXT: Record<string, string> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".json": "application/json",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".toml": "application/toml",
  ".xml": "application/xml",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".log": "text/plain",
  ".env": "text/plain",
  ".sql": "text/plain",
  ".sh": "text/x-shellscript",
  ".zsh": "text/x-shellscript",
  ".bash": "text/x-shellscript",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".js": "text/javascript",
  ".jsx": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".py": "text/x-python",
  ".go": "text/x-go",
  ".rs": "text/x-rust",
  ".java": "text/x-java",
  ".kt": "text/x-kotlin",
  ".swift": "text/x-swift",
  ".c": "text/x-c",
  ".h": "text/x-c",
  ".cpp": "text/x-c++",
  ".hpp": "text/x-c++",
  ".css": "text/css",
  ".scss": "text/css",
  ".html": "text/html",
  ".htm": "text/html",
  ".vue": "text/plain",
  ".svelte": "text/plain",
  ".graphql": "text/plain",
  ".prisma": "text/plain",
  ".dockerfile": "text/plain",
};

const BINARY_MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const MAX_INLINE_TEXT_BYTES = 16 * 1024;
const MAX_INLINE_FILES = 4;
const MAX_CLIPBOARD_BYTES = 25 * 1024 * 1024;

export function detectAttachmentMeta(filePath: string): { mimeType: string; kind: AttachmentKind } {
  const ext = path.extname(filePath).toLowerCase();
  if (ext in IMAGE_MIME_BY_EXT) {
    return { mimeType: IMAGE_MIME_BY_EXT[ext]!, kind: "image" };
  }
  if (ext in TEXT_MIME_BY_EXT) {
    return { mimeType: TEXT_MIME_BY_EXT[ext]!, kind: "text" };
  }
  if (ext in BINARY_MIME_BY_EXT) {
    return { mimeType: BINARY_MIME_BY_EXT[ext]!, kind: "binary" };
  }
  const base = path.basename(filePath).toLowerCase();
  if (base === "dockerfile" || base === "makefile" || base === ".gitignore" || base === ".env") {
    return { mimeType: "text/plain", kind: "text" };
  }
  return { mimeType: "application/octet-stream", kind: "binary" };
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function inspectLocalFiles(filePaths: string[]): MessageAttachment[] {
  const seen = new Set<string>();
  const results: MessageAttachment[] = [];

  for (const rawPath of filePaths) {
    const trimmed = rawPath.trim();
    if (!trimmed) continue;
    const resolved = path.resolve(trimmed);
    if (seen.has(resolved)) continue;
    seen.add(resolved);

    try {
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) continue;
      const { mimeType, kind } = detectAttachmentMeta(resolved);
      results.push({
        id: crypto.randomUUID(),
        name: path.basename(resolved),
        path: resolved,
        size: stat.size,
        mimeType,
        kind,
      });
    } catch {
      // Skip inaccessible or non-existent paths
    }
  }

  return results;
}

export function saveClipboardAttachment(
  dataDir: string,
  input: { name: string; mimeType: string; base64: string }
): MessageAttachment {
  const cleanBase64 = input.base64.replace(/^data:[^;]+;base64,/, "").trim();
  const buf = Buffer.from(cleanBase64, "base64");
  if (buf.length === 0) {
    throw new Error("粘贴的文件内容为空");
  }
  if (buf.length > MAX_CLIPBOARD_BYTES) {
    throw new Error("单个附件大小不能超过 25 MB");
  }

  const extFromMime =
    input.mimeType === "image/png"
      ? ".png"
      : input.mimeType === "image/jpeg"
        ? ".jpg"
        : input.mimeType === "image/webp"
          ? ".webp"
          : input.mimeType === "image/gif"
            ? ".gif"
            : "";

  const rawName = (input.name || `clipboard${extFromMime || ".bin"}`).trim();
  const safeBase = path.basename(rawName).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]+/g, "_") || "attachment";
  const finalName = path.extname(safeBase) ? safeBase : `${safeBase}${extFromMime}`;

  const dir = path.join(dataDir, "attachments");
  fs.mkdirSync(dir, { recursive: true });
  const id = crypto.randomUUID();
  const targetPath = path.join(dir, `${Date.now()}-${id.slice(0, 8)}-${finalName}`);
  fs.writeFileSync(targetPath, buf);

  const detected = detectAttachmentMeta(targetPath);
  const mimeType = input.mimeType || detected.mimeType;
  const kind: AttachmentKind = mimeType.startsWith("image/") ? "image" : detected.kind;

  return {
    id,
    name: finalName,
    path: targetPath,
    size: buf.length,
    mimeType,
    kind,
  };
}

export function extractAttachmentDirectories(attachments: MessageAttachment[]): string[] {
  return Array.from(new Set(attachments.map((att) => path.dirname(att.path))));
}

export function buildAttachmentsPromptSection(attachments: MessageAttachment[]): string {
  if (!attachments || attachments.length === 0) return "";

  const lines: string[] = [
    "",
    "## 用户附带文件（Attachments）",
    "以下文件已随本轮消息提供，可使用文件读取工具按路径读取完整内容：",
  ];

  let inlinedCount = 0;

  for (const att of attachments) {
    lines.push(`- **${att.name}** (\`${att.path}\`, ${att.mimeType}, ${formatFileSize(att.size)})`);

    if (att.kind === "text" && att.size <= MAX_INLINE_TEXT_BYTES && inlinedCount < MAX_INLINE_FILES) {
      try {
        const buf = fs.readFileSync(att.path);
        // Skip files containing NUL bytes
        if (!buf.includes(0)) {
          const text = buf.toString("utf8");
          const ext = path.extname(att.name).replace(/^\./, "");
          lines.push("", `\`\`\`${ext}`, text.trimEnd(), "```");
          inlinedCount += 1;
        }
      } catch {
        // Ignore read error; agent still has path
      }
    }
  }

  return lines.join("\n");
}
