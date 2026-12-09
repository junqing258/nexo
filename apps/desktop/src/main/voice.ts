import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  VoiceApiPreset,
  VoiceConfig,
  VoiceLanguage,
  VoiceModelDownloadProgress,
  VoiceModelSource,
  VoiceStatus,
  VoiceTranscribeInput,
  VoiceTranscribeResult,
} from "@nexo/shared";
import type { SecretStore } from "./secrets.js";

const execFileAsync = promisify(execFile);

const VOICE_API_KEY_SECRET = "voice:api_key";

export const SENSEVOICE_GITHUB_TARBALL_URL =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2";

export const SENSEVOICE_HF_MIRROR_FILES = {
  model:
    "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx",
  tokens:
    "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt",
};

export const VOICE_API_PRESETS: Record<
  VoiceApiPreset,
  { endpoint: string; model: string; label: string }
> = {
  siliconflow: {
    endpoint: "https://api.siliconflow.cn/v1/audio/transcriptions",
    model: "FunAudioLLM/SenseVoiceSmall",
    label: "SiliconFlow (SenseVoiceSmall)",
  },
  funasr_fastapi: {
    endpoint: "http://127.0.0.1:50000/api/v1/asr",
    model: "iic/SenseVoiceSmall",
    label: "本地 SenseVoice FastAPI",
  },
  openai_compatible: {
    endpoint: "http://127.0.0.1:8000/v1/audio/transcriptions",
    model: "FunAudioLLM/SenseVoiceSmall",
    label: "OpenAI 兼容音频转写 API",
  },
};

export interface SherpaOfflineStreamLike {
  acceptWaveform(obj: { samples: Float32Array; sampleRate: number }): void;
}

export interface SherpaOfflineRecognizerResultLike {
  text?: string;
  lang?: string;
  emotion?: string;
  event?: string;
}

export interface SherpaOfflineRecognizerLike {
  createStream(): SherpaOfflineStreamLike;
  decode?(stream: SherpaOfflineStreamLike): void;
  decodeAsync?(stream: SherpaOfflineStreamLike): Promise<SherpaOfflineRecognizerResultLike>;
  getResult?(stream: SherpaOfflineStreamLike): SherpaOfflineRecognizerResultLike;
}

export interface SherpaOnnxModuleLike {
  OfflineRecognizer: {
    new (config: Record<string, unknown>): SherpaOfflineRecognizerLike;
    createAsync?(config: Record<string, unknown>): Promise<SherpaOfflineRecognizerLike>;
  };
}

export interface LocalModelFiles {
  ready: boolean;
  dir: string;
  modelPath: string | null;
  tokensPath: string | null;
}

export interface SenseVoiceServiceOptions {
  dataDir: string;
  secrets: SecretStore;
  onDownloadProgress?: (progress: VoiceModelDownloadProgress) => void;
  loadSherpaModule?: () => SherpaOnnxModuleLike | null;
  fetchImpl?: typeof fetch;
}

export function createDefaultVoiceConfig(): VoiceConfig {
  const threads = Math.max(1, Math.min(4, Math.floor((os.cpus()?.length || 4) / 2) || 2));
  return {
    mode: "local",
    language: "auto",
    useItn: true,
    autoSend: false,
    inputDeviceId: null,
    localModelDir: null,
    localThreads: threads,
    modelSource: "github",
    apiPreset: "siliconflow",
    apiEndpoint: VOICE_API_PRESETS.siliconflow.endpoint,
    apiModel: VOICE_API_PRESETS.siliconflow.model,
  };
}

/**
 * Strips SenseVoice special metadata tokens such as `<|zh|>`, `<|NEUTRAL|>`, `<|Speech|>`, `<|woitn|>`
 * and normalizes whitespace.
 */
export function cleanSenseVoiceText(raw: string): string {
  return raw
    .replace(/<\|[^|<>]+\|>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractSenseVoiceMeta(raw: string): {
  language?: string;
  emotion?: string;
  event?: string;
} {
  const tags = Array.from(raw.matchAll(/<\|([^|<>]+)\|>/g)).map((m) => m[1] ?? "");
  const meta: { language?: string; emotion?: string; event?: string } = {};
  for (const tag of tags) {
    const lower = tag.toLowerCase();
    if (["zh", "en", "ja", "ko", "yue", "nospeech"].includes(lower)) {
      meta.language = lower;
    } else if (["happy", "sad", "angry", "neutral", "fearful", "disgusted", "surprised", "emo_unknown"].includes(lower)) {
      meta.emotion = tag;
    } else if (["speech", "bgm", "applause", "laughter", "cry", "sneeze", "cough", "event_unk"].includes(lower)) {
      meta.event = tag;
    }
  }
  return meta;
}

/**
 * Decodes a RIFF WAVE buffer (PCM16 or Float32, mono or multi-channel) into normalized mono Float32Array samples.
 */
export function decodeWavBuffer(buffer: Buffer): { sampleRate: number; samples: Float32Array } {
  if (buffer.length < 44) {
    throw new Error("无效的 WAV 音频数据（文件头不完整）");
  }
  if (buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("仅支持标准 RIFF WAVE 音频格式");
  }

  let offset = 12;
  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 16000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataLength = 0;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;

    if (chunkId === "fmt " && chunkSize >= 16 && chunkDataStart + 16 <= buffer.length) {
      audioFormat = buffer.readUInt16LE(chunkDataStart);
      numChannels = buffer.readUInt16LE(chunkDataStart + 2);
      sampleRate = buffer.readUInt32LE(chunkDataStart + 4);
      bitsPerSample = buffer.readUInt16LE(chunkDataStart + 14);
    } else if (chunkId === "data") {
      dataOffset = chunkDataStart;
      dataLength = Math.min(chunkSize, buffer.length - chunkDataStart);
      break;
    }

    // Chunks are word-aligned (padded to even byte boundary)
    offset = chunkDataStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataLength <= 0) {
    throw new Error("WAV 文件中未找到有效的音频数据块");
  }
  if (numChannels <= 0 || sampleRate <= 0) {
    throw new Error("WAV 音频参数异常");
  }

  const bytesPerSample = bitsPerSample / 8;
  const frameSize = bytesPerSample * numChannels;
  if (frameSize <= 0) {
    throw new Error("不支持的 WAV 位深或声道数");
  }

  const frameCount = Math.floor(dataLength / frameSize);
  const samples = new Float32Array(frameCount);

  if (audioFormat === 1 && bitsPerSample === 16) {
    for (let i = 0; i < frameCount; i++) {
      let sum = 0;
      const framePos = dataOffset + i * frameSize;
      for (let ch = 0; ch < numChannels; ch++) {
        sum += buffer.readInt16LE(framePos + ch * 2) / 32768;
      }
      samples[i] = sum / numChannels;
    }
  } else if (audioFormat === 3 && bitsPerSample === 32) {
    for (let i = 0; i < frameCount; i++) {
      let sum = 0;
      const framePos = dataOffset + i * frameSize;
      for (let ch = 0; ch < numChannels; ch++) {
        sum += buffer.readFloatLE(framePos + ch * 4);
      }
      samples[i] = Math.max(-1, Math.min(1, sum / numChannels));
    }
  } else {
    throw new Error(`暂不支持该 WAV 编码格式（format=${audioFormat}, bits=${bitsPerSample}）`);
  }

  return { sampleRate, samples };
}

/**
 * Encodes mono Float32 samples into a standard 16-bit PCM WAV Buffer.
 */
export function encodePcm16WavBuffer(samples: Float32Array, sampleRate = 16000): Buffer {
  const dataLength = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataLength);
  buffer.write("RIFF", 0, 4, "ascii");
  buffer.writeUInt32LE(36 + dataLength, 4);
  buffer.write("WAVE", 8, 4, "ascii");
  buffer.write("fmt ", 12, 4, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, 4, "ascii");
  buffer.writeUInt32LE(dataLength, 40);

  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    buffer.writeInt16LE(int16, 44 + i * 2);
  }
  return buffer;
}

function findModelInSingleDir(dir: string): { modelPath: string; tokensPath: string } | null {
  const tokensPath = path.join(dir, "tokens.txt");
  if (!fs.existsSync(tokensPath)) return null;
  const candidates = ["model.int8.onnx", "model.onnx"];
  for (const name of candidates) {
    const candidatePath = path.join(dir, name);
    if (fs.existsSync(candidatePath)) {
      return { modelPath: candidatePath, tokensPath };
    }
  }
  return null;
}

export function resolveLocalModelFiles(rootDir: string): LocalModelFiles {
  if (!rootDir || !fs.existsSync(rootDir)) {
    return { ready: false, dir: rootDir, modelPath: null, tokensPath: null };
  }

  const direct = findModelInSingleDir(rootDir);
  if (direct) {
    return {
      ready: true,
      dir: rootDir,
      modelPath: direct.modelPath,
      tokensPath: direct.tokensPath,
    };
  }

  // Also check immediate subdirectories (e.g. extracted tarballs)
  try {
    const entries = fs.readdirSync(rootDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const subDir = path.join(rootDir, entry.name);
      const found = findModelInSingleDir(subDir);
      if (found) {
        return {
          ready: true,
          dir: subDir,
          modelPath: found.modelPath,
          tokensPath: found.tokensPath,
        };
      }
    }
  } catch {
    // Ignore unreadable directories
  }

  return { ready: false, dir: rootDir, modelPath: null, tokensPath: null };
}

function defaultLoadSherpaModule(): {
  module: SherpaOnnxModuleLike | null;
  error: string | null;
} {
  try {
    const req = createRequire(import.meta.url);
    return {
      module: req("sherpa-onnx-node") as SherpaOnnxModuleLike,
      error: null,
    };
  } catch (err) {
    return {
      module: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export class SenseVoiceService {
  private readonly configPath: string;
  private readonly defaultModelDir: string;
  private readonly secrets: SecretStore;
  private readonly onDownloadProgress?: (progress: VoiceModelDownloadProgress) => void;
  private readonly loadSherpaModule: () => { module: SherpaOnnxModuleLike | null; error: string | null };
  private readonly fetchImpl: typeof fetch;

  private config: VoiceConfig;
  private downloadProgress: VoiceModelDownloadProgress = {
    status: "idle",
    percent: 0,
    downloadedBytes: 0,
    totalBytes: 0,
  };
  private downloadAbortController: AbortController | null = null;
  private cachedRecognizer: { key: string; instance: SherpaOfflineRecognizerLike } | null = null;

  constructor(opts: SenseVoiceServiceOptions) {
    this.configPath = path.join(opts.dataDir, "voice-config.json");
    this.defaultModelDir = path.join(opts.dataDir, "models", "sensevoice");
    this.secrets = opts.secrets;
    this.onDownloadProgress = opts.onDownloadProgress;
    this.loadSherpaModule = opts.loadSherpaModule
      ? () => {
          try {
            const mod = opts.loadSherpaModule!();
            return { module: mod, error: mod ? null : "未找到 sherpa-onnx-node 模块" };
          } catch (err) {
            return { module: null, error: err instanceof Error ? err.message : String(err) };
          }
        }
      : defaultLoadSherpaModule;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.config = this.loadConfig();
  }

  private loadConfig(): VoiceConfig {
    const defaults = createDefaultVoiceConfig();
    try {
      if (fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, "utf8")) as Partial<VoiceConfig>;
        return {
          ...defaults,
          ...parsed,
          localThreads:
            typeof parsed.localThreads === "number" && parsed.localThreads >= 1
              ? Math.min(16, Math.round(parsed.localThreads))
              : defaults.localThreads,
        };
      }
    } catch {
      // Fallback to defaults
    }
    return defaults;
  }

  private saveConfig(): void {
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), "utf8");
  }

  private emitDownloadProgress(next: VoiceModelDownloadProgress): void {
    this.downloadProgress = next;
    this.onDownloadProgress?.(next);
  }

  getResolvedModelDir(): string {
    const custom = this.config.localModelDir?.trim();
    return custom || this.defaultModelDir;
  }

  getStatus(): VoiceStatus {
    const targetDir = this.getResolvedModelDir();
    const localFiles = resolveLocalModelFiles(targetDir);
    const runtimeProbe = this.loadSherpaModule();
    const localRuntimeAvailable = Boolean(runtimeProbe.module);
    const hasApiKey = this.secrets.hasSecret(VOICE_API_KEY_SECRET);
    const apiReady = Boolean(this.config.apiEndpoint.trim());

    const ready =
      this.config.mode === "local"
        ? localFiles.ready && localRuntimeAvailable
        : apiReady && (this.config.apiPreset !== "siliconflow" || hasApiKey);

    return {
      config: { ...this.config },
      defaultModelDir: this.defaultModelDir,
      resolvedModelDir: localFiles.dir,
      localModelReady: localFiles.ready,
      localModelFile: localFiles.modelPath,
      localRuntimeAvailable,
      localRuntimeError: runtimeProbe.error,
      hasApiKey,
      ready,
      download: { ...this.downloadProgress },
    };
  }

  updateConfig(patch: Partial<VoiceConfig> & { apiKey?: string }): VoiceStatus {
    const { apiKey, ...rest } = patch;
    if (apiKey !== undefined) {
      this.secrets.setSecret(VOICE_API_KEY_SECRET, apiKey.trim());
    }
    const nextConfig: VoiceConfig = {
      ...this.config,
      ...rest,
      inputDeviceId:
        rest.inputDeviceId !== undefined
          ? rest.inputDeviceId?.trim() || null
          : this.config.inputDeviceId,
      localModelDir:
        rest.localModelDir !== undefined
          ? rest.localModelDir?.trim() || null
          : this.config.localModelDir,
      apiEndpoint:
        rest.apiEndpoint !== undefined ? rest.apiEndpoint.trim() : this.config.apiEndpoint,
      apiModel: rest.apiModel !== undefined ? rest.apiModel.trim() : this.config.apiModel,
      localThreads:
        rest.localThreads !== undefined
          ? Math.max(1, Math.min(16, Math.round(rest.localThreads)))
          : this.config.localThreads,
    };

    this.config = nextConfig;
    this.cachedRecognizer = null;
    this.saveConfig();
    return this.getStatus();
  }

  cancelDownload(): void {
    if (this.downloadAbortController) {
      this.downloadAbortController.abort();
      this.downloadAbortController = null;
    }
  }

  private async streamDownloadFile(
    url: string,
    destPath: string,
    signal: AbortSignal,
    onChunk: (loadedDelta: number, fileTotal: number) => void
  ): Promise<void> {
    const res = await this.fetchImpl(url, { signal, redirect: "follow" });
    if (!res.ok || !res.body) {
      throw new Error(`下载失败（HTTP ${res.status}）：${url}`);
    }
    const total = Number(res.headers.get("content-length") ?? "0") || 0;
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const out = fs.createWriteStream(destPath);
    const reader = res.body.getReader();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          out.write(Buffer.from(value));
          onChunk(value.byteLength, total);
        }
      }
      await new Promise<void>((resolve, reject) => {
        out.end(() => resolve());
        out.on("error", reject);
      });
    } catch (err) {
      out.destroy();
      try {
        fs.rmSync(destPath, { force: true });
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
  }

  async downloadModel(opts?: { source?: VoiceModelSource }): Promise<VoiceStatus> {
    if (this.downloadAbortController) {
      throw new Error("模型正在下载中，请等待完成或先取消当前下载");
    }

    const source = opts?.source ?? this.config.modelSource ?? "github";
    if (opts?.source && opts.source !== this.config.modelSource) {
      this.config.modelSource = opts.source;
      this.saveConfig();
    }

    const targetDir = this.getResolvedModelDir();
    fs.mkdirSync(targetDir, { recursive: true });

    const abortController = new AbortController();
    this.downloadAbortController = abortController;

    this.emitDownloadProgress({
      status: "downloading",
      percent: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      message: source === "hf_mirror" ? "正在从国内镜像下载 SenseVoiceSmall (int8)..." : "正在从 GitHub 下载 SenseVoiceSmall (int8)...",
    });

    try {
      if (source === "hf_mirror") {
        let downloaded = 0;
        let knownTotal = 0;
        const files: Array<{ url: string; dest: string; label: string }> = [
          { url: SENSEVOICE_HF_MIRROR_FILES.tokens, dest: path.join(targetDir, "tokens.txt.part"), label: "tokens.txt" },
          { url: SENSEVOICE_HF_MIRROR_FILES.model, dest: path.join(targetDir, "model.int8.onnx.part"), label: "model.int8.onnx" },
        ];

        for (const item of files) {
          let fileTotalRecorded = false;
          await this.streamDownloadFile(item.url, item.dest, abortController.signal, (delta, fileTotal) => {
            if (!fileTotalRecorded && fileTotal > 0) {
              knownTotal += fileTotal;
              fileTotalRecorded = true;
            }
            downloaded += delta;
            const percent = knownTotal > 0 ? Math.min(99, Math.round((downloaded / knownTotal) * 100)) : 0;
            this.emitDownloadProgress({
              status: "downloading",
              percent,
              downloadedBytes: downloaded,
              totalBytes: knownTotal,
              message: `正在下载 ${item.label}...`,
            });
          });
        }

        fs.renameSync(path.join(targetDir, "tokens.txt.part"), path.join(targetDir, "tokens.txt"));
        fs.renameSync(path.join(targetDir, "model.int8.onnx.part"), path.join(targetDir, "model.int8.onnx"));
      } else {
        const archivePath = path.join(targetDir, "sensevoice-int8.tar.bz2");
        let downloaded = 0;
        await this.streamDownloadFile(
          SENSEVOICE_GITHUB_TARBALL_URL,
          archivePath,
          abortController.signal,
          (delta, fileTotal) => {
            downloaded += delta;
            const percent = fileTotal > 0 ? Math.min(95, Math.round((downloaded / fileTotal) * 95)) : 0;
            this.emitDownloadProgress({
              status: "downloading",
              percent,
              downloadedBytes: downloaded,
              totalBytes: fileTotal,
              message: "正在下载 SenseVoiceSmall (int8) 模型压缩包...",
            });
          }
        );

        this.emitDownloadProgress({
          status: "extracting",
          percent: 96,
          downloadedBytes: downloaded,
          totalBytes: downloaded,
          message: "正在解压 SenseVoice 模型文件...",
        });

        try {
          await execFileAsync("tar", ["-xjf", archivePath, "-C", targetDir]);
        } finally {
          fs.rmSync(archivePath, { force: true });
        }
      }

      const resolved = resolveLocalModelFiles(targetDir);
      if (!resolved.ready) {
        throw new Error("模型下载后未检测到 model.int8.onnx 或 tokens.txt");
      }

      this.cachedRecognizer = null;
      this.emitDownloadProgress({
        status: "completed",
        percent: 100,
        downloadedBytes: this.downloadProgress.downloadedBytes,
        totalBytes: this.downloadProgress.totalBytes || this.downloadProgress.downloadedBytes,
        message: "SenseVoiceSmall 模型已就绪",
      });
      return this.getStatus();
    } catch (err) {
      const isAbort =
        abortController.signal.aborted ||
        (err instanceof Error && err.name === "AbortError");
      this.emitDownloadProgress({
        status: isAbort ? "cancelled" : "error",
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        message: isAbort
          ? "已取消模型下载"
          : err instanceof Error
            ? err.message
            : String(err),
      });
      if (!isAbort) {
        throw err;
      }
      return this.getStatus();
    } finally {
      this.downloadAbortController = null;
    }
  }

  private async getOrCreateRecognizer(language: VoiceLanguage): Promise<SherpaOfflineRecognizerLike> {
    const runtimeProbe = this.loadSherpaModule();
    const sherpa = runtimeProbe.module;
    if (!sherpa) {
      const detail = runtimeProbe.error ? `（${runtimeProbe.error}）` : "";
      throw new Error(`未检测到本地 sherpa-onnx-node 运行时${detail}，请重新安装依赖或切换至 HTTP API 模式`);
    }

    const files = resolveLocalModelFiles(this.getResolvedModelDir());
    if (!files.ready || !files.modelPath || !files.tokensPath) {
      throw new Error("本地 SenseVoice 模型尚未下载，请在「偏好设置 → 语音输入」中一键下载模型或指定模型目录");
    }

    const langParam = language === "auto" ? "auto" : language;
    const cacheKey = JSON.stringify({
      modelPath: files.modelPath,
      tokensPath: files.tokensPath,
      langParam,
      useItn: this.config.useItn,
      threads: this.config.localThreads,
    });

    if (this.cachedRecognizer?.key === cacheKey) {
      return this.cachedRecognizer.instance;
    }

    const recognizerConfig = {
      featConfig: {
        sampleRate: 16000,
        featureDim: 80,
      },
      modelConfig: {
        senseVoice: {
          model: files.modelPath,
          language: langParam,
          useInverseTextNormalization: this.config.useItn ? 1 : 0,
        },
        tokens: files.tokensPath,
        numThreads: this.config.localThreads,
        provider: "cpu",
        debug: 0,
      },
    };

    const instance = sherpa.OfflineRecognizer.createAsync
      ? await sherpa.OfflineRecognizer.createAsync(recognizerConfig)
      : new sherpa.OfflineRecognizer(recognizerConfig);

    this.cachedRecognizer = { key: cacheKey, instance };
    return instance;
  }

  private async transcribeLocal(
    wavBuffer: Buffer,
    language: VoiceLanguage
  ): Promise<Omit<VoiceTranscribeResult, "durationMs" | "mode">> {
    const { sampleRate, samples } = decodeWavBuffer(wavBuffer);
    if (samples.length === 0) {
      return { text: "" };
    }

    const recognizer = await this.getOrCreateRecognizer(language);
    const stream = recognizer.createStream();
    stream.acceptWaveform({ samples, sampleRate });

    let result: SherpaOfflineRecognizerResultLike;
    if (recognizer.decodeAsync) {
      result = await recognizer.decodeAsync(stream);
    } else if (recognizer.decode && recognizer.getResult) {
      recognizer.decode(stream);
      result = recognizer.getResult(stream);
    } else {
      throw new Error("sherpa-onnx OfflineRecognizer 接口不兼容");
    }

    const rawText = String(result.text ?? "");
    const tagMeta = extractSenseVoiceMeta(rawText);
    return {
      text: cleanSenseVoiceText(rawText),
      rawText,
      language: result.lang || tagMeta.language,
      emotion: result.emotion || tagMeta.emotion,
      event: result.event || tagMeta.event,
    };
  }

  private async transcribeViaApi(
    wavBuffer: Buffer,
    language: VoiceLanguage
  ): Promise<Omit<VoiceTranscribeResult, "durationMs" | "mode">> {
    const endpoint = this.config.apiEndpoint.trim();
    if (!endpoint) {
      throw new Error("请先在「偏好设置 → 语音输入」中配置 SenseVoice HTTP API 地址");
    }

    const apiKey = this.secrets.getSecret(VOICE_API_KEY_SECRET);
    if (this.config.apiPreset === "siliconflow" && !apiKey) {
      throw new Error("使用 SiliconFlow SenseVoice API 需要配置 API Key");
    }

    const form = new FormData();
    const audioBlob = new Blob([new Uint8Array(wavBuffer)], { type: "audio/wav" });

    if (this.config.apiPreset === "funasr_fastapi") {
      form.append("files", audioBlob, "audio.wav");
      form.append("lang", language);
    } else {
      form.append("file", audioBlob, "audio.wav");
      form.append("model", this.config.apiModel.trim() || VOICE_API_PRESETS.siliconflow.model);
      if (language !== "auto") {
        form.append("language", language);
      }
    }

    const headers: Record<string, string> = {};
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const res = await this.fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: form,
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      const detail = errBody.slice(0, 240).trim();
      throw new Error(`SenseVoice API 请求失败（HTTP ${res.status}）${detail ? `: ${detail}` : ""}`);
    }

    const contentType = res.headers.get("content-type") ?? "";
    let rawText = "";
    if (contentType.includes("application/json")) {
      const json = (await res.json()) as Record<string, unknown>;
      if (typeof json.text === "string") {
        rawText = json.text;
      } else if (Array.isArray(json.result) && json.result.length > 0) {
        const first = json.result[0] as Record<string, unknown>;
        rawText = String(first.clean_text ?? first.text ?? first.raw_text ?? "");
      } else if (typeof json.result === "string") {
        rawText = json.result;
      }
    } else {
      rawText = await res.text();
    }

    const tagMeta = extractSenseVoiceMeta(rawText);
    return {
      text: cleanSenseVoiceText(rawText),
      rawText,
      ...tagMeta,
    };
  }

  async transcribe(input: VoiceTranscribeInput): Promise<VoiceTranscribeResult> {
    const started = Date.now();
    const rawBase64 = input.wavBase64.replace(/^data:audio\/[^;]+;base64,/, "");
    const wavBuffer = Buffer.from(rawBase64, "base64");
    if (wavBuffer.length < 44) {
      throw new Error("录音数据为空或过短，请重试");
    }

    const language = input.language ?? this.config.language;
    const mode = this.config.mode;
    const out =
      mode === "local"
        ? await this.transcribeLocal(wavBuffer, language)
        : await this.transcribeViaApi(wavBuffer, language);

    return {
      ...out,
      durationMs: Date.now() - started,
      mode,
    };
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      if (this.config.mode === "local") {
        await this.getOrCreateRecognizer(this.config.language);
        const files = resolveLocalModelFiles(this.getResolvedModelDir());
        return {
          ok: true,
          message: `本地 SenseVoice ONNX 引擎就绪（${path.basename(files.modelPath ?? "model.int8.onnx")}）`,
        };
      }

      // Send a tiny 0.25s silent WAV sample to validate HTTP endpoint & credentials
      const silent = new Float32Array(4000);
      const wav = encodePcm16WavBuffer(silent, 16000);
      await this.transcribeViaApi(wav, this.config.language);
      return {
        ok: true,
        message: "SenseVoice HTTP API 连接与鉴权测试通过",
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
