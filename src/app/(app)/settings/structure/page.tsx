import type { Metadata } from "next";
import { StructureManager } from "./structure-manager";

export const metadata: Metadata = { title: "সাংগঠনিক কাঠামো" };

export default function StructurePage() {
  return <StructureManager />;
}
