// THE tax rule, the same as the server's tax_calc() (migration 0021). The two are tested against each other on thousands of random cases
// (tests/test_tax_parity.sh), so a bill shown on the screen and the same bill checked by the server can never differ by a paisa.
//
//   exclusive price (the price is WITHOUT tax):  tax = round(net x rate / 100, 2)             gross = net + tax
//   inclusive price (the price INCLUDES tax):    tax = round(gross x rate / (100 + rate), 2)  net   = gross - tax
//   rounding = "half away from zero" to 2 decimals, PER LINE. The tax of a document is the SUM of its line taxes.
//
// All the arithmetic is done on whole numbers (paisa / cents and the rate in 1/10000 of a percent) with BigInt: no floating point, no dust.
import { runCommand, type CmdResult } from "./serverCommands.ts";

export type TaxResult = { net: number; tax: number; gross: number };
export type TaxRate = { id: string; name: string; rate: number; isActive: boolean };

/** "12.34" or 12.34 -> whole units of 10^-scale, exactly. Refuses more decimals than allowed, negatives, exponents and junk. */
function scaled(v: number | string, scale: number, what: string): bigint {
  let s: string;
  if (typeof v === "number") {
    if (!isFinite(v)) throw new Error(`${what} is not a number`);
    const fixed = v.toFixed(scale);
    // tolerate float dust of the screen (0.1 + 0.2), never a real extra decimal
    if (Math.abs(Number(fixed) - v) > 1e-7) throw new Error(`${what} can have at most ${scale} decimal places`);
    s = fixed;
  } else s = String(v).trim();
  const m = /^(-?)(\d+)(?:\.(\d*))?$/.exec(s);
  if (!m) throw new Error(`${what} is not a number`);
  if (m[1]) throw new Error(`${what} can not be negative`);
  const frac = m[3] || "";
  if (frac.replace(/0+$/, "").length > scale) throw new Error(`${what} can have at most ${scale} decimal places`);
  return BigInt(m[2] + (frac + "0".repeat(scale)).slice(0, scale));
}
const divRound = (num: bigint, den: bigint): bigint => (2n * num + den) / (2n * den);   // half up, for non-negative numbers
const toNum = (cents: bigint): number => Number(cents) / 100;

/** the same function as the server's tax_calc(amount, rate, inclusive) */
export function taxCalc(amount: number | string, ratePercent: number | string, inclusive = false): TaxResult {
  const cents = scaled(amount, 2, "the amount");
  const r4 = scaled(ratePercent, 4, "the rate");
  if (r4 > 1_000_000n) throw new Error("the rate must be 0 to 100");
  let tax: bigint, net: bigint, gross: bigint;
  if (inclusive) { gross = cents; tax = divRound(gross * r4, 1_000_000n + r4); net = gross - tax; }
  else { net = cents; tax = divRound(net * r4, 1_000_000n); gross = net + tax; }
  return { net: toNum(net), tax: toNum(tax), gross: toNum(gross) };
}

export type TaxLine = { amount: number | string; rate: number | string; inclusive?: boolean };
/** a document: every line is rounded on its own, the document totals are the sums of the lines (so the lines always add up to the totals) */
export function taxDocument(lines: TaxLine[]): TaxResult & { lines: TaxResult[] } {
  let net = 0n, tax = 0n, gross = 0n; const out: TaxResult[] = [];
  for (const l of lines) {
    const r = taxCalc(l.amount, l.rate, !!l.inclusive); out.push(r);
    net += BigInt(Math.round(r.net * 100)); tax += BigInt(Math.round(r.tax * 100)); gross += BigInt(Math.round(r.gross * 100));
  }
  return { net: toNum(net), tax: toNum(tax), gross: toNum(gross), lines: out };
}

// ---------------------------------------------------------------- tax rates (server commands; only the Owner changes them)
export const listTaxRates = (): Promise<CmdResult<{ taxRates: TaxRate[] }>> => runCommand("tax_rate_list", {});
export const saveTaxRate = (r: { id?: string; name: string; rate: number | string; isActive?: boolean }): Promise<CmdResult<{ taxRate: TaxRate }>> =>
  runCommand("tax_rate_save", { p_rate: r });
export const removeTaxRate = (id: string): Promise<CmdResult<{ deleted: string }>> => runCommand("tax_rate_remove", { p_id: id });

// ---------------------------------------------------------------- showing money with the currency
export type CurrencyFormat = { currency?: string; currencyPosition?: "before" | "after" };
/** "$500.00", "PKR 500.00", "500.00 AFN": a symbol hugs the number, a code gets a space; the position comes from the company option */
export function formatMoney(amount: number, f: CurrencyFormat = {}, decimals = 2): string {
  const cur = (f.currency ?? "").trim();
  const n = (isFinite(amount) ? amount : 0).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  if (!cur) return n;
  const isCode = /^[A-Za-z]{2,}\.?$/.test(cur);     // PKR, AFN, USD, Rs.  (a symbol like $ or € is not)
  const sep = isCode ? " " : "";
  return f.currencyPosition === "after" ? `${n}${isCode ? " " : ""}${cur}` : `${cur}${sep}${n}`;
}
