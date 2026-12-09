import * as React from "react";
import { cn } from "@/lib/utils";

/* Crisp macOS-style input with subtle 10px corners and emerald focus halo */
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type, ...props }, ref) => (
    <input
      type={type}
      ref={ref}
      className={cn(
        "flex h-9.5 w-full rounded-[10px] border border-input bg-surface-input px-3.5 py-2 text-[13px] text-ink placeholder:text-mute transition-all duration-150 focus-visible:border-brand/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    />
  )
);
Input.displayName = "Input";

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      "flex min-h-[44px] w-full rounded-[12px] border border-input bg-surface-input px-3.5 py-2.5 text-[14px] leading-[1.55] tracking-[-0.005em] text-ink placeholder:text-mute transition-all duration-150 focus-visible:border-brand/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50 resize-none",
      className
    )}
    {...props}
  />
));
Textarea.displayName = "Textarea";
