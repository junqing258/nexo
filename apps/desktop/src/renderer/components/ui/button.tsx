import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full text-[13px] font-medium leading-none transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 disabled:pointer-events-none disabled:opacity-45 cursor-pointer",
  {
    variants: {
      variant: {
        // Primary charcoal-ink pill CTA
        default:
          "bg-primary text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08)] hover:opacity-90 active:opacity-80",
        // Signature emerald brand CTA
        brand:
          "bg-brand text-brand-foreground shadow-[0_1px_2px_rgba(30,158,114,0.2)] hover:opacity-92 active:opacity-82",
        // Soft-coral destructive pill for critical reject/delete confirmations
        destructive:
          "bg-destructive text-destructive-foreground hover:opacity-90 active:opacity-80",
        // Quiet studio neutral pill
        secondary:
          "bg-soft-cloud text-ink hover:bg-surface-pill",
        // Crisp elevated white pill with whisper-thin hairline border
        outline:
          "border border-hairline bg-card text-ink shadow-[0_1px_2px_rgba(0,0,0,0.02)] hover:bg-soft-cloud",
        // Minimal macOS-style ghost button
        ghost:
          "bg-transparent text-graphite hover:bg-soft-cloud hover:text-ink",
        link: "rounded-none bg-transparent px-0 text-brand underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-4.5 py-2 text-[13px]",
        sm: "h-8 px-3.5 text-xs",
        lg: "h-10 px-5 text-[13px]",
        icon: "h-8 w-8 p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />;
  }
);
Button.displayName = "Button";
