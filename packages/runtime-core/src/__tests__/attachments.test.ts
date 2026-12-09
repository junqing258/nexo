import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildAttachmentsPromptSection,
  extractAttachmentDirectories,
  inspectLocalFiles,
  saveClipboardAttachment,
} from "../attachments.js";

describe("@nexo/runtime-core Attachments", () => {
  it("inspects local files, detects kinds, builds prompt with inline text, and saves clipboard attachments", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexo-att-test-"));
    try {
      const mdPath = path.join(tmpDir, "spec.md");
      const pngPath = path.join(tmpDir, "diagram.png");
      const pdfPath = path.join(tmpDir, "doc.pdf");
      fs.writeFileSync(mdPath, "# Spec\nSupport file input.", "utf8");
      fs.writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      fs.writeFileSync(pdfPath, Buffer.from("%PDF-1.4"));

      const inspected = inspectLocalFiles([mdPath, mdPath, pngPath, pdfPath, path.join(tmpDir, "missing.txt")]);
      expect(inspected).toHaveLength(3);
      expect(inspected[0]).toMatchObject({ name: "spec.md", kind: "text", mimeType: "text/markdown" });
      expect(inspected[1]).toMatchObject({ name: "diagram.png", kind: "image", mimeType: "image/png" });
      expect(inspected[2]).toMatchObject({ name: "doc.pdf", kind: "binary", mimeType: "application/pdf" });

      const section = buildAttachmentsPromptSection(inspected);
      expect(section).toContain("spec.md");
      expect(section).toContain("Support file input.");
      expect(section).toContain("diagram.png");
      expect(section).toContain("doc.pdf");

      const dirs = extractAttachmentDirectories(inspected);
      expect(dirs).toEqual([tmpDir]);

      // Save clipboard screenshot
      const dataDir = path.join(tmpDir, "nexo-data");
      const pasted = saveClipboardAttachment(dataDir, {
        name: "screenshot.png",
        mimeType: "image/png",
        base64: "data:image/png;base64,iVBORw0KGgo=",
      });
      expect(pasted.kind).toBe("image");
      expect(pasted.mimeType).toBe("image/png");
      expect(fs.existsSync(pasted.path)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
