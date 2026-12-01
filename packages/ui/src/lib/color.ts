/** Colour maths for the colour picker. Everything is plain sRGB hex ("#rrggbb"). */

export type Rgb = { r: number; g: number; b: number }
/** h 0-360, s and v 0-1. */
export type Hsv = { h: number; s: number; v: number }

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/** "#abc", "ABC" and "#aabbcc" all become "#aabbcc"; anything else is null. */
export function normalizeHex(input: string): string | null {
  const raw = input.trim().replace(/^#/, "").toLowerCase()
  if (/^[0-9a-f]{3}$/.test(raw)) {
    return `#${raw
      .split("")
      .map((char) => char + char)
      .join("")}`
  }
  if (/^[0-9a-f]{6}$/.test(raw)) return `#${raw}`
  return null
}

export function hexToRgb(hex: string): Rgb {
  const normal = normalizeHex(hex) ?? "#000000"
  return {
    r: parseInt(normal.slice(1, 3), 16),
    g: parseInt(normal.slice(3, 5), 16),
    b: parseInt(normal.slice(5, 7), 16),
  }
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const part = (value: number) => Math.round(clamp(value, 0, 255)).toString(16).padStart(2, "0")
  return `#${part(r)}${part(g)}${part(b)}`
}

export function rgbToHsv({ r, g, b }: Rgb): Hsv {
  const red = r / 255
  const green = g / 255
  const blue = b / 255
  const max = Math.max(red, green, blue)
  const delta = max - Math.min(red, green, blue)
  let h = 0
  if (delta !== 0) {
    if (max === red) h = ((green - blue) / delta) % 6
    else if (max === green) h = (blue - red) / delta + 2
    else h = (red - green) / delta + 4
    h *= 60
    if (h < 0) h += 360
  }
  return { h, s: max === 0 ? 0 : delta / max, v: max }
}

export function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const hue = ((h % 360) + 360) % 360
  const chroma = v * s
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = v - chroma
  const sector = Math.floor(hue / 60)
  const [r, g, b] =
    sector === 0
      ? [chroma, x, 0]
      : sector === 1
        ? [x, chroma, 0]
        : sector === 2
          ? [0, chroma, x]
          : sector === 3
            ? [0, x, chroma]
            : sector === 4
              ? [x, 0, chroma]
              : [chroma, 0, x]
  return { r: ((r ?? 0) + m) * 255, g: ((g ?? 0) + m) * 255, b: ((b ?? 0) + m) * 255 }
}

export const hexToHsv = (hex: string): Hsv => rgbToHsv(hexToRgb(hex))
export const hsvToHex = (hsv: Hsv): string => rgbToHex(hsvToRgb(hsv))

/** WCAG relative luminance. */
export function luminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex)
  const channel = (value: number) => {
    const c = value / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

/** WCAG contrast ratio, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const x = luminance(a)
  const y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/**
 * White or near-black, whichever reads better on this colour. For icons and glyphs (which need
 * only 3:1) pass `whiteFrom = 3` to keep white on saturated mid-tones instead of flipping to
 * black the moment black is a little stronger.
 */
export function readableOn(hex: string, whiteFrom?: number): "#ffffff" | "#0b0b0b" {
  const onWhite = contrastRatio(hex, "#ffffff")
  if (whiteFrom !== undefined && onWhite >= whiteFrom) return "#ffffff"
  return onWhite >= contrastRatio(hex, "#0b0b0b") ? "#ffffff" : "#0b0b0b"
}

/** Plain-language verdict for a colour on a background. */
export function describeContrast(ratio: number): { ok: boolean; label: string } {
  if (ratio >= 7) return { ok: true, label: "Passes AAA for text" }
  if (ratio >= 4.5) return { ok: true, label: "Passes AA for text" }
  if (ratio >= 3) return { ok: false, label: "Large text and icons only" }
  return { ok: false, label: "Too low for text or icons" }
}
