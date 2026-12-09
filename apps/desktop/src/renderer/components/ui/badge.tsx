import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-medium leading-none transition-colors",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        // OpenAI category-chip: soft-cloud pill, pure ink text
        secondary: "border-transparent bg-soft-cloud text-ink",
        // OpenAI hairline quiet tag
        outline: "border-hairline bg-canvas text-graphite",
        // Quiet editorial semantic badges (monochrome-first, never neon)
        destructive: "border-destructive/25 bg-destructive/10 text-destructive",
        success: "border-hairline bg-soft-cloud text-ink",
        new: "border-transparent bg-primary text-primary-foreground",
        warning: "border-hairline bg-soft-cloud text-charcoal",
        info: "border-transparent bg-soft-cloud text-charcoal",
        // OpenAI rounded.xs (4px) compact inline tag inside dense rows
        code: "rounded-[4px] border-transparent bg-soft-cloud px-1.5 py-0.5 text-charcoal",
      },
    },
    defaultVariants: {
      variant: "secondary",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}
