import React from "react";

export interface NexoLogoProps extends React.SVGProps<SVGSVGElement> {
  /**
   * - `mark`: Transparent-background 3-polygon flat N (ideal for titlebars and inline usage)
   * - `icon`: Dark squircle app icon container + flat N
   * - `mono`: Single-color template mark inheriting `currentColor`
   */
  variant?: "mark" | "icon" | "mono";
}

export function NexoLogo({ variant = "mark", ...props }: NexoLogoProps) {
  if (variant === "icon") {
    return (
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" fill="none" aria-label="Nexo" {...props}>
        <rect x="16" y="16" width="480" height="480" rx="112" fill="#18181B" />
        <polygon points="122,150 156,116 186,116 186,396 156,396 122,362" fill="#F59E0B" />
        <polygon points="326,116 356,116 390,150 390,362 356,396 326,396" fill="#10B981" />
        <polygon points="142,116 224,116 370,396 288,396" fill="#18181B" />
        <polygon points="156,116 210,116 356,396 302,396" fill="#FAFAFA" />
      </svg>
    );
  }

  if (variant === "mono") {
    return (
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 280" fill="none" aria-label="Nexo" {...props}>
        <polygon points="6,34 30.8,9.2 70,84.4 70,280 40,280 6,246" fill="currentColor" opacity="0.65" />
        <polygon points="40,0 94,0 240,280 186,280" fill="currentColor" />
        <polygon points="210,0 240,0 274,34 274,246 249.2,270.8 210,195.6" fill="currentColor" opacity="0.65" />
      </svg>
    );
  }

  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 280" fill="none" aria-label="Nexo" {...props}>
      <polygon points="6,34 30.8,9.2 70,84.4 70,280 40,280 6,246" fill="#F59E0B" />
      <polygon points="40,0 94,0 240,280 186,280" fill="currentColor" />
      <polygon points="210,0 240,0 274,34 274,246 249.2,270.8 210,195.6" fill="#10B981" />
    </svg>
  );
}
