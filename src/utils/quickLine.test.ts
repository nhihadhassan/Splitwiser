import { describe, expect, it } from "vitest";
import { readQuickLine, type QuickLine, type QuickLineContext } from "./quickLine";

const context: QuickLineContext = {
  me: "me",
  home: "CAD",
  people: [
    { id: "me", name: "Alex" }, { id: "sam", name: "Sam" }, { id: "jules", name: "Jules" },
    { id: "ana-c", name: "Ana Costa" }, { id: "ana-l", name: "Ana Lima" }, { id: "joao", name: "João" },
  ],
};
const read = (line: string) => readQuickLine(line, context);
const reads = (line: string, expected: Partial<QuickLine>) => expect(read(line), line).toMatchObject(expected);

describe("reading a typed cost", () => {
  it("finds the amount, the words and who is left out", () => {
    expect(read("Dinner 240, not Sam")).toEqual({
      description: "Dinner", amountText: "240", currency: undefined, only: undefined, except: ["sam"], payerId: undefined, yesterday: false, unsure: [],
    });
  });

  it("reads amounts the way people type them", () => {
    reads("240 dinner", { amountText: "240", description: "Dinner" });
    reads("Almoço 45,90", { amountText: "45,90", description: "Almoço" });
    reads("Hotel 1.234,56.", { amountText: "1.234,56", description: "Hotel" });
    reads("Hotel (1,234.56)", { amountText: "1,234.56", description: "Hotel" });
    reads("Taxi: 30", { amountText: "30", description: "Taxi" });
    for (const line of ["Dinner", "", "   ", "Dinner at 8pm", "Dinner 20:15", "Dinner 6/1", "Dinner 0", "Tip 10%", "Dinner -40", "1,23,4 dinner"]) reads(line, { amountText: "" });
  });

  it("picks the price when there are several numbers", () => {
    for (const [line, amountText, description] of [
      ["2 beers 30", "30", "2 beers"],
      ["99 Pop 23", "23", "99 Pop"],
      ["Lunch 60 for 4", "60", "Lunch for 4"],
      ["Lunch for 4 60", "60", "Lunch for 4"],
      ["Dinner 240, 2 beers", "240", "Dinner 2 beers"],
      ["2 tickets 45.50 row 12", "45.50", "2 tickets row 12"],
      ["Room 1204 R$80", "80", "Room 1204"],
      ["Room 1204 80", "80", "Room 1204"],
      ["7-Eleven 12", "12", "7-Eleven"],
    ]) reads(line, { amountText, description });
  });

  it("takes a currency only from the line", () => {
    for (const [line, currency] of [
      ["Dinner R$240", "BRL"], ["Dinner R$ 240", "BRL"], ["Dinner 240 reais", "BRL"], ["Dinner 240reais, not Sam", "BRL"], ["Dinner 240 brl", "BRL"],
      ["Dinner $240", "CAD"], ["Dinner 240$", "CAD"], ["Dinner 240 dollars", "CAD"], ["Dinner US$240", "USD"], ["Dinner 240 USD", "USD"],
      ["Dinner €24", "EUR"], ["Dinner 24 £", "GBP"], ["Dinner 240 COP", "COP"], ["Dinner 240", undefined],
    ] as const) reads(line, currency ? { currency, description: "Dinner" } : { currency });
    reads("Blue 3 pen", { currency: undefined });
    expect(readQuickLine("Dinner $240", { ...context, home: "BRL" }).currency).toBe("USD");
  });

  it("reads who shares it", () => {
    reads("Dinner 240 without Sam and Jules", { except: ["sam", "jules"], description: "Dinner" });
    reads("Dinner 240 not Sam, Jules", { except: ["sam", "jules"] });
    reads("Dinner not Sam 240", { except: ["sam"], amountText: "240", description: "Dinner" });
    reads("Dinner 240 everyone but Sam", { except: ["sam"], only: undefined, description: "Dinner" });
    reads("Dinner 240 with everyone but Sam", { except: ["sam"], only: undefined, description: "Dinner" });
    reads("Dinner 240 except for sam", { except: ["sam"], description: "Dinner" });
    reads("Taxi 30 with Sam", { only: ["me", "sam"], description: "Taxi" });
    reads("Taxi 30 only Sam & Jules", { only: ["sam", "jules"], description: "Taxi" });
    reads("Taxi 30 just me and Sam", { only: ["me", "sam"], description: "Taxi" });
    reads("Taxi 30 with everyone", { only: undefined, except: [], description: "Taxi" });
  });

  it("reads Portuguese", () => {
    reads("Jantar 240 reais sem João", { description: "Jantar", amountText: "240", currency: "BRL", except: ["joao"] });
    reads("Jantar 240 com joao e Sam", { description: "Jantar", only: ["me", "joao", "sam"] });
    reads("Jantar 240 pago por João ontem", { description: "Jantar", payerId: "joao", yesterday: true });
    reads("Jantar 240 só eu e Sam", { description: "Jantar", only: ["me", "sam"] });
  });

  it("reads who paid and when", () => {
    reads("Sam paid 240 for dinner", { payerId: "sam", description: "Dinner", amountText: "240" });
    reads("Dinner 240 paid by Sam, not Jules", { payerId: "sam", except: ["jules"], description: "Dinner" });
    reads("Dinner 240, I paid", { payerId: "me", description: "Dinner" });
    reads("Paid 240 for dinner yesterday", { payerId: "me", yesterday: true, description: "Dinner" });
  });

  it("keeps ordinary words that only look like instructions", () => {
    for (const line of ["Coffee with milk", "Sam's birthday cake", "Room without view", "Bread and butter", "Gift for Sam", "All day pass"]) {
      reads(`${line} 12`, { description: line, only: undefined, except: [], payerId: undefined, unsure: [] });
    }
    reads("Dinner with Sam and wine 40", { only: ["me", "sam"], description: "Dinner and wine" });
  });

  it("asks rather than guesses about names", () => {
    reads("Dinner 240 not Ana", { except: [], unsure: ["Ana"] });
    reads("Dinner 240 not Ana L", { except: ["ana-l"], unsure: [], description: "Dinner" });
    reads("Dinner 240 with Ana Costa, Ana Lima", { only: ["me", "ana-c", "ana-l"] });
    reads("Dinner 240 with Ana", { only: undefined, unsure: ["Ana"] });
    reads("Dinner 240 not Priya", { except: [], unsure: ["Priya"], description: "Dinner not Priya" });
    // Halfway through typing Sam.
    reads("Dinner 240 not Sa", { except: [], unsure: [] });
    reads("Dinner 240 not", { except: [], unsure: [] });
  });
});
