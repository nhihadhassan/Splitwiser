/** White or near-black, whichever reads better on a `#rrggbb` background. */
export function readableTextColor(background: string): string | undefined {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(background);
  if (!match) return undefined;
  const [r, g, b] = match.slice(1).map((hex) => {
    const value = parseInt(hex, 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const nearBlack = 0.0056; // #111111
  return 1.05 / (luminance + 0.05) >= (luminance + 0.05) / (nearBlack + 0.05) ? "#ffffff" : "#111111";
}
