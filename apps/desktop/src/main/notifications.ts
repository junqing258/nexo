import crypto from "node:crypto";
import type { NexoNotificationEvent, NotificationChannel, NotifyEventType } from "@nexo/shared";
import type { NexoDatabase } from "@nexo/storage-sqlite";
import type { SecretStore } from "./secrets.js";

const DEFAULT_NTFY_TAGS: Record<NotifyEventType, string> = {
  approval_required: "warning,lock",
  guardrail_triggered: "rotating_light",
  agent_escalated: "speech_balloon",
  task_completed: "white_check_mark",
  agent_error: "x",
};

export interface NativeNotifierBridge {
  isAppFocused(): boolean;
  getSystemIdleSeconds(): number;
  showNativeNotification(opts: {
    title: string;
    body: string;
    urgency: "normal" | "critical";
    onClick: () => void;
  }): void;
  focusTeamTarget(payload: { teamId: string; messageId?: string; approvalId?: string }): void;
}

/**
 * Dual-channel notification dispatcher:
 * 1. Default Electron native desktop Notification (click-to-focus, unfocused filter)
 * 2. Configurable remote Webhook (ntfy native header preset + generic JSON with optional HMAC)
 */
export class NotificationDispatcher {
  private readonly db: NexoDatabase;
  private readonly secrets: SecretStore;
  private readonly nativeBridge: NativeNotifierBridge;

  constructor(db: NexoDatabase, secrets: SecretStore, nativeBridge: NativeNotifierBridge) {
    this.db = db;
    this.secrets = secrets;
    this.nativeBridge = nativeBridge;
  }

  async dispatch(event: NexoNotificationEvent): Promise<void> {
    const channels = this.db.listNotificationChannels();
    await Promise.allSettled(
      channels.map(async (channel) => {
        if (!channel.enabled) return;
        if (!channel.events.includes(event.eventType)) return;

        if (channel.type === "native") {
          this.sendNative(channel, event);
        } else {
          await this.sendRemoteWebhook(channel, event, false);
        }
      })
    );
  }

  async testChannel(channelId: string): Promise<{ ok: boolean; error?: string }> {
    const channel = this.db.getNotificationChannel(channelId);
    if (!channel) return { ok: false, error: "Notification channel not found" };

    const sample: NexoNotificationEvent = {
      eventType: "task_completed",
      severity: "normal",
      teamId: "test",
      teamName: "Nexo 测试",
      agentName: "系统测试",
      title: "[Nexo] 通知通道测试成功",
      body: `通道「${channel.name}」配置正常，可接收 Agent 审批、熔断与任务完成提醒。`,
      timestamp: new Date().toISOString(),
    };

    if (channel.type === "native") {
      this.sendNative(channel, sample, true);
      return { ok: true };
    }
    return this.sendRemoteWebhook(channel, sample, true);
  }

  private sendNative(channel: NotificationChannel, event: NexoNotificationEvent, force = false): void {
    const onlyUnfocused = channel.config.onlyWhenUnfocused ?? true;
    if (!force && onlyUnfocused && this.nativeBridge.isAppFocused()) {
      return;
    }

    const body = channel.config.redactBody === false ? event.body : sanitizeBody(event.body);

    try {
      this.nativeBridge.showNativeNotification({
        title: event.title,
        body,
        urgency: event.severity === "high" ? "critical" : "normal",
        onClick: () => {
          this.nativeBridge.focusTeamTarget({
            teamId: event.teamId,
            messageId: event.targetMessageId,
            approvalId: event.approvalId,
          });
        },
      });
      this.db.recordNotificationLog({
        channelId: channel.id,
        eventType: event.eventType,
        teamId: event.teamId,
        title: event.title,
        ok: true,
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      this.db.recordNotificationLog({
        channelId: channel.id,
        eventType: event.eventType,
        teamId: event.teamId,
        title: event.title,
        ok: false,
        errorMessage,
      });
    }
  }

  private async sendRemoteWebhook(
    channel: NotificationChannel,
    event: NexoNotificationEvent,
    force: boolean
  ): Promise<{ ok: boolean; error?: string }> {
    const url = channel.config.url?.trim();
    if (!url) {
      return { ok: false, error: "Webhook URL is empty" };
    }

    const idleThreshold = channel.config.onlyWhenIdleSeconds ?? 0;
    if (!force && idleThreshold > 0 && this.nativeBridge.getSystemIdleSeconds() < idleThreshold) {
      return { ok: true };
    }

    const secretToken = channel.secretKeyRef ? this.secrets.getSecret(channel.secretKeyRef) : undefined;
    const safeBody = channel.config.redactBody === false ? event.body : sanitizeBody(event.body);

    const headers: Record<string, string> = {
      ...(channel.config.customHeaders ?? {}),
    };
    let payload: string;

    if (channel.type === "ntfy") {
      // RFC 2047 UTF-8 encoding keeps non-ASCII/CJK titles 100% valid in HTTP headers and natively decoded by ntfy
      headers["Title"] = encodeHttpHeaderUtf8(event.title);
      headers["Priority"] = event.severity === "high" ? "4" : "3";
      headers["Tags"] = channel.config.ntfyTags?.[event.eventType] ?? DEFAULT_NTFY_TAGS[event.eventType];
      headers["Content-Type"] = "text/plain; charset=utf-8";
      if (secretToken) {
        headers["Authorization"] = secretToken.startsWith("Bearer ") || secretToken.startsWith("Basic ")
          ? secretToken
          : `Bearer ${secretToken}`;
      }
      payload = safeBody;
    } else {
      headers["Content-Type"] = "application/json; charset=utf-8";
      payload = JSON.stringify({
        ...event,
        body: safeBody,
      });
      if (secretToken) {
        if (channel.config.hmacSecretRef) {
          const sig = crypto.createHmac("sha256", secretToken).update(payload).digest("hex");
          headers["X-Nexo-Signature"] = `sha256=${sig}`;
        } else {
          headers["Authorization"] = secretToken.startsWith("Bearer ") ? secretToken : `Bearer ${secretToken}`;
        }
      }
    }

    const method = channel.config.method ?? "POST";
    const retryDelays = force ? [0] : [0, 2000, 6000];
    let lastStatus: number | null = null;
    let lastError: string | undefined;

    for (let i = 0; i < retryDelays.length; i++) {
      const waitMs = retryDelays[i]!;
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      try {
        const res = await fetch(url, {
          method,
          headers,
          body: payload,
          signal: AbortSignal.timeout(8000),
        });
        lastStatus = res.status;
        if (res.ok) {
          this.db.recordNotificationLog({
            channelId: channel.id,
            eventType: event.eventType,
            teamId: event.teamId,
            title: event.title,
            ok: true,
            httpStatus: res.status,
          });
          return { ok: true };
        }
        lastError = `HTTP ${res.status} ${res.statusText}`;
        if (res.status < 500) break; // Do not retry 4xx client errors
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    this.db.recordNotificationLog({
      channelId: channel.id,
      eventType: event.eventType,
      teamId: event.teamId,
      title: event.title,
      ok: false,
      httpStatus: lastStatus,
      errorMessage: lastError ?? "Unknown webhook error",
    });
    return { ok: false, error: lastError };
  }
}

function sanitizeBody(raw: string): string {
  return raw.replace(/```[\s\S]*?```/g, "[代码片段已脱敏]").slice(0, 240);
}

function encodeHttpHeaderUtf8(value: string): string {
  if (/^[\x20-\x7E]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}
