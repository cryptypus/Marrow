export const BROWSER_VIEWPORTS = {
  desktop: { label: "Desktop", size: undefined },
  phone: { label: "Phone", size: { width: 390, height: 844 } },
  tablet: { label: "Tablet", size: { width: 768, height: 1024 } },
} as const;

export type BrowserViewport = keyof typeof BROWSER_VIEWPORTS;

export function isBrowserViewport(value: unknown): value is BrowserViewport {
  return typeof value === "string" && Object.hasOwn(BROWSER_VIEWPORTS, value);
}
