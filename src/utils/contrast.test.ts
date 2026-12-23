import { expect, it } from "vitest";
import { AVATAR_COLORS } from "../seed";
import { readableTextColor } from "./contrast";

const luminance = (hex: string) => [1, 3, 5].reduce((sum, start, index) => {
  const value = parseInt(hex.slice(start, start + 2), 16) / 255;
  return sum + [0.2126, 0.7152, 0.0722][index] * (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
}, 0);

it.each(AVATAR_COLORS)("keeps initials readable on %s", (background) => {
  const [low, high] = [luminance(background), luminance(readableTextColor(background)!)].sort((a, b) => a - b);
  expect((high + 0.05) / (low + 0.05)).toBeGreaterThanOrEqual(4.5);
});
