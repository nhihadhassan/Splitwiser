import { isReaderSaved, loadReader, type ReaderLanguage } from "./receiptReader";
import { parseMoney } from "./utils/money";

export interface ParsedReceipt {
  merchant: string;
  totalCents: number | null;
  date: string | null;
  totalCandidates: Array<{ cents: number; line: string; score: number }>;
  subtotalCents: number | null;
  charges: Array<{ kind: "tax" | "tip" | "discount" | "fee"; cents: number; line: string }>;
  lineItems: Array<{ description: string; cents: number }>;
  /** What the items, or the subtotal, come to with service, tax and discounts. null when nothing was found to add up. */
  sumCents: number | null;
  /** Set when the receipt itself shows it is Brazilian. */
  currency: "BRL" | null;
}

const EXCLUDED_TOTAL_LINE = /\b(sub\s*total|tax|tip|gratuity|change|cash|visa|mastercard|amex|debit|credit|payment|tender|balance due)\b/i;
const TOTAL_WORD = /\b(grand\s+total|amount\s+due|total|valor\s+a\s+pagar)\b/i;
// Grouped thousands come first so "1.242,89" is not read from its last group.
const AMOUNT = String.raw`-?(?:[1-9]\d{0,2}(?:\.\d{3})+,\d{2}|[1-9]\d{0,2}(?:,\d{3})+\.\d{2}|\d{1,5}[,.]\d{2})(?!\d)`;
const MONEY = new RegExp(String.raw`(?:R\$\s*|\$|cad\s*)?(${AMOUNT})`, "gi");
const HAS_MONEY = new RegExp(String.raw`(?:R\$\s*|\$|cad\s*)?${AMOUNT}`, "i");
const EXCLUDED_ITEM_LINE = /\b(tender|card|change|cash|visa|mastercard|amex|debit|credit|payment|approved|auth|balance)\b/i;
const CHARGE_KIND = /\b(tax|hst|gst|tip|gratuity|discount|coupon|fee|service)\b/i;

const PORTUGUESE_SIGNS = /\bCNPJ\b|\bNFC-?e\b|(?<![A-Za-z])R\$|\bCUPOM\s+FISCAL\b|\bTROCO\b/i;
/** Change, tendered cash and card lines: never a total or an item. */
const PT_PAYMENT_LINE = /\b(troco|dinheiro|(valor|total)\s+(pago|recebido)|cart[aã]o|d[eé]bito|cr[eé]dito|pagamento|pix)\b/i;
const PT_CHARGE = /\b(servi[cç]os?|taxa|gorjeta|descontos?)\b/i;
const PT_TOTAL_WITH_CHARGE = /\btotal\s+(com\b|c\/)/i;
/** Tax already inside the prices, printed for information. */
const PT_INFO_LINE = /\btributos\b/i;

function amountFrom(token: string): number {
  const sign = token.startsWith("-") ? -1 : 1;
  return sign * parseMoney(token.replace("-", ""));
}

/** The last amount on a line: earlier ones are unit prices, as in "2 x 32,00 64,00". */
function centsFromLine(line: string): number | null {
  const last = [...line.matchAll(MONEY)].pop();
  return last ? amountFrom(last[1]) : null;
}

/** "2 x", "0,350 KG x" or "3 UN" on its own, without the name of anything. */
const QUANTITY = /(?:^|\s)\d+(?:[.,]\d+)?\s*(?:(?:un|und|kg|g|lt|l|ml|p[cç])\b\.?\s*)?[x*](?=\s|$)|(?:^|\s)[x*]\s*\d+(?:[.,]\d+)?(?=\s|$)|(?:^|\s)\d+(?:[.,]\d+)?\s*(?:un|und|kg|p[cç])\b\.?/gi;
/** Item numbers and barcodes printed before a name. */
const ITEM_CODE = /^(?:\d{3,}\s+)+(?=\S*[A-Za-zÀ-ÿ])/;
const nameOf = (line: string) => line.replace(MONEY, " ").replace(QUANTITY, " ").replace(/\s+/g, " ").trim().replace(ITEM_CODE, "");
const hasName = (text: string) => /[A-Za-zÀ-ÿ]{2}/.test(text);

function formatDate(year: string, month: string, day: string): string {
  return `${year.length === 2 ? `20${year}` : year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function parseDate(text: string, dayFirst: boolean): string | null {
  const iso = text.match(/\b(20\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b/);
  if (iso) return formatDate(iso[1], iso[2], iso[3]);
  const monthThenDay = text.match(/\b(0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])[-/.](20\d{2}|\d{2})\b/);
  const dayThenMonth = text.match(/\b(0?[1-9]|[12]\d|3[01])[-/.](0?[1-9]|1[0-2])[-/.](20\d{2}|\d{2})\b/);
  // The preferred order wins; the other one applies only when it is the sole fit.
  if (dayThenMonth && (dayFirst || !monthThenDay)) return formatDate(dayThenMonth[3], dayThenMonth[2], dayThenMonth[1]);
  return monthThenDay ? formatDate(monthThenDay[3], monthThenDay[1], monthThenDay[2]) : null;
}

function merchantFrom(lines: string[]): string {
  const ignored = /\b(receipt|invoice|welcome|thank|tel|phone|www\.|https?|hst|gst|order|table|server|date|time|cnpj|cupom|nfc-?e)\b/i;
  const candidate = lines.slice(0, 8).find((line) =>
    line.length >= 3 && line.length <= 60 && /[A-Za-z]{3}/.test(line) && !ignored.test(line) && !HAS_MONEY.test(line),
  );
  return candidate?.replace(/[^\p{L}\p{N}&' .-]/gu, "").replace(/\s+/g, " ").trim() ?? "";
}

export function parseReceiptText(rawText: string): ParsedReceipt {
  const lines = rawText.split(/\r?\n/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const portuguese = PORTUGUESE_SIGNS.test(rawText);
  // Brazilian receipts print rates such as "10,00%" that must not be read as money.
  const amounts = portuguese ? lines.map((line) => line.replace(/\d+(?:[.,]\d+)?\s*%/g, "%")) : lines;
  const isPtCharge = (line: string) => PT_CHARGE.test(line) && !PT_TOTAL_WITH_CHARGE.test(line);
  const isPtExcluded = (line: string) => PT_PAYMENT_LINE.test(line) || PT_INFO_LINE.test(line);
  const subtotalWord = portuguese ? /sub[\s-]*total/i : /sub\s*total/i;

  const totalCandidates: ParsedReceipt["totalCandidates"] = [];
  lines.forEach((line, index) => {
    if (EXCLUDED_TOTAL_LINE.test(line) || subtotalWord.test(line) || isPtCharge(line) || isPtExcluded(line)) return;
    for (const match of amounts[index].matchAll(MONEY)) {
      const cents = amountFrom(match[1]);
      if (!(cents > 0)) continue;
      const score = (TOTAL_WORD.test(line) ? 100 : 0) + (line.includes("$") ? 8 : 0) + Math.round((index / Math.max(lines.length, 1)) * 20) + Math.min(cents / 10_000, 15);
      totalCandidates.push({ cents, line, score });
    }
  });
  const charges = lines.flatMap((line, index) => {
    const cents = centsFromLine(amounts[index]);
    if (cents == null || isPtExcluded(line) || !(CHARGE_KIND.test(line) || isPtCharge(line))) return [];
    const kind: "tax" | "tip" | "discount" | "fee" = /discount|coupon|desconto/i.test(line) ? "discount" : /tip|gratuity|gorjeta/i.test(line) ? "tip" : /fee|service|servi[cç]o|taxa/i.test(line) ? "fee" : "tax";
    return [{ kind, cents: kind === "discount" ? -Math.abs(cents) : cents, line }];
  });
  const lineItems = lines.flatMap((line, index) => {
    const cents = centsFromLine(amounts[index]);
    if (cents == null || EXCLUDED_ITEM_LINE.test(line) || CHARGE_KIND.test(line) || TOTAL_WORD.test(line) || subtotalWord.test(line) || isPtCharge(line) || isPtExcluded(line)) return [];
    // Brazilian receipts often print the name on one line and "2 UN x 16,00 32,00" on the next.
    const previous = index > 0 && !HAS_MONEY.test(amounts[index - 1]) ? nameOf(amounts[index - 1]) : "";
    const description = [nameOf(amounts[index]), previous].find(hasName);
    return description ? [{ description, cents }] : [];
  });
  const subtotalIndex = lines.findIndex((line) => subtotalWord.test(line));
  const subtotalCents = subtotalIndex >= 0 ? centsFromLine(amounts[subtotalIndex]) : null;
  const extras = charges.reduce((sum, charge) => sum + charge.cents, 0);
  const sums = [lineItems.length ? lineItems.reduce((sum, item) => sum + item.cents, 0) : null, subtotalCents]
    .flatMap((base) => (base === null ? [] : [base + extras]));
  // An amount labelled as the total that also adds up beats one that does not.
  for (const candidate of totalCandidates) if (TOTAL_WORD.test(candidate.line) && sums.includes(candidate.cents)) candidate.score += 50;
  totalCandidates.sort((a, b) => b.score - a.score || b.cents - a.cents);
  const totalCents = totalCandidates[0]?.cents ?? null;
  return {
    merchant: merchantFrom(lines),
    totalCents,
    date: parseDate(rawText, portuguese),
    totalCandidates: totalCandidates.slice(0, 5),
    subtotalCents,
    charges,
    lineItems,
    sumCents: sums.find((sum) => sum === totalCents) ?? sums[0] ?? null,
    currency: portuguese ? "BRL" : null,
  };
}

export async function prepareReceiptImage(file: File): Promise<{ blob: Blob; width: number; height: number }> {
  if (!file.type.startsWith("image/")) throw new Error("Choose a receipt image.");
  const source = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(source.width, source.height));
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("This browser cannot process receipt images.");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.filter = "grayscale(1) contrast(1.22)";
  context.drawImage(source, 0, 0, width, height);
  source.close();

  const encode = (type: string, quality: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  // Safari cannot write WebP and hands back a much larger PNG instead.
  const type = (await encode("image/webp", 0.86))?.type === "image/webp" ? "image/webp" : "image/jpeg";
  for (let quality = 0.86; quality >= 0.25; quality -= 0.1) {
    const blob = await encode(type, quality);
    if (blob && blob.size <= 1_000_000) return { blob, width, height };
  }
  throw new Error("Receipt image could not be reduced below 1 MB.");
}

async function readText(blob: Blob, language: ReaderLanguage, onProgress?: (progress: number) => void): Promise<string> {
  const [{ createWorker }, files] = await Promise.all([import("tesseract.js"), loadReader(language)]);
  const urls = [files.worker, files.core, files.language].map((file) => URL.createObjectURL(file));
  const [workerPath, core, model] = urls;
  try {
    const worker = await createWorker(language, 1, {
      workerPath,
      workerBlobURL: false,
      // The library checks how these addresses end or adds a file name to them.
      // After "#" that changes nothing, so it still opens the stored file.
      corePath: `${core}#.js`,
      langPath: `${model}#`,
      // `receiptReader` keeps the files already.
      cacheMethod: "none",
      logger: (message) => {
        if (message.status === "recognizing text" && typeof message.progress === "number") onProgress?.(message.progress);
      },
    });
    try {
      return (await worker.recognize(blob)).data.text;
    } finally {
      await worker.terminate();
    }
  } finally {
    urls.forEach((url) => URL.revokeObjectURL(url));
  }
}

export async function scanReceipt(blob: Blob, preferred: ReaderLanguage, onProgress?: (progress: number) => void): Promise<ParsedReceipt> {
  // Without internet, either language reads the numbers better than nothing.
  const other = preferred === "por" ? "eng" : "por";
  const language = !navigator.onLine && !(await isReaderSaved([preferred])) && await isReaderSaved([other]) ? other : preferred;
  const parsed = parseReceiptText(await readText(blob, language, onProgress));
  if (language === "por" || !parsed.currency) return parsed;
  // A Brazilian receipt read with the English model: read it again properly if that is possible.
  return readText(blob, "por", onProgress).then(parseReceiptText, () => parsed);
}
