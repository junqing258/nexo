import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { NexoDatabase } from "@nexo/storage-sqlite";
import { NotificationDispatcher } from "../notifications.js";
import { SecretStore } from "../secrets.js";

describe("SecretStore", () => {
  it("encrypts secrets via safeStorage when available and persists cleanly", () => {
    const tmpFile = path.join(os.tmpdir(), `nexo-sec-${Date.now()}.json`);
    const mockSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (plain: string) => Buffer.from(`ENC:${plain}`, "utf8"),
      decryptString: (buf: Buffer) => buf.toString("utf8").replace(/^ENC:/, ""),
    };

    try {
      const store = new SecretStore(tmpFile, mockSafeStorage);
      store.setSecret("api_key:openai", "sk-live-secret");
      expect(store.hasSecret("api_key:openai")).toBe(true);
      expect(store.getApiKey("openai")).toBe("sk-live-secret");

      // Stored file must NOT contain plaintext secret
      const rawFile = fs.readFileSync(tmpFile, "utf8");
      expect(rawFile).not.toContain("sk-live-secret");
      expect(rawFile).toContain("enc:");

      // Reload from disk verifies persistence
      const reloaded = new SecretStore(tmpFile, mockSafeStorage);
      expect(reloaded.getSecret("api_key:openai")).toBe("sk-live-secret");

      // Empty value deletes key
      reloaded.setSecret("api_key:openai", "");
      expect(reloaded.hasSecret("api_key:openai")).toBe(false);
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  });
});

describe("NotificationDispatcher (Electron Native + ntfy + Generic JSON Webhook)", () => {
  it("enforces unfocused/idle gates, RFC 2047 UTF-8 ntfy headers, and HMAC-signed JSON webhooks", async () => {
    const db = new NexoDatabase(":memory:");
    const secFile = path.join(os.tmpdir(), `nexo-notify-sec-${Date.now()}.json`);
    const secrets = new SecretStore(secFile);

    const received: Array<{ url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        received.push({
          url: req.url ?? "",
          headers: req.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        if (req.url === "/fail-400") {
          res.writeHead(400, "Bad Request");
          res.end("invalid");
          return;
        }
        res.writeHead(200);
        res.end("ok");
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;

    secrets.setSecret("notify_secret:ntfy1", "tk_ntfy_123");
    secrets.setSecret("notify_secret:wh1", "hmac_key_999");

    db.upsertNotificationChannel(
      {
        id: "ntfy1",
        name: "My ntfy",
        type: "ntfy",
        enabled: true,
        events: ["approval_required", "task_completed"],
        config: {
          url: `http://127.0.0.1:${port}/nexo-topic`,
          onlyWhenIdleSeconds: 120,
          redactBody: true,
        },
      },
      "notify_secret:ntfy1"
    );

    db.upsertNotificationChannel(
      {
        id: "wh1",
        name: "Signed JSON Webhook",
        type: "webhook",
        enabled: true,
        events: ["approval_required"],
        config: {
          url: `http://127.0.0.1:${port}/json-hook`,
          onlyWhenIdleSeconds: 0,
          redactBody: true,
          hmacSecretRef: "notify_secret:wh1",
        },
      },
      "notify_secret:wh1"
    );

    db.upsertNotificationChannel({
      id: "wh-bad",
      name: "Bad 400 Hook",
      type: "webhook",
      enabled: false,
      events: ["task_completed"],
      config: { url: `http://127.0.0.1:${port}/fail-400` },
    });

    let appFocused = true;
    let idleSec = 30;
    const nativeCalls: Array<{ title: string; onClick: () => void }> = [];
    const focusSpy = vi.fn();

    const dispatcher = new NotificationDispatcher(db, secrets, {
      isAppFocused: () => appFocused,
      getSystemIdleSeconds: () => idleSec,
      showNativeNotification: ({ title, onClick }) => nativeCalls.push({ title, onClick }),
      focusTeamTarget: focusSpy,
    });

    const sampleEvent = {
      eventType: "approval_required" as const,
      severity: "high" as const,
      teamId: "t1",
      teamName: "AI 软件开发团队",
      agentName: "研发工程师",
      title: "[AI 软件开发团队] 高危审批",
      body: "需要确认执行迁移 ```sql DROP TABLE tmp;```",
      approvalId: "appr-1",
      timestamp: new Date().toISOString(),
    };

    try {
      // 1. App focused & idle < 120s -> native skipped, ntfy skipped, JSON webhook (idle=0) fires with HMAC!
      await dispatcher.dispatch(sampleEvent);
      expect(nativeCalls).toHaveLength(0);
      expect(received).toHaveLength(1);
      expect(received[0]!.url).toBe("/json-hook");
      const expectedSig = `sha256=${crypto
        .createHmac("sha256", "hmac_key_999")
        .update(received[0]!.body)
        .digest("hex")}`;
      expect(received[0]!.headers["x-nexo-signature"]).toBe(expectedSig);

      // 2. App unfocused & idle >= 120s -> native fires + ntfy fires with RFC 2047 UTF-8 Title!
      appFocused = false;
      idleSec = 240;
      await dispatcher.dispatch(sampleEvent);
      expect(nativeCalls).toHaveLength(1);
      nativeCalls[0]!.onClick();
      expect(focusSpy).toHaveBeenCalledWith({ teamId: "t1", messageId: undefined, approvalId: "appr-1" });

      const ntfyReq = received.find((r) => r.url === "/nexo-topic");
      expect(ntfyReq).toBeTruthy();
      expect(ntfyReq!.headers["title"]).toMatch(/^=\?UTF-8\?B\?.+\?=$/);
      expect(ntfyReq!.headers["priority"]).toBe("4");
      expect(ntfyReq!.headers["tags"]).toBe("warning,lock");
      expect(ntfyReq!.headers["authorization"]).toBe("Bearer tk_ntfy_123");
      expect(ntfyReq!.body).toContain("[代码片段已脱敏]");

      // 3. Test channel against 400 fails immediately without retrying
      const failTest = await dispatcher.testChannel("wh-bad");
      expect(failTest.ok).toBe(false);
      expect(failTest.error).toContain("400");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(secFile, { force: true });
      db.close();
    }
  });
});
