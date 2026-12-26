import type { RecapCard } from "./recap";

const [WIDTH, HEIGHT, EDGE] = [1080, 1350, 96];
const INK = "#14131a";

function lines(paint: CanvasRenderingContext2D, text: string, width: number): string[] {
  const made: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    let rest = word;
    const next = line ? `${line} ${rest}` : rest;
    if (paint.measureText(next).width <= width) { line = next; continue; }
    if (line) made.push(line);
    // One word wider than the card is cut across lines.
    while (paint.measureText(rest).width > width) {
      let end = rest.length - 1;
      while (end > 1 && paint.measureText(rest.slice(0, end)).width > width) end -= 1;
      made.push(rest.slice(0, end));
      rest = rest.slice(end);
    }
    line = rest;
  }
  if (line) made.push(line);
  return made;
}

/** Drawn on this phone. Nothing is uploaded, and the amount is left out unless asked for. */
export async function recapImage(card: RecapCard, color: string, footer: string, withAmount: boolean): Promise<File> {
  await Promise.all([document.fonts.load("800 100px Unbounded"), document.fonts.load("600 44px Onest")]).catch(() => undefined);
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [WIDTH, HEIGHT];
  const paint = canvas.getContext("2d")!;
  paint.fillStyle = color;
  paint.fillRect(0, 0, WIDTH, HEIGHT);
  paint.fillStyle = "#ffffff";
  paint.beginPath();
  paint.arc(WIDTH - 190, 230, 110, 0, Math.PI * 2);
  paint.fill();
  paint.fillStyle = INK;
  paint.textBaseline = "top";

  paint.font = "600 48px Onest, sans-serif";
  paint.fillText(card.label, EDGE, 520);
  let size = 124;
  let big: string[];
  do {
    size -= 8;
    paint.font = `800 ${size}px Unbounded, sans-serif`;
    big = lines(paint, card.big, WIDTH - EDGE * 2);
  } while (big.length * size * 1.12 > 330 && size > 44);
  let y = 610;
  for (const line of big) { paint.fillText(line, EDGE, y); y += size * 1.12; }
  y += 36;
  paint.font = "600 44px Onest, sans-serif";
  for (const text of [card.detail, withAmount ? card.amount : undefined]) {
    if (!text) continue;
    for (const line of lines(paint, text, WIDTH - EDGE * 2).slice(0, 3)) { paint.fillText(line, EDGE, y); y += 58; }
    y += 14;
  }
  paint.font = "600 36px Onest, sans-serif";
  paint.fillText(lines(paint, footer, WIDTH - EDGE * 2)[0] ?? "", EDGE, HEIGHT - 120);

  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
  if (!blob) throw new Error("This phone could not draw the card.");
  return new File([blob], `recap-${card.id}.png`, { type: "image/png" });
}

/** The phone's own share sheet, or a download where there is none. */
export async function shareImage(file: File): Promise<void> {
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
    } catch (error) {
      if ((error as Error).name !== "AbortError") throw error;
    }
    return;
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
