"use client";
import type { Schema } from "@/lib/api/types";
import { FormField } from "./form-field";
type CoreCatalog = Pick<Schema<"RuntimeCatalog">, "cores">;

export function directoryCoreSelection(
  directoryIds: string[],
  selectedId: string,
  defaultId: string,
  catalog: CoreCatalog | null,
) {
  const declared = new Set(catalog?.cores.map(core => core.id));
  const coreIds = directoryIds.filter(id => declared.has(id));
  const coreId = coreIds.includes(selectedId) ? selectedId
    : coreIds.includes(defaultId) ? defaultId : coreIds[0] ?? "";
  return {coreIds, coreId};
}

export function CoreSelector({selection, catalog, loading, defaultId, onChange}: {
  selection: ReturnType<typeof directoryCoreSelection>;
  catalog: CoreCatalog | null;
  loading?: boolean;
  defaultId?: string;
  onChange: (coreId: string) => void;
}) {
  return <FormField label="运行核心">
    {(labelId) => (
      <select aria-labelledby={labelId} value={selection.coreId} disabled={!selection.coreIds.length} onChange={event => onChange(event.target.value)}>
        {!selection.coreIds.length ? <option value="">{loading ? "正在读取运行核心…" : "暂无可用运行核心"}</option> : null}
        {selection.coreIds.map(id => <option value={id} key={id}>
          {catalog?.cores.find(core => core.id === id)?.name ?? id}{id === defaultId ? "（默认）" : ""}
        </option>)}
      </select>
    )}
  </FormField>;
}
