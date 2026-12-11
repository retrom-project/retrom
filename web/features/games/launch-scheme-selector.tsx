"use client";
import {useCallback, useEffect} from "react";
import {api, result} from "@/lib/api/client";
import type {Schema} from "@/lib/api/types";
import {useResource} from "@/lib/use-resource";
import {FormField} from "./form-field";

export function LaunchSchemeSelector({gameId, value, onChange, onAvailable}: {
  gameId: string; value: Schema<"RuntimeConfig">; onChange: (value: Schema<"RuntimeConfig">) => void;
  onAvailable: (available: boolean) => void;
}) {
  const draft = JSON.stringify(value);
  const load = useCallback(async (signal?: AbortSignal) => result(await api.POST(
    "/api/v1/admin/games/{gameId}/runtime-options/launches", {
      signal, params: {path: {gameId}}, body: JSON.parse(draft) as Schema<"RuntimeConfig">,
    },
  )), [gameId, draft]);
  const options = useResource(load);
  const available = !!options.data?.items.length;
  useEffect(() => {if (!options.loading) {onAvailable(available);}}, [onAvailable, available, options.loading]);
  if (!available && !options.loading && !options.error) {return null;}
  return <div className="launch-scheme-selector">
    {available ? <FormField label="启动方案">
      {(labelId) => (
        <select aria-labelledby={labelId} value={options.data?.selectedId ?? ""} disabled={options.loading || !!options.error}
          onChange={event => {
            const selected = options.data?.items.find(item => item.id === event.target.value);
            if (selected) {onChange(selected.configuration);}
          }}>
          {options.data?.items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      )}
    </FormField> : null}
    {available ? <p className="workspace-note">保存后，新的运行使用所选方案。</p> : null}
    {options.loading ? <p role="status">正在读取启动方案…</p> : null}
    {options.error ? <p role="alert">无法读取启动方案。<button type="button" className="button secondary"
      onClick={options.reload}>重试读取启动方案</button></p> : null}
  </div>;
}
