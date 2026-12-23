import { describe, expect, it } from "vitest";
import { parseReceiptText } from "./receiptOcr";

describe("local receipt parsing", () => {
  it("extracts a merchant, date, and confirmed total candidate", () => {
    const parsed = parseReceiptText("Harbour Cafe\n03/14/2027 18:42\nSoup 12.00\nTea 4.00\nTOTAL $16.00\nVISA PAYMENT 16.00");
    expect(parsed).toMatchObject({ merchant: "Harbour Cafe", date: "2027-03-14", totalCents: 1_600 });
  });

  it("prefers total and excludes subtotal, tax, tip, change, and payment lines", () => {
    const parsed = parseReceiptText("North Market\nSubtotal 42.00\nTax 5.46\nTip 9.50\nGRAND TOTAL $56.96\nCredit payment 56.96\nChange 2.00");
    expect(parsed.totalCents).toBe(5_696);
    expect(parsed.totalCandidates.map((candidate) => candidate.line)).toEqual(["GRAND TOTAL $56.96"]);
  });

  it("supports ISO dates and comma decimal OCR", () => {
    const parsed = parseReceiptText("Corner Bakery\n2027-11-05\nAmount due CAD 18,75");
    expect(parsed.date).toBe("2027-11-05");
    expect(parsed.totalCents).toBe(1_875);
  });

  it("does not mistake a price line for the merchant", () => {
    const parsed = parseReceiptText("$19.99\nRiver Books\nTOTAL 19.99");
    expect(parsed.merchant).toBe("River Books");
  });

  it("returns null when no credible total exists", () => {
    const parsed = parseReceiptText("Example Store\nThank you for visiting");
    expect(parsed.totalCents).toBeNull();
  });
});

describe("Brazilian and grouped-thousands receipts", () => {
  const receipt = [
    "Cantina Exemplo", "CNPJ 00.000.000/0000-00", "CUPOM FISCAL ELETRONICO - NFC-e", "06/01/2027 20:15",
    "Peixe grelhado R$ 1.100,00", "Suco de caju 29,90", "SUBTOTAL 1.129,90", "SERVIÇO 10% 112,99",
    "TOTAL R$ 1.242,89", "DINHEIRO 1.300,00", "TROCO 57,11",
  ].join("\n");

  it("reads total, date, subtotal, service charge and items", () => {
    const parsed = parseReceiptText(receipt);
    expect(parsed.merchant).toBe("Cantina Exemplo");
    expect(parsed.date).toBe("2027-01-06");
    expect(parsed.totalCents).toBe(124_289);
    expect(parsed.totalCandidates.every((item) => !/TROCO|DINHEIRO|SERVI/.test(item.line))).toBe(true);
    expect(parsed.subtotalCents).toBe(112_990);
    expect(parsed.charges).toEqual([{ kind: "fee", cents: 11_299, line: "SERVIÇO 10% 112,99" }]);
    expect(parsed.lineItems).toEqual([
      { description: "Peixe grelhado", cents: 110_000 },
      { description: "Suco de caju", cents: 2_990 },
    ]);
  });

  it.each(["TOTAL 1.242,89", "VALOR TOTAL 1.242,89", "TOTAL A PAGAR 1.242,89", "TOTAL 1,242.89", "TOTAL R$1242,89"])("reads %s", (line) => {
    expect(parseReceiptText(`Loja Teste\n${line}`).totalCents).toBe(124_289);
  });

  it.each([
    "TROCO", "DINHEIRO", "VALOR PAGO", "VALOR RECEBIDO", "CARTAO", "CARTÃO DE CRÉDITO", "CARTAO DEBITO", "TOTAL PAGO",
  ])("never reads %s as the total or an item", (label) => {
    const parsed = parseReceiptText(`Loja Teste\nPao 10,00\nTOTAL R$ 10,00\n${label} R$ 500,00`);
    expect(parsed.totalCents).toBe(1_000);
    expect(parsed.totalCandidates.map((item) => item.cents)).not.toContain(50_000);
    expect(parsed.lineItems.map((item) => item.cents)).toEqual([1_000]);
  });

  it.each([
    ["SERVICO 10% 5,00", "fee", 500], ["TAXA DE SERVIÇO 5,00", "fee", 500], ["Serviço (10,00%) 5,00", "fee", 500],
    ["DESCONTO -5,00", "discount", -500], ["DESCONTO R$ 5,00", "discount", -500], ["TOTAL DE DESCONTOS 5,00", "discount", -500],
  ])("treats %s as a charge", (line, kind, cents) => {
    const parsed = parseReceiptText(`CUPOM FISCAL\nPao 50,00\n${line}\nTOTAL 55,00`);
    expect(parsed.charges).toEqual([{ kind, cents, line }]);
    expect(parsed.totalCandidates.map((item) => item.cents)).not.toContain(500);
    expect(parsed.lineItems.map((item) => item.cents)).toEqual([5_000]);
  });

  it("keeps a total that says it includes service", () => {
    const parsed = parseReceiptText("Bar Teste\nCerveja 100,00\nTOTAL COM SERVIÇO R$ 110,00");
    expect(parsed.totalCents).toBe(11_000);
    expect(parsed.charges).toEqual([]);
  });

  it("chooses the date order from the receipt", () => {
    expect(parseReceiptText("Shop\n06/01/2027\nTOTAL 1.00").date).toBe("2027-06-01");
    expect(parseReceiptText("Loja\nR$ 1,00\n06/01/2027").date).toBe("2027-01-06");
    expect(parseReceiptText("Shop\n25/12/2027").date).toBe("2027-12-25");
    expect(parseReceiptText("CUPOM FISCAL\n12/25/27").date).toBe("2027-12-25");
    expect(parseReceiptText("CUPOM FISCAL\n2027-03-04").date).toBe("2027-03-04");
    expect(parseReceiptText("Shop\n25/25/2027").date).toBeNull();
  });

  it("reads grouped thousands on English receipts", () => {
    const parsed = parseReceiptText("Hall Rental\nRoom $1,200.00\nTOTAL $1,242.89");
    expect(parsed.totalCents).toBe(124_289);
    expect(parsed.lineItems).toEqual([{ description: "Room", cents: 120_000 }]);
  });
});
