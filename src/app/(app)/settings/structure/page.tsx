import type { Metadata } from "next";
import { LedgerUnitsManager } from "./ledger-units";

export const metadata: Metadata = { title: "ইউনিট" };

export default function StructurePage() {
  return <LedgerUnitsManager />;
}
