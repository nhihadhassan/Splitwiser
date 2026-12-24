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

describe("amounts per line and what they add up to", () => {
  it("takes the line total, not the unit price", () => {
    const parsed = parseReceiptText("Bar Teste\nCNPJ 00.000.000/0000-00\nCAIPIRINHA 2 x 32,00 64,00\nPASTEL 3 UN x 9,50 28,50\nTOTAL R$ 92,50");
    expect(parsed.lineItems).toEqual([{ description: "CAIPIRINHA", cents: 6_400 }, { description: "PASTEL", cents: 2_850 }]);
    expect(parsed).toMatchObject({ totalCents: 9_250, sumCents: 9_250, currency: "BRL" });
  });

  it("finds the name on the line above", () => {
    const parsed = parseReceiptText("Mercado Teste\nCUPOM FISCAL\n001 7891234567895 QUEIJO MINAS\n0,350 KG x 59,90 20,97\n002 AGUA COM GAS\n2 UN X 4,00 8,00\nTOTAL R$ 28,97\nPIX 28,97");
    expect(parsed.lineItems).toEqual([{ description: "QUEIJO MINAS", cents: 2_097 }, { description: "AGUA COM GAS", cents: 800 }]);
    expect(parsed.sumCents).toBe(2_897);
  });

  it("adds service and takes off a discount", () => {
    const parsed = parseReceiptText("Restaurante Teste\nMOQUECA 120,00\nSUCO 2 x 15,00 30,00\nDESCONTO 10,00\nSERVIÇO 10% 15,00\nTOTAL R$ 155,00\nDINHEIRO 200,00\nTROCO 45,00");
    expect(parsed).toMatchObject({ totalCents: 15_500, sumCents: 15_500 });
  });

  it("prefers the total that adds up", () => {
    const parsed = parseReceiptText("Bar Teste\nCNPJ 00.000.000/0000-00\nCHOPP 4 x 12,00 48,00\nSERVIÇO 4,80\nTOTAL R$ 52,80\nTOTAL DE PONTOS 520,00");
    expect(parsed.totalCents).toBe(5_280);
  });

  it("shows when the lines do not add up, using the subtotal if items are missing", () => {
    expect(parseReceiptText("Bar Teste\nR$\nCHOPP 48,00\nTOTAL R$ 60,00")).toMatchObject({ totalCents: 6_000, sumCents: 4_800 });
    expect(parseReceiptText("Cafe\nSoup 12.00\nSubtotal 20.00\nHST 13% 2.60\nTOTAL $22.60")).toMatchObject({ totalCents: 2_260, sumCents: 2_260, currency: null });
    expect(parseReceiptText("Cafe\nTOTAL $22.60").sumCents).toBeNull();
  });
});
