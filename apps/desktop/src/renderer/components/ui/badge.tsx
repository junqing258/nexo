import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium leading-[1.3] transition-colors",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-transparent bg-soft-cloud text-charcoal",
        outline: "border-hairline bg-canvas text-graphite",
        destructive: "border-danger-border bg-danger-soft text-destructive",
        success: "border-transparent bg-soft-cloud text-ink",
        new: "border-transparent bg-primary text-primary-foreground",
        warning: "border-transparent bg-warning-soft text-ink",
        info: "border-transparent bg-soft-cloud text-charcoal",
        code: "rounded-[4px] border-transparent bg-soft-cloud px-1.5 py-0.5 font-mono text-charcoal",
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
