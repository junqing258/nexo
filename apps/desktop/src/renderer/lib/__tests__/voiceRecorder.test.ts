import { describe, expect, it } from "vitest";
import { decodeWavBuffer } from "../../../main/voice.js";
import {
  computePeakLevel,
  computeRmsLevel,
  encodePcm16WavBytes,
  encodeWavBase64,
  formatRecordingDuration,
  insertTranscriptIntoDraft,
  mergeFloat32Chunks,
  removeDcOffset,
  resampleToTargetRate,
} from "../voiceRecorder.js";

describe("voiceRecorder helpers", () => {
  it("merges chunks and downsamples 48kHz audio to 16kHz cleanly", () => {
    const c1 = new Float32Array(2400).fill(0.5);
    const c2 = new Float32Array(2400).fill(-0.25);
    const merged = mergeFloat32Chunks([c1, c2]);
    expect(merged.length).toBe(4800);

    const resampled = resampleToTargetRate(merged, 48000, 16000);
    expect(resampled.length).toBe(1600);
    expect(resampled[0]).toBeCloseTo(0.5, 4);
    expect(resampled[resampled.length - 1]).toBeCloseTo(-0.25, 4);
  });

  it("encodes WAV bytes/base64 readable by main-process decoder", () => {
    const samples = new Float32Array([0, 0.5, -0.5, 0.25]);
    const bytes = encodePcm16WavBytes(samples, 16000);
    expect(bytes.byteLength).toBe(44 + samples.length * 2);

    const b64 = encodeWavBase64(samples, 16000);
    const decoded = decodeWavBuffer(Buffer.from(b64, "base64"));
    expect(decoded.sampleRate).toBe(16000);
    expect(decoded.samples[1]).toBeCloseTo(0.5, 3);
    expect(decoded.samples[2]).toBeCloseTo(-0.5, 3);
  });

  it("computes bounded RMS levels, removes DC offset, and formats recording duration", () => {
    expect(computeRmsLevel(new Float32Array(100))).toBe(0);
    expect(computeRmsLevel(new Float32Array(100).fill(0.5))).toBe(1);
    expect(computePeakLevel(new Float32Array([0.1, -0.42, 0.25]))).toBeCloseTo(0.42, 5);
    const shifted = new Float32Array([0.3, 0.5, 0.4]);
    const centered = removeDcOffset(shifted);
    expect(centered[0]).toBeCloseTo(-0.1, 5);
    expect(centered[1]).toBeCloseTo(0.1, 5);
    expect(centered[2]).toBeCloseTo(0, 5);
    expect(formatRecordingDuration(0)).toBe("00:00");
    expect(formatRecordingDuration(65_400)).toBe("01:05");
  });

  it("inserts voice transcript at cursor with smart spacing", () => {
    expect(insertTranscriptIntoDraft("", "请帮我写单元测试")).toEqual({
      nextDraft: "请帮我写单元测试",
      nextCursor: 8,
    });

    expect(insertTranscriptIntoDraft("fix", "login", 3)).toEqual({
      nextDraft: "fix login",
      nextCursor: 9,
    });

    expect(insertTranscriptIntoDraft("@研发工程师 ", "修复语音输入", 7)).toEqual({
      nextDraft: "@研发工程师 修复语音输入",
      nextCursor: 13,
    });

    expect(insertTranscriptIntoDraft("Hello world", "SenseVoice", 5)).toEqual({
      nextDraft: "Hello SenseVoice world",
      nextCursor: 16,
    });
  });
});
