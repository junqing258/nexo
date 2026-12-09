/**
 * Renderer-side microphone recorder & PCM16 16kHz WAV encoder for SenseVoice ASR.
 *
 * Uses native MediaRecorder + AudioContext.decodeAudioData + OfflineAudioContext(16kHz)
 * so macOS CoreAudio 44.1kHz/48kHz capture never suffers from forced-sample-rate
 * ScriptProcessorNode pitch/time distortion.
 */

export function mergeFloat32Chunks(chunks: Float32Array[]): Float32Array {
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.length;
  }
  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

/**
 * Downsamples mono Float32 samples to targetSampleRate (default 16kHz) using box-averaging
 * for downsampling and linear interpolation for upsampling (used in fallback path & tests).
 */
export function resampleToTargetRate(
  samples: Float32Array,
  inputSampleRate: number,
  targetSampleRate = 16000
): Float32Array {
  if (samples.length === 0 || inputSampleRate <= 0 || inputSampleRate === targetSampleRate) {
    return samples;
  }

  const ratio = inputSampleRate / targetSampleRate;
  const outputLength = Math.max(1, Math.round(samples.length / ratio));
  const result = new Float32Array(outputLength);

  if (ratio > 1) {
    let offsetResult = 0;
    let offsetBuffer = 0;
    while (offsetResult < outputLength) {
      const nextOffsetBuffer = Math.min(samples.length, Math.round((offsetResult + 1) * ratio));
      let accum = 0;
      let count = 0;
      for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
        accum += samples[i] ?? 0;
        count++;
      }
      result[offsetResult] = count > 0 ? accum / count : 0;
      offsetResult++;
      offsetBuffer = nextOffsetBuffer;
    }
    return result;
  }

  for (let i = 0; i < outputLength; i++) {
    const srcIdx = i * ratio;
    const lower = Math.floor(srcIdx);
    const upper = Math.min(samples.length - 1, lower + 1);
    const frac = srcIdx - lower;
    result[i] = (samples[lower] ?? 0) * (1 - frac) + (samples[upper] ?? 0) * frac;
  }
  return result;
}

/**
 * Removes DC offset from mono PCM samples to prevent skewed feature extraction.
 */
export function removeDcOffset(samples: Float32Array): Float32Array {
  if (samples.length === 0) return samples;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] ?? 0;
  }
  const mean = sum / samples.length;
  if (Math.abs(mean) < 1e-6) return samples;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    out[i] = Math.max(-1, Math.min(1, (samples[i] ?? 0) - mean));
  }
  return out;
}

export function computePeakLevel(samples: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const abs = Math.abs(samples[i] ?? 0);
    if (abs > peak) peak = abs;
  }
  return peak;
}

export function computeRmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i] ?? 0;
    sumSquares += s * s;
  }
  const rms = Math.sqrt(sumSquares / samples.length);
  return Math.max(0, Math.min(1, rms * 3.5));
}

export function encodePcm16WavBytes(samples: Float32Array, sampleRate = 16000): Uint8Array {
  const dataLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function encodeWavBase64(samples: Float32Array, sampleRate = 16000): string {
  return bytesToBase64(encodePcm16WavBytes(samples, sampleRate));
}

/**
 * Inserts recognized voice transcript at the given cursor position (or appends to end),
 * adding a space only when separating adjacent ASCII words.
 */
export function insertTranscriptIntoDraft(
  draft: string,
  transcript: string,
  cursorPos?: number
): { nextDraft: string; nextCursor: number } {
  const text = transcript.trim();
  if (!text) {
    const pos = cursorPos !== undefined ? Math.max(0, Math.min(draft.length, cursorPos)) : draft.length;
    return { nextDraft: draft, nextCursor: pos };
  }

  const pos = cursorPos !== undefined ? Math.max(0, Math.min(draft.length, cursorPos)) : draft.length;
  const before = draft.slice(0, pos);
  const after = draft.slice(pos);

  const needsLeadingSpace =
    before.length > 0 && /[A-Za-z0-9]$/.test(before) && /^[A-Za-z0-9]/.test(text);
  const needsTrailingSpace =
    after.length > 0 && /[A-Za-z0-9]$/.test(text) && /^[A-Za-z0-9]/.test(after);

  const inserted = `${needsLeadingSpace ? " " : ""}${text}${needsTrailingSpace ? " " : ""}`;
  const nextDraft = `${before}${inserted}${after}`;
  const nextCursor = before.length + inserted.length;
  return { nextDraft, nextCursor };
}

export function formatRecordingDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export interface AudioInputDeviceInfo {
  deviceId: string;
  label: string;
}

export async function listAudioInputDevices(): Promise<AudioInputDeviceInfo[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) {
    return [];
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === "audioinput")
    .map((d, idx) => ({
      deviceId: d.deviceId,
      label: d.label?.trim() || (d.deviceId === "default" ? "系统默认麦克风" : `麦克风 ${idx + 1}`),
    }));
}

export interface RecordedAudioResult {
  wavBase64: string;
  durationMs: number;
  audioDurationMs: number;
  sampleRate: number;
  peakLevel: number;
  deviceLabel: string;
}

function pickBestRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return undefined;
  }
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  return candidates.find((mime) => MediaRecorder.isTypeSupported(mime));
}

async function decodeAndResampleBlobTo16kMono(blob: Blob): Promise<Float32Array> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error("当前环境不支持 Web Audio API");
  }

  const arrayBuffer = await blob.arrayBuffer();
  if (arrayBuffer.byteLength === 0) {
    return new Float32Array(0);
  }

  // Use native-rate AudioContext for clean decoding without forced-rate artifacts
  const decodeCtx = new AudioCtx();
  let decoded: AudioBuffer;
  try {
    decoded = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    await decodeCtx.close().catch(() => undefined);
  }

  if (decoded.length === 0 || decoded.duration <= 0) {
    return new Float32Array(0);
  }

  const targetLength = Math.max(1, Math.round(decoded.duration * 16000));
  if (typeof OfflineAudioContext !== "undefined") {
    const offline = new OfflineAudioContext(1, targetLength, 16000);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    return new Float32Array(rendered.getChannelData(0));
  }

  // Fallback downmix + software resample if OfflineAudioContext is unavailable
  const mono = new Float32Array(decoded.length);
  const channels = decoded.numberOfChannels;
  for (let ch = 0; ch < channels; ch++) {
    const chData = decoded.getChannelData(ch);
    for (let i = 0; i < decoded.length; i++) {
      mono[i] = (mono[i] ?? 0) + (chData[i] ?? 0) / channels;
    }
  }
  return resampleToTargetRate(mono, decoded.sampleRate, 16000);
}

export class BrowserVoiceRecorder {
  private stream: MediaStream | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedBlobs: Blob[] = [];
  private meterCtx: AudioContext | null = null;
  private meterSource: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private meterRafId: number | null = null;
  private startedAt = 0;
  private deviceLabel = "";

  // Fallback native-rate ScriptProcessor state if MediaRecorder is unavailable
  private fallbackProcessor: ScriptProcessorNode | null = null;
  private fallbackMuteGain: GainNode | null = null;
  private fallbackChunks: Float32Array[] = [];
  private fallbackSampleRate = 48000;

  isRecording(): boolean {
    return this.stream !== null;
  }

  async start(opts?: {
    deviceId?: string | null;
    onLevel?: (level: number) => void;
  }): Promise<void> {
    if (this.stream) {
      await this.cancel();
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("当前环境不支持麦克风录音（mediaDevices 不可用）");
    }

    const baseAudioConstraints: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: true,
    };

    let stream: MediaStream;
    const requestedDeviceId = opts?.deviceId?.trim();
    if (requestedDeviceId) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { ...baseAudioConstraints, deviceId: { exact: requestedDeviceId } },
        });
      } catch {
        // Saved device may be disconnected; fall back cleanly to system default mic
        stream = await navigator.mediaDevices.getUserMedia({ audio: baseAudioConstraints });
      }
    } else {
      stream = await navigator.mediaDevices.getUserMedia({ audio: baseAudioConstraints });
    }

    const activeTrack = stream.getAudioTracks()[0];
    this.deviceLabel = activeTrack?.label || "系统默认麦克风";
    this.startedAt = Date.now();
    this.stream = stream;
    this.recordedBlobs = [];
    this.fallbackChunks = [];

    // Lightweight native-rate AnalyserNode for live visual volume bars (read-only, no capture interference)
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      const meterCtx = new AudioCtx();
      if (meterCtx.state === "suspended") {
        await meterCtx.resume().catch(() => undefined);
      }
      const meterSource = meterCtx.createMediaStreamSource(stream);
      const analyser = meterCtx.createAnalyser();
      analyser.fftSize = 256;
      meterSource.connect(analyser);

      this.meterCtx = meterCtx;
      this.meterSource = meterSource;
      this.analyser = analyser;

      if (opts?.onLevel) {
        const timeDomain = new Float32Array(analyser.fftSize);
        const tick = () => {
          if (!this.analyser) return;
          this.analyser.getFloatTimeDomainData(timeDomain);
          opts.onLevel?.(computeRmsLevel(timeDomain));
          this.meterRafId = window.requestAnimationFrame(tick);
        };
        this.meterRafId = window.requestAnimationFrame(tick);
      }
    }

    if (typeof MediaRecorder !== "undefined") {
      const mimeType = pickBestRecorderMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          this.recordedBlobs.push(ev.data);
        }
      };
      recorder.start(200);
      this.mediaRecorder = recorder;
    } else if (this.meterCtx && this.meterSource) {
      // Fallback: native hardware sample rate (never forced 16kHz) + software resample on stop
      this.fallbackSampleRate = this.meterCtx.sampleRate;
      const processor = this.meterCtx.createScriptProcessor(4096, 1, 1);
      const muteGain = this.meterCtx.createGain();
      muteGain.gain.value = 0;
      processor.onaudioprocess = (ev) => {
        const ch = ev.inputBuffer.getChannelData(0);
        if (!ch || ch.length === 0) return;
        const copy = new Float32Array(ch.length);
        copy.set(ch);
        this.fallbackChunks.push(copy);
      };
      this.meterSource.connect(processor);
      processor.connect(muteGain);
      muteGain.connect(this.meterCtx.destination);
      this.fallbackProcessor = processor;
      this.fallbackMuteGain = muteGain;
    } else {
      await this.cleanup();
      throw new Error("当前环境不支持 MediaRecorder 或 Web Audio 录音");
    }
  }

  private async cleanup(): Promise<void> {
    if (this.meterRafId !== null) {
      window.cancelAnimationFrame(this.meterRafId);
      this.meterRafId = null;
    }
    try {
      this.fallbackProcessor?.disconnect();
      this.fallbackMuteGain?.disconnect();
      this.meterSource?.disconnect();
      this.analyser?.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    this.stream?.getTracks().forEach((track) => track.stop());
    const ctx = this.meterCtx;

    this.mediaRecorder = null;
    this.fallbackProcessor = null;
    this.fallbackMuteGain = null;
    this.meterSource = null;
    this.analyser = null;
    this.meterCtx = null;
    this.stream = null;

    if (ctx && ctx.state !== "closed") {
      await ctx.close().catch(() => undefined);
    }
  }

  async stop(): Promise<RecordedAudioResult> {
    const durationMs = this.startedAt > 0 ? Date.now() - this.startedAt : 0;
    const deviceLabel = this.deviceLabel;
    const recorder = this.mediaRecorder;
    this.startedAt = 0;

    let samples16k: Float32Array;

    if (recorder && recorder.state !== "inactive") {
      await new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
        recorder.onerror = () => resolve();
        try {
          recorder.requestData();
        } catch {
          // Ignore if already stopping
        }
        recorder.stop();
      });
      const mimeType = recorder.mimeType || "audio/webm";
      const blobs = this.recordedBlobs;
      this.recordedBlobs = [];
      await this.cleanup();

      const combinedBlob = new Blob(blobs, { type: mimeType });
      samples16k = await decodeAndResampleBlobTo16kMono(combinedBlob);
    } else {
      const chunks = this.fallbackChunks;
      const sampleRate = this.fallbackSampleRate;
      this.fallbackChunks = [];
      await this.cleanup();

      const merged = mergeFloat32Chunks(chunks);
      samples16k = resampleToTargetRate(merged, sampleRate, 16000);
    }

    const cleaned = removeDcOffset(samples16k);
    const peakLevel = computePeakLevel(cleaned);
    const audioDurationMs = Math.round((cleaned.length / 16000) * 1000);
    const wavBase64 = encodeWavBase64(cleaned, 16000);

    return {
      wavBase64,
      durationMs,
      audioDurationMs,
      sampleRate: 16000,
      peakLevel,
      deviceLabel,
    };
  }

  async cancel(): Promise<void> {
    const recorder = this.mediaRecorder;
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = null;
      recorder.ondataavailable = null;
      try {
        recorder.stop();
      } catch {
        // Ignore stop error on cancel
      }
    }
    this.recordedBlobs = [];
    this.fallbackChunks = [];
    this.startedAt = 0;
    await this.cleanup();
  }
}
