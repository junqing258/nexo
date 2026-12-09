import type { NexoDesktopApi } from "@nexo/shared";

declare global {
  interface Window {
    nexo: NexoDesktopApi;
  }
}

export {};
