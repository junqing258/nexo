import React from "react";
import { cn } from "@/lib/utils";

interface DiffLine {
  kind: "same" | "add" | "remove";
  text: string;
}

export function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const m = a.length;
  const n = b.length;

  // Guard against extremely large inputs with a simple fallback
  if (m * n > 120_000) {
    return [
      ...a.map((text): DiffLine => ({ kind: "remove", text })),
      ...b.map((text): DiffLine => ({ kind: "add", text })),
    ];
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        dp[i]![j] = dp[i + 1]![j + 1]! + 1;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: "remove", text: a[i]! });
      i += 1;
    } else {
      out.push({ kind: "add", text: b[j]! });
      j += 1;
    }
  }
  while (i < m) {
    out.push({ kind: "remove", text: a[i]! });
    i += 1;
  }
  while (j < n) {
    out.push({ kind: "add", text: b[j]! });
    j += 1;
  }
  return out;
}

export function MemoryDiffView({
  before,
  after,
  beforeLabel = "当前生效",
  afterLabel = "提议内容",
  className,
}: {
  before: string;
  after: string;
  beforeLabel?: string;
  afterLabel?: string;
  className?: string;
}) {
  const lines = computeLineDiff(before, after);
  const hasChanges = lines.some((l) => l.kind !== "same");

  return (
    <div className={cn("overflow-hidden rounded-[6px] border border-hairline bg-surface-code", className)}>
      <div className="flex items-center justify-between border-b border-hairline bg-soft-cloud px-2.5 py-1 text-[10px] text-steel">
        <span>
          - {beforeLabel} / + {afterLabel}
        </span>
        <span>{hasChanges ? `${lines.filter((l) => l.kind !== "same").length} 行变更` : "正文无差异"}</span>
      </div>
      <div className="max-h-48 overflow-auto font-mono text-[11px] leading-[1.55]">
        {lines.map((line, idx) => (
          <div
            key={`${idx}-${line.kind}`}
            className={cn(
              "whitespace-pre-wrap break-words px-2.5 py-0.5",
              line.kind === "remove" && "bg-danger-soft text-destructive",
              line.kind === "add" && "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
              line.kind === "same" && "text-charcoal"
            )}
          >
            <span className="mr-2 inline-block w-3 select-none opacity-65">
              {line.kind === "remove" ? "-" : line.kind === "add" ? "+" : " "}
            </span>
            {line.text || " "}
          </div>
        ))}
      </div>
    </div>
  );
}
