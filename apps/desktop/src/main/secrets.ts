import fs from "node:fs";
import path from "node:path";

interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * Persists encrypted secrets (API keys, Webhook/ntfy auth tokens) using Electron safeStorage
 * backed by macOS Keychain / Windows DPAPI.
 */
export class SecretStore {
  private readonly filePath: string;
  private readonly safeStorage?: SafeStorageLike;
  private cache: Record<string, string> = {};

  constructor(filePath: string, safeStorage?: SafeStorageLike) {
    this.filePath = filePath;
    this.safeStorage = safeStorage;
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, "utf8");
        this.cache = JSON.parse(raw) as Record<string, string>;
      }
    } catch {
      this.cache = {};
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.cache, null, 2), { mode: 0o600 });
  }

  setSecret(key: string, plainValue: string): void {
    if (!plainValue) {
      delete this.cache[key];
      this.save();
      return;
    }
    if (this.safeStorage?.isEncryptionAvailable()) {
      const encrypted = this.safeStorage.encryptString(plainValue);
      this.cache[key] = `enc:${encrypted.toString("base64")}`;
    } else {
      this.cache[key] = `b64:${Buffer.from(plainValue, "utf8").toString("base64")}`;
    }
    this.save();
  }

  getSecret(key: string): string | undefined {
    const stored = this.cache[key];
    if (!stored) return undefined;
    if (stored.startsWith("enc:") && this.safeStorage?.isEncryptionAvailable()) {
      try {
        return this.safeStorage.decryptString(Buffer.from(stored.slice(4), "base64"));
      } catch {
        return undefined;
      }
    }
    if (stored.startsWith("b64:")) {
      return Buffer.from(stored.slice(4), "base64").toString("utf8");
    }
    return undefined;
  }

  hasSecret(key: string): boolean {
    return Boolean(this.getSecret(key));
  }

  getApiKey(provider: "openai" | "anthropic"): string | undefined {
    const stored = this.getSecret(`api_key:${provider}`);
    if (stored) return stored;
    return provider === "openai" ? process.env.OPENAI_API_KEY : process.env.ANTHROPIC_API_KEY;
  }
}
