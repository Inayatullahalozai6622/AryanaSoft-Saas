// Parties (customers, suppliers, or both = ONE record) and areas: the screens call the server commands through this file.
// The mapping functions are plain functions (no screen, no browser) so they are tested on their own (tests/ui/partner-api.test.ts).
//
// Opening balance, one rule for every screen: NET = debit - credit.  NET > 0: the party owes us.  NET < 0: we owe the party.
// A customer form and a supplier form both show "debit" for what the party owes us and "credit" for what we owe the party.
import { runCommand, type CmdResult } from "./serverCommands.ts";
import { DB } from "../modules/db.jsx";

type Rec = Record<string, any>;
export type PartyKind = "customer" | "supplier";
export type PartyType = "customer" | "supplier" | "both";

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (v: unknown) => { const n = typeof v === "number" ? v : parseFloat(String(v ?? "")); return isFinite(n) ? n : 0; };

/** debit - credit, the way the server wants the opening balance (one signed number) */
export const openingToNet = (debit: unknown, credit: unknown): number => r2(num(debit) - num(credit));

/** the two boxes of the form for a net opening balance */
export const netToSides = (net: number): { debit: number; credit: number } => ({ debit: net > 0 ? r2(net) : 0, credit: net < 0 ? r2(-net) : 0 });

/** The opening balance of a party as ONE net number, from the old-shape lists the screens still read.
 *  Customer record: positive = they owe us. Supplier record: positive = WE owe them. A party that is both has the same id in both lists, and the
 *  server keeps the net on one side only, so net = customer side - supplier side (never read just one of them: the other half would be lost on save). */
export function partyNetFrom(customers: Rec[], suppliers: Rec[], id: string): number {
  const c = (customers || []).find((x) => x && x.id === id), s = (suppliers || []).find((x) => x && x.id === id);
  return r2(num(c?.openingBalance) - num(s?.openingBalance));
}
export const partyNet = (id: string): number => partyNetFrom(DB.get("customers") || [], DB.get("suppliers") || [], id);

/** the area id for the area NAME a form holds (the old lists carry the name; the server wants the id; "" = no area) */
export function areaIdByName(areas: Rec[], name: string, region?: string): string | null {
  const n = String(name || "").trim(); if (!n) return null;
  const hits = (areas || []).filter((a) => a && String(a.area || "").trim() === n);
  const exact = region ? hits.find((a) => String(a.region || "").trim() === String(region).trim()) : undefined;
  return (exact || hits[0])?.id || null;
}

export type PartyForm = {
  id?: string; type: PartyType; name: string; phone?: string; address?: string; email?: string; area?: string; status?: string;
  creditLimit?: number; priceLevel?: string; whatsapp?: string; notes?: string;
  /** the party's tax registration number and tax-exempt flag; sent only when the form shows them (the company has tax switched on) */
  taxNo?: string; taxExempt?: boolean;
  /** only when the form shows the opening balance (a new party, or one without transactions) */
  debit?: number; credit?: number; showOpening?: boolean;
};

/** form -> the payload of partner_save. A field that is not in the payload keeps its value on the server. */
export function toPartnerPayload(f: PartyForm, areas: Rec[]): Rec {
  const p: Rec = { type: f.type, name: f.name, phone: f.phone ?? "", address: f.address ?? "", email: f.email ?? "", areaId: areaIdByName(areas, f.area || "") };
  if (f.id) p.id = f.id;
  if (f.status) p.status = f.status;
  if (f.creditLimit !== undefined) p.creditLimit = f.creditLimit;
  if (f.priceLevel) p.priceLevel = f.priceLevel;
  if (f.whatsapp !== undefined) p.whatsapp = f.whatsapp;
  if (f.notes !== undefined) p.notes = f.notes;
  if (f.taxNo !== undefined) p.taxNo = f.taxNo;
  if (f.taxExempt !== undefined) p.taxExempt = !!f.taxExempt;
  if (f.showOpening) p.openingBalance = openingToNet(f.debit, f.credit);
  return p;
}

/** the answer of partner_save in the shape of the old lists (a bill that was started with a quick-added party needs the party as the old screens know it) */
export function legacyFromPartner(p: Rec, kind: PartyKind): Rec {
  const net = num(p.openingBalance);
  const cust = kind === "customer";
  // same rule as the server's projection: a single-role party carries the net on its own side; a "both" party on the customer side when it owes us, else the supplier side
  const open = cust ? ((p.type === "customer" || net > 0) ? net : 0) : ((p.type === "supplier" || net < 0) ? -net : 0);
  const doc: Rec = { id: p.id, name: p.name, phone: p.phone, address: p.address, email: p.email, area: p.area || "", status: p.status, profileType: p.type,
    whatsapp: p.whatsapp, notes: p.notes, createdAt: p.createdAt, openingBalance: open, taxNo: p.taxNo || "", taxExempt: !!p.taxExempt };
  if (cust) { doc.creditLimit = num(p.creditLimit); doc.priceLevel = p.priceLevel; if (p.type === "both") doc.linkedSupplierId = p.id; }
  else if (p.type === "both") doc.linkedCustomerId = p.id;
  return doc;
}

// ---------------------------------------------------------------- the commands
export const savePartner = (f: PartyForm): Promise<CmdResult<{ partner: Rec }>> =>
  runCommand("partner_save", { p_partner: toPartnerPayload(f, DB.get("areas") || []) });
export const setPartnerStatus = (id: string, status: "active" | "inactive"): Promise<CmdResult<{ partner: Rec }>> =>
  runCommand("partner_set_status", { p_id: id, p_status: status });
export const deletePartner = (id: string): Promise<CmdResult<{ deleted: string }>> => runCommand("partner_delete", { p_id: id });
export const saveArea = (a: { id?: string; region: string; area: string }): Promise<CmdResult<{ area: Rec }>> => runCommand("area_upsert", { p_area: a });
export const removeArea = (id: string): Promise<CmdResult<{ deleted: string }>> => runCommand("area_remove", { p_id: id });
