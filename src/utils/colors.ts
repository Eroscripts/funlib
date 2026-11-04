export type OklchColor = readonly [l: number, c: number, h: number, a?: number];
export type RgbColor = [r: number, g: number, b: number];

// Convert OKLCH → OKLab → linear sRGB → clamped 8-bit sRGB.
export function oklch2rgb([l, c, h]: OklchColor): RgbColor {
  const angle = (Number.isNaN(h) || h < 0 ? 0 : h) * (Math.PI / 180);
  const a = c * Math.cos(angle);
  const b = c * Math.sin(angle);
  const L = (l + 0.3963377773761749 * a + 0.2158037573099136 * b) ** 3;
  const M = (l - 0.1055613458156586 * a - 0.0638541728258133 * b) ** 3;
  const S = (l - 0.0894841775298119 * a - 1.2914855480194092 * b) ** 3;
  function channel(value: number) {
    const encoded =
      Math.abs(value) > 0.0031308
        ? Math.sign(value) * (1.055 * Math.abs(value) ** (1 / 2.4) - 0.055)
        : 12.92 * value;
    return Math.min(255, Math.max(0, Math.round(255 * encoded)));
  }
  return [
    channel(
      4.076741636075958 * L - 3.307711539258063 * M + 0.2309699031821043 * S,
    ),
    channel(
      -1.2684379732850315 * L + 2.609757349287688 * M - 0.341319376002657 * S,
    ),
    channel(
      -0.0041960761386756 * L - 0.7034186179359362 * M + 1.7076146940746117 * S,
    ),
  ];
}

export function oklch2hex(color: OklchColor): `#${string}` {
  return `#${oklch2rgb(color)
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}
