import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SecretStore } from "../secrets.js";
import {
  cleanSenseVoiceText,
  decodeWavBuffer,
  encodePcm16WavBuffer,
  extractSenseVoiceMeta,
  resolveLocalModelFiles,
  SenseVoiceService,
  type SherpaOnnxModuleLike,
} from "../voice.js";

const tmpDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexo-voice-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("SenseVoice helpers", () => {
  it("strips SenseVoice metadata tags and extracts metadata cleanly", () => {
    const raw = "<|zh|><|HAPPY|><|Speech|><|withitn|>帮我重构   一下登录模块。";
    expect(cleanSenseVoiceText(raw)).toBe("帮我重构 一下登录模块。");
    expect(extractSenseVoiceMeta(raw)).toEqual({
      language: "zh",
      emotion: "HAPPY",
      event: "Speech",
    });
  });

  it("round-trips PCM16 WAV encoding and decoding accurately", () => {
    const input = new Float32Array([0, 0.25, -0.5, 0.75, -1]);
    const wav = encodePcm16WavBuffer(input, 16000);
    const decoded = decodeWavBuffer(wav);

    expect(decoded.sampleRate).toBe(16000);
    expect(decoded.samples.length).toBe(input.length);
    for (let i = 0; i < input.length; i++) {
      expect(decoded.samples[i]).toBeCloseTo(input[i]!, 3);
    }
  });

  it("discovers model.int8.onnx + tokens.txt directly or inside a nested extracted folder", () => {
    const root = makeTempDir();
    expect(resolveLocalModelFiles(root).ready).toBe(false);

    const nested = path.join(root, "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17");
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, "model.int8.onnx"), "fake-onnx");
    fs.writeFileSync(path.join(nested, "tokens.txt"), "0 <blank>\n");

    const found = resolveLocalModelFiles(root);
    expect(found.ready).toBe(true);
    expect(found.modelPath).toBe(path.join(nested, "model.int8.onnx"));
    expect(found.tokensPath).toBe(path.join(nested, "tokens.txt"));
  });
});

describe("SenseVoiceService", () => {
  it("persists config, encrypts API key in SecretStore, and transcribes locally via sherpa-onnx", async () => {
    const dataDir = makeTempDir();
    const secrets = new SecretStore(path.join(dataDir, "secrets.enc.json"));
    const modelDir = path.join(dataDir, "models", "sensevoice");
    fs.mkdirSync(modelDir, { recursive: true });
    fs.writeFileSync(path.join(modelDir, "model.int8.onnx"), "fake-model");
    fs.writeFileSync(path.join(modelDir, "tokens.txt"), "0 <blank>\n");

    const acceptWaveform = vi.fn();
    const decodeAsync = vi.fn(async () => ({
      text: "<|zh|><|NEUTRAL|><|Speech|>你好 SenseVoice",
      lang: "zh",
      emotion: "NEUTRAL",
      event: "Speech",
    }));
    const createAsync = vi.fn(async () => ({
      createStream: () => ({ acceptWaveform }),
      decodeAsync,
    }));

    const mockSherpa: SherpaOnnxModuleLike = {
      OfflineRecognizer: Object.assign(
        class {
          createStream() {
            return { acceptWaveform };
          }
        },
        { createAsync }
      ),
    };

    const service = new SenseVoiceService({
      dataDir,
      secrets,
      loadSherpaModule: () => mockSherpa,
    });

    const initial = service.getStatus();
    expect(initial.ready).toBe(true);
    expect(initial.localModelReady).toBe(true);
    expect(initial.config.mode).toBe("local");

    const wavBase64 = encodePcm16WavBuffer(new Float32Array(1600), 16000).toString("base64");
    const first = await service.transcribe({ wavBase64 });
    const second = await service.transcribe({ wavBase64 });

    expect(first.text).toBe("你好 SenseVoice");
    expect(first.language).toBe("zh");
    expect(first.mode).toBe("local");
    expect(second.text).toBe("你好 SenseVoice");
    // Recognizer instance should be cached across calls with identical config
    expect(createAsync).toHaveBeenCalledTimes(1);
    expect(acceptWaveform).toHaveBeenCalledTimes(2);

    // Updating language invalidates cached recognizer and persists to disk
    const updated = service.updateConfig({ language: "en", autoSend: true });
    expect(updated.config.language).toBe("en");
    expect(updated.config.autoSend).toBe(true);

    const reloaded = new SenseVoiceService({
      dataDir,
      secrets,
      loadSherpaModule: () => mockSherpa,
    });
    expect(reloaded.getStatus().config.language).toBe("en");
    expect(reloaded.getStatus().config.autoSend).toBe(true);
  });

  it("transcribes via SiliconFlow OpenAI-compatible API and FunASR FastAPI presets", async () => {
    const dataDir = makeTempDir();
    const secrets = new SecretStore(path.join(dataDir, "secrets.enc.json"));
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("siliconflow")) {
        expect((init?.headers as Record<string, string>)?.Authorization).toBe("Bearer sf-secret-key");
        const form = init?.body as FormData;
        expect(form.get("model")).toBe("FunAudioLLM/SenseVoiceSmall");
        expect(form.get("file")).toBeTruthy();
        return new Response(JSON.stringify({ text: "<|zh|>测试硅基流动语音识别" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      const form = init?.body as FormData;
      expect(form.get("files")).toBeTruthy();
      expect(form.get("lang")).toBe("zh");
      return new Response(
        JSON.stringify({
          result: [{ clean_text: "本地 FastAPI 识别成功", text: "<|zh|>本地 FastAPI 识别成功" }],
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        }
      );
    });

    const service = new SenseVoiceService({
      dataDir,
      secrets,
      loadSherpaModule: () => null,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    service.updateConfig({
      mode: "api",
      apiPreset: "siliconflow",
      apiEndpoint: "https://api.siliconflow.cn/v1/audio/transcriptions",
      apiModel: "FunAudioLLM/SenseVoiceSmall",
      apiKey: "sf-secret-key",
    });

    expect(service.getStatus().ready).toBe(true);
    expect(service.getStatus().hasApiKey).toBe(true);

    const wavBase64 = encodePcm16WavBuffer(new Float32Array(800), 16000).toString("base64");
    const sfRes = await service.transcribe({ wavBase64 });
    expect(sfRes.text).toBe("测试硅基流动语音识别");
    expect(sfRes.mode).toBe("api");

    // Switch to local FunASR FastAPI preset (no API key required)
    service.updateConfig({
      apiPreset: "funasr_fastapi",
      apiEndpoint: "http://127.0.0.1:50000/api/v1/asr",
      apiKey: "",
      language: "zh",
    });
    expect(service.getStatus().ready).toBe(true);
    const funasrRes = await service.transcribe({ wavBase64 });
    expect(funasrRes.text).toBe("本地 FastAPI 识别成功");

    // Connection test returns ok
    const testRes = await service.testConnection();
    expect(testRes.ok).toBe(true);
  });

  it("downloads model files via hf_mirror source and reports progress", async () => {
    const dataDir = makeTempDir();
    const secrets = new SecretStore(path.join(dataDir, "secrets.enc.json"));
    const progressEvents: number[] = [];

    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const content = String(url).includes("tokens.txt") ? "0 <blank>\n1 a\n" : "MOCK_ONNX_BYTES";
      const encoded = new TextEncoder().encode(content);
      return new Response(encoded, {
        status: 200,
        headers: { "content-length": String(encoded.byteLength) },
      });
    });

    const service = new SenseVoiceService({
      dataDir,
      secrets,
      loadSherpaModule: () => ({
        OfflineRecognizer: class {
          createStream() {
            return { acceptWaveform: () => undefined };
          }
        },
      }),
      fetchImpl: fetchMock as unknown as typeof fetch,
      onDownloadProgress: (p) => progressEvents.push(p.percent),
    });

    const status = await service.downloadModel({ source: "hf_mirror" });
    expect(status.localModelReady).toBe(true);
    expect(status.download.status).toBe("completed");
    expect(progressEvents[progressEvents.length - 1]).toBe(100);
    expect(fs.existsSync(path.join(status.resolvedModelDir, "model.int8.onnx"))).toBe(true);
    expect(fs.existsSync(path.join(status.resolvedModelDir, "tokens.txt"))).toBe(true);
  });
});
