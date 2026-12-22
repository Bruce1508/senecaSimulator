import type { Locator } from "@playwright/test";

/**
 * The WCAG contrast ratio of a text element's colour against what is behind it: its backgrounds composited up to the
 * first opaque one, or, for a panel fixed over the canvas, over black, the worst case for dark text on a light panel.
 */
export function contrast(text: Locator): Promise<number> {
  return text.evaluate((element) => {
    const rgba = (css: string) => {
      const [r = 0, g = 0, b = 0, a = 1] = (css.match(/[\d.]+/g) ?? []).map(Number);
      return [r, g, b, a] as const;
    };
    const layers: (readonly [number, number, number, number])[] = [];
    for (let node: Element | null = element; node !== null; node = node.parentElement) {
      const style = getComputedStyle(node);
      const background = rgba(style.backgroundColor);
      if (background[3] > 0) layers.push(background);
      if (background[3] >= 1 || style.position === "fixed") break;
    }
    const behind = layers.reduceRight<[number, number, number]>(
      (under, [r, g, b, a]) => [
        r * a + under[0] * (1 - a),
        g * a + under[1] * (1 - a),
        b * a + under[2] * (1 - a),
      ],
      [0, 0, 0],
    );
    const luminance = (rgb: readonly number[]) => {
      const [r = 0, g = 0, b = 0] = rgb.map((v) => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [hi, lo] = [luminance(rgba(getComputedStyle(element).color)), luminance(behind)].sort(
      (a, b) => b - a,
    );
    return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
  });
}

/** WCAG 2.2 AA for normal text. */
export const AA = 4.5;

/** The key that moves focus to the next control: macOS WebKit, like Safari, skips buttons on a plain Tab. */
export const tabKey = (browserName: string) =>
  browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
