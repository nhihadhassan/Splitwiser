import type { CurrencyCode, Person } from "../types";
import { parseMoney } from "./money";
import { foldText } from "./text";

/** What one typed line says about a cost. Nothing here is saved before the person has seen it. */
export interface QuickLine {
  description: string;
  /** Exactly as typed, "240" or "1.234,56"; empty when no amount was found. */
  amountText: string;
  /** Only when the line names one. */
  currency?: CurrencyCode;
  /** "with Sam": only these people. */
  only?: string[];
  /** "not Sam": everyone but these people. */
  except: string[];
  payerId?: string;
  yesterday: boolean;
  /** Words where a name was expected but no single person fits. */
  unsure: string[];
}

export interface QuickLineContext {
  people: Array<Pick<Person, "id" | "name">>;
  me: string;
  /** What a bare "$" means. */
  home: CurrencyCode;
}

interface Word {
  text: string;
  /** Lower case, without accents or the punctuation around it. */
  key: string;
  /** Followed by a comma, so what comes next is a separate thought. */
  ends: boolean;
  used: boolean;
}

const LEAVE_OUT = new Set(["not", "without", "except", "minus", "sem", "menos", "exceto"]);
const ONLY = new Set(["with", "only", "just", "between", "com", "so", "apenas", "entre"]);
/** These say "me too": "with Sam" from Alex is Alex and Sam. */
const ALONGSIDE = new Set(["with", "com"]);
const EVERYONE = new Set(["everyone", "everybody", "all", "todos"]);
const AND = new Set(["and", "e", "ou", "or", "nor", "&", "+"]);
const PAID = new Set(["paid", "pagou", "paguei", "pago"]);
const PAID_BY = new Set(["by", "por"]);
const ME = new Set(["me", "i", "myself", "eu", "mim"]);
const YESTERDAY = new Set(["yesterday", "ontem"]);
/** "for 4", "gate 12": a number after one of these is rarely the price. */
const COUNTED = new Set(["for", "para", "of", "de", "gate", "room", "quarto", "table", "mesa", "day", "dia", "line", "linha", "no", "number", "bus", "onibus"]);

const SIGNS: Record<string, CurrencyCode> = { "r$": "BRL", "us$": "USD", "ca$": "CAD", "c$": "CAD", "€": "EUR", "£": "GBP" };
const NAMES: Record<string, CurrencyCode> = {
  brl: "BRL", real: "BRL", reais: "BRL", cad: "CAD", usd: "USD", eur: "EUR", euro: "EUR", euros: "EUR",
  gbp: "GBP", pounds: "GBP", mxn: "MXN", ars: "ARS", soles: "PEN",
};
/** Also ordinary words, so they only count in capitals. */
const SHOUTED = new Set<CurrencyCode>(["PEN", "COP"]);
const DOLLARS = new Set(["$", "dollar", "dollars", "bucks", "dolar", "dolares"]);

function readWords(line: string): Word[] {
  return (line.match(/\S+/g) ?? []).map((text) => ({
    text,
    key: foldText(text).replace(/^[("'“‘]+/, "").replace(/[)"'”’,;:.!?]+$/, ""),
    ends: /[,;]$/.test(text),
    used: false,
  }));
}

function currencyOf(word: string, home: CurrencyCode): CurrencyCode | undefined {
  const key = foldText(word);
  if (DOLLARS.has(key)) return home === "CAD" || home === "USD" ? home : "USD";
  if (SHOUTED.has(word)) return word;
  return SIGNS[key] ?? NAMES[key];
}

/** The people whose name starts at `index`: "Sam", or "Sam H" when two are called Sam. */
function nameAt(words: Word[], index: number, { people, me }: QuickLineContext): { ids: string[]; length: number } {
  if (ME.has(words[index]?.key ?? "")) return { ids: [me], length: 1 };
  let best = { ids: [] as string[], length: 0 };
  for (const person of people) {
    const parts = foldText(person.name).split(/\s+/).filter(Boolean);
    if (!parts.length || words[index]?.key !== parts[0]) continue;
    let length = 1;
    // A comma ends a name, so "Sam, Hana" is two people.
    while (length < parts.length && !words[index + length - 1].ends && words[index + length]?.key && parts[length].startsWith(words[index + length].key)
      && !AND.has(words[index + length].key)) length += 1;
    if (length > best.length) best = { ids: [person.id], length };
    else if (length === best.length) best.ids.push(person.id);
  }
  return best;
}

/** Marks "Sam, Jules and Ana" from `index` as read. */
function readNames(words: Word[], index: number, context: QuickLineContext, unsure: string[]): string[] {
  const found: string[] = [];
  for (let at = index; at < words.length;) {
    const { ids, length } = nameAt(words, at, context);
    if (!length) break;
    if (ids.length === 1) found.push(ids[0]);
    else unsure.push(words[at].text.replace(/[,;.]+$/, ""));
    for (let used = index; used < at + length; used += 1) words[used].used = true;
    const separated = words[at + length - 1].ends;
    at += length;
    if (AND.has(words[at]?.key ?? "")) at += 1;
    else if (!separated) break;
  }
  return found;
}

function readAmount(words: Word[], home: CurrencyCode): Pick<QuickLine, "amountText" | "currency"> {
  let best: { score: number; index: number; amountText: string; currency?: CurrencyCode; also?: number } | undefined;
  words.forEach((word, index) => {
    if (word.used) return;
    const match = /^\(?(\D{0,3}?)(\d[\d.,]*)(\D{0,7})$/.exec(word.text.replace(/[)!?;:.,]+$/, ""));
    if (!match) return;
    const [, before, digits, after] = match;
    const amountText = digits.replace(/[.,]+$/, "");
    if (!(parseMoney(amountText) > 0)) return;
    let currency = currencyOf(before || after, home);
    if ((before || after) && (!currency || (before && after && currencyOf(after, home) !== currency))) return;
    let also: number | undefined;
    const next = words[index + 1];
    if (!currency) {
      const sign = words[index - 1];
      const signed = sign && !sign.used && /\$$|^[€£]$/.test(sign.key) ? currencyOf(sign.key, home) : undefined;
      const named = next && !next.used && !word.ends ? currencyOf(next.text.replace(/[,;.!?]+$/, ""), home) : undefined;
      currency = signed ?? named;
      also = signed ? index - 1 : named ? index + 1 : undefined;
    }
    // "2 beers 30", "Lunch 60 for 4", "Dinner 240, 2 beers": prefer the number that looks like a price.
    const counts = COUNTED.has(words[index - 1]?.key ?? "");
    const describes = Boolean(next && !next.used && !word.ends && !/^\W*\d/.test(next.text) && !COUNTED.has(next.key));
    const score = currency ? 4 : /[.,]\d{1,2}$/.test(amountText) ? 3 : counts ? 0 : describes ? 1 : 2;
    if (!best || score >= best.score) best = { score, index, amountText, currency, also };
  });
  if (!best) return { amountText: "" };
  words[best.index].used = true;
  if (best.also !== undefined) words[best.also].used = true;
  return { amountText: best.amountText, currency: best.currency };
}

/** Reads "Dinner 240, not Sam". Plain rules, so it works without internet and always reads a line the same way. */
export function readQuickLine(line: string, context: QuickLineContext): QuickLine {
  const words = readWords(line);
  const unsure: string[] = [];
  const except: string[] = [];
  let only: string[] | undefined;
  let payerId: string | undefined;
  let yesterday = false;

  words.forEach((word, index) => {
    if (word.used) return;
    if (YESTERDAY.has(word.key)) {
      word.used = yesterday = true;
      return;
    }
    if (PAID.has(word.key) && PAID_BY.has(words[index + 1]?.key ?? "")) {
      const [payer] = readNames(words, index + 2, context, unsure);
      if (words[index + 2]?.used) word.used = words[index + 1].used = true;
      payerId = payer ?? payerId;
      return;
    }
    // "I paid", "Sam paid", and a line that starts with "Paid".
    const { ids, length } = nameAt(words, index, context);
    if (length && PAID.has(words[index + length]?.key ?? "") && !PAID_BY.has(words[index + length + 1]?.key ?? "")) {
      for (let used = index; used <= index + length; used += 1) words[used].used = true;
      if (ids.length === 1) payerId = ids[0];
      else unsure.push(word.text);
      return;
    }
    if (index === 0 && PAID.has(word.key)) {
      word.used = true;
      payerId = context.me;
      return;
    }
    const everyoneBut = word.key === "but" && EVERYONE.has(words[index - 1]?.key ?? "");
    const leavesOut = LEAVE_OUT.has(word.key) || everyoneBut;
    if (!leavesOut && !ONLY.has(word.key)) return;
    let from = index + 1;
    if (words[from] && EVERYONE.has(words[from].key) && !leavesOut) {
      if (words[from + 1]?.key !== "but") word.used = words[from].used = true;
      else word.used = true;
      return;
    }
    // "just with Sam", "only for Sam", "except for Sam"
    while (words[from] && (ALONGSIDE.has(words[from].key) || words[from].key === "for")) from += 1;
    const before = unsure.length;
    const names = readNames(words, from, context, unsure);
    if (words[from]?.used) {
      for (let used = index; used < from; used += 1) words[used].used = true;
      if (everyoneBut) words[index - 1].used = true;
      if (leavesOut) except.push(...names);
      else if (names.length || unsure.length === before) {
        const mine = ALONGSIDE.has(word.key) || ALONGSIDE.has(words[index + 1]?.key ?? "");
        only = [...(only ?? []), ...(mine ? [context.me] : []), ...names];
      }
      return;
    }
    const expected = words[from];
    // Still being typed: "not Sa" may yet become Sam. And "without ice" is not about a person.
    const typing = from === words.length - 1 && context.people.some(({ name }) => foldText(name).startsWith(expected.key));
    const aboutPerson = !["without", "sem"].includes(word.key) || /^\p{Lu}/u.test(expected?.text ?? "");
    if (leavesOut && expected && !typing && aboutPerson && !/^\W*\d/.test(expected.text)) unsure.push(expected.text.replace(/[,;.]+$/, ""));
  });

  const amount = readAmount(words, context.home);
  const left = words.filter((word) => !word.used);
  // "Sam paid 240 for dinner" leaves "for dinner".
  if (left.length > 1 && left[0] !== words[0] && ["for", "por", "para", "pelo", "pela"].includes(left[0].key)) left.shift();
  const description = left.map((word) => word.text).join(" ")
    .replace(/^[\s,;:–-]+|[\s,;:–-]+$/g, "")
    .replace(/\s+(and|but|&|\+)$/i, "");

  return {
    description: description.charAt(0).toUpperCase() + description.slice(1),
    ...amount,
    only: only && [...new Set(only)],
    except: [...new Set(except)],
    payerId,
    yesterday,
    unsure: [...new Set(unsure)],
  };
}
