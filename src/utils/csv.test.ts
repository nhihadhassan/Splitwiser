import { expect, it } from "vitest";
import { toCsv } from "./csv";

it("keeps formulas as text and leaves negative amounts alone", () => {
  expect(toCsv([["=1+1", "@x", "-12.50", 'a "b"']])).toBe(`"'=1+1","'@x","-12.50","a ""b"""`);
});
