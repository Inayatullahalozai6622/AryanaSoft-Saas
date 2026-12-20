// The tax rule in the browser (src/lib/tax.ts). Run:  npx vitest run tests/ui/tax.test.ts --environment jsdom
// With TAX_OUT=<file> it also writes thousands of random cases with the browser's answers, for tests/test_tax_parity.sh (the server must give the same).
import { describe, it, expect } from "vitest";
import { writeFileSync } from "node:fs";
import { taxCalc, taxDocument, formatMoney } from "../../src/lib/tax.ts";

describe("taxCalc: the fixed cases of the server test", () => {
  it("exclusive", () => { expect(taxCalc(100, 17)).toEqual({ net: 100, tax: 17, gross: 117 }); });
  it("inclusive", () => { expect(taxCalc(117, 17, true)).toEqual({ net: 100, tax: 17, gross: 117 }); });
  it("half a paisa rounds up", () => { expect(taxCalc("0.05", 10).tax).toBe(0.01); expect(taxCalc("99.99", 5).tax).toBe(5); });
  it("inclusive small amounts round down when under half", () => { expect(taxCalc("0.05", 10, true).tax).toBe(0); });
  it("zero rate, 100 percent inclusive, 4-decimal rate", () => {
    expect(taxCalc("123.45", 0).tax).toBe(0); expect(taxCalc(10, 100, true).tax).toBe(5); expect(taxCalc(1000, "12.3456").tax).toBe(123.46);
  });
  it("refuses what the server refuses", () => {
    expect(() => taxCalc(-1, 5)).toThrow(/negative/); expect(() => taxCalc("1.005", 5)).toThrow(/2 decimal/);
    expect(() => taxCalc(10, 101)).toThrow(/0 to 100/); expect(() => taxCalc(10, "1.23456")).toThrow(/4 decimal/); expect(() => taxCalc("abc", 5)).toThrow(/not a number/);
    expect(() => taxCalc("1e3", 5)).toThrow(/not a number/);
  });
  it("float dust from the screen (0.1 + 0.2) is accepted as 0.30", () => { expect(taxCalc(0.1 + 0.2, 10).gross).toBe(0.33); });
  it("net + tax = gross, always", () => {
    for (let i = 0; i < 2000; i++) { const a = (Math.floor(Math.random() * 10_000_000) / 100).toFixed(2), r = (Math.floor(Math.random() * 1_000_000) / 10000).toFixed(4);
      for (const inc of [false, true]) { const t = taxCalc(a, r, inc); expect(Math.round(t.net * 100) + Math.round(t.tax * 100)).toBe(Math.round(t.gross * 100)); } }
  });
});

describe("taxDocument: lines are rounded one by one and the totals are the sums", () => {
  it("three lines of 0.05 at 10% charge 0.03 in all, not 0.02 (0.15 x 10% rounded once)", () => {
    const d = taxDocument([{ amount: "0.05", rate: 10 }, { amount: "0.05", rate: 10 }, { amount: "0.05", rate: 10 }]);
    expect(d.tax).toBe(0.03); expect(d.net).toBe(0.15); expect(d.gross).toBe(0.18);
  });
  it("mixed rates and an inclusive line", () => {
    const d = taxDocument([{ amount: 100, rate: 17 }, { amount: 58.5, rate: 17, inclusive: true }, { amount: 20, rate: 0 }]);
    expect(d.lines.map((l) => l.tax)).toEqual([17, 8.5, 0]); expect(d.tax).toBe(25.5); expect(d.net).toBe(100 + 50 + 20); expect(d.gross).toBe(117 + 58.5 + 20);
  });
});

describe("formatMoney: the currency next to the amount", () => {
  it("a symbol hugs the amount, a code gets a space", () => {
    expect(formatMoney(500, { currency: "$" })).toBe("$500.00"); expect(formatMoney(500, { currency: "PKR" })).toBe("PKR 500.00"); expect(formatMoney(1234.5, { currency: "Rs." })).toBe("Rs. 1,234.50");
  });
  it("after the amount", () => { expect(formatMoney(500, { currency: "AFN", currencyPosition: "after" })).toBe("500.00 AFN"); expect(formatMoney(500, { currency: "€", currencyPosition: "after" })).toBe("500.00€"); });
  it("no currency, bad numbers, other decimals", () => { expect(formatMoney(5, {})).toBe("5.00"); expect(formatMoney(NaN, { currency: "$" })).toBe("$0.00"); expect(formatMoney(5, { currency: "$" }, 0)).toBe("$5"); });
});

it("writes the random cases for the server parity test", () => {
  const out = process.env.TAX_OUT; if (!out) return;
  const rows: string[] = []; const rnd = (n: number) => Math.floor(Math.random() * n);
  const edge = [["0.01", "50"], ["0.05", "10"], ["0.5", "1"], ["0.01", "100"], ["99999999.99", "100"], ["0", "17"], ["0.01", "0.0001"], ["12.5", "0.5"], ["33.33", "33.3333"]];
  for (const [a, r] of edge) for (const inc of [false, true]) { const t = taxCalc(a, r, inc); rows.push([a, r, inc ? "t" : "f", t.net.toFixed(2), t.tax.toFixed(2), t.gross.toFixed(2)].join(",")); }
  for (let i = 0; i < 6000; i++) {
    const a = (rnd(i % 3 === 0 ? 100 : 100_000_000) / 100).toFixed(2);
    const r = i % 4 === 0 ? (rnd(101)).toFixed(4) : (rnd(1_000_001) / 10000).toFixed(4);
    const inc = i % 2 === 0; const t = taxCalc(a, r, inc);
    rows.push([a, r, inc ? "t" : "f", t.net.toFixed(2), t.tax.toFixed(2), t.gross.toFixed(2)].join(","));
  }
  writeFileSync(out, rows.join("\n"));
});
