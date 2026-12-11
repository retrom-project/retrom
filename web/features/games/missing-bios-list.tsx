import type { Schema } from "@/lib/api/types";
import { resolveCoreDisplayName } from "@/lib/runtime-catalog";

export function MissingBiosList({ items, catalog = null }: { items: Schema<"ReviewMissingBIOS">[]; catalog?: Schema<"RuntimeCatalog"> | null }) {
  return <ul className="review-bios-requirements">
    {items.map((item) => <li key={item.key}>
      <strong>{item.name}</strong>
      <span>核心：{resolveCoreDisplayName(catalog, item.coreId)} · 必需</span>
    </li>)}
  </ul>;
}
