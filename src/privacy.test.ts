import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isLockOn, turnLockOff, turnLockOn, unlock } from "./appLock";
import { hideAmounts, startHiddenAmounts } from "./hiddenAmounts";
import { createCommand } from "./offline";
import { seedState } from "./seed";
import { exactMoney, formatMoney, HIDDEN_AMOUNT, maskText } from "./utils/money";

const saved = new Map<string, string>();
beforeEach(() => {
  saved.clear();
  vi.stubGlobal("localStorage", { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); }, removeItem: (key: string) => { saved.delete(key); } });
});
afterEach(() => { hideAmounts(false); vi.unstubAllGlobals(); });

describe("hiding amounts", () => {
  it("masks what is shown, and stays on after a restart", () => {
    hideAmounts(true);
    expect(formatMoney(12_345)).toBe(HIDDEN_AMOUNT);
    expect(formatMoney(-5, "BRL")).toBe(HIDDEN_AMOUNT);
    startHiddenAmounts();
    expect(formatMoney(1)).toBe(HIDDEN_AMOUNT);
    hideAmounts(false);
    startHiddenAmounts();
    expect(formatMoney(12_345)).toBe("$123.45");
  });

  it("hides amounts in saved sentences but never changes what is saved", () => {
    hideAmounts(true);
    const state = seedState();
    const { label } = createCommand(state, [], 0, { type: "addSettlement", settlement: { ...state.settlements[0], id: "new", amount: 123_456 } }, "command-1");
    for (const currency of ["CAD", "BRL", "USD", "EUR", "GBP", "JPY"]) expect(maskText(`Paid ${exactMoney(123_456, currency)} on Friday`)).toBe(`Paid ${HIDDEN_AMOUNT} on Friday`);
    expect(maskText("Dinner for 4 on 2030-06-01")).toBe("Dinner for 4 on 2030-06-01");
    if (label) expect(label).toContain("1,234.56");
  });
});

describe("the app lock", () => {
  const phone = (verified: boolean) => vi.stubGlobal("navigator", { credentials: {
    create: vi.fn(async () => ({ rawId: new Uint8Array([1, 2, 3]).buffer })),
    get: vi.fn(async () => { const data = new Uint8Array(37); data[32] = verified ? 0x05 : 0x01; return { response: { authenticatorData: data.buffer } }; }),
  } });

  it("opens only when the phone says it checked the person", async () => {
    phone(true);
    await turnLockOn("account-1");
    expect(isLockOn("account-1")).toBe(true);
    expect(isLockOn("account-2")).toBe(false);
    expect(await unlock("account-1")).toBe(true);
    phone(false);
    expect(await unlock("account-1")).toBe(false);
    vi.stubGlobal("navigator", { credentials: { get: async () => { throw new Error("cancelled"); } } });
    expect(await unlock("account-1")).toBe(false);
    turnLockOff("account-1");
    expect(await unlock("account-1")).toBe(true);
  });

  it("stays off when the phone refuses to set it up, and names nobody", async () => {
    vi.stubGlobal("navigator", { credentials: { create: async () => { throw new Error("cancelled"); } } });
    await expect(turnLockOn("account-1")).rejects.toThrow();
    expect(isLockOn("account-1")).toBe(false);
    phone(true);
    await turnLockOn("account-1");
    expect(JSON.stringify(vi.mocked(navigator.credentials.create).mock.calls)).not.toContain("account-1");
  });
});
