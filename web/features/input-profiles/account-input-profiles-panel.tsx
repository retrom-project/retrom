"use client";
import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/components/toast-provider";
import { StatusBadge } from "@/components/ui";
import { useResource } from "@/lib/use-resource";
import { loadRuntimeCatalog, resolveCoreDisplayName } from "@/lib/runtime-catalog";
import { deleteInputProfile, fetchEffectiveInputProfiles, listInputProfiles } from "./api";
import { GLOBAL_SCHEMA_VARIANT, resolveInputSchema } from "./merge";
import { countCustomizedBindingActions, hasCustomizedBindings } from "./touch-controls";
import { InputMappingSheet } from "./input-mapping-sheet";
import { AccountTouchControlsPanel } from "./account-touch-controls-panel";
import { useInputProfileEditable } from "./use-input-editable";
import type {
  EffectiveInputProfiles,
  InputProfileScope,
  InputSchemaVariant,
  UserInputProfile,
} from "./types";
import styles from "./input-mapping-sheet.module.css";

type EditingTarget = {
  title: string;
  subtitle: string;
  schema: InputSchemaVariant;
  effective: EffectiveInputProfiles;
  availableScopes: InputProfileScope[];
  defaultScope: InputProfileScope;
  coreId?: string;
  gameId?: string;
};

export function AccountInputProfilesPanel() {
  const editable = useInputProfileEditable();
  const { notify } = useToast();
  const catalog = useResource(loadRuntimeCatalog);
  const [profiles, setProfiles] = useState<UserInputProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<EditingTarget | null>(null);

  const reload = useCallback(async () => {
    try {
      const items = await listInputProfiles();
      setProfiles(items);
    } catch {
      /* Ignore transient error on initial load. */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void listInputProfiles()
      .then((items) => { if (!cancelled) { setProfiles(items); } })
      .catch(() => undefined)
      .finally(() => { if (!cancelled) { setLoading(false); } });
    return () => { cancelled = true; };
  }, []);

  const bindingProfiles = profiles.filter(hasCustomizedBindings);
  const globalProfile = bindingProfiles.find((item) => item.scope === "global");
  const rawGlobalProfile = profiles.find((item) => item.scope === "global");
  const coreProfiles = bindingProfiles.filter((item) => item.scope === "core");
  const gameProfiles = bindingProfiles.filter((item) => item.scope === "game");

  function openGlobalEditor() {
    setEditing({
      title: "全局默认按键方案",
      subtitle: "适用于所有支持自定义按键的游戏核心（可被核心/游戏层覆盖）",
      schema: GLOBAL_SCHEMA_VARIANT,
      effective: rawGlobalProfile ? { global: rawGlobalProfile } : {},
      availableScopes: ["global"],
      defaultScope: "global",
    });
  }

  async function openCoreEditor(profile: UserInputProfile) {
    const schema = resolveInputSchema(catalog.data, { coreId: profile.scopeKey }) ?? GLOBAL_SCHEMA_VARIANT;
    const effective = await fetchEffectiveInputProfiles(profile.scopeKey);
    const coreName = profile.coreName || resolveCoreDisplayName(catalog.data, profile.scopeKey);
    setEditing({
      title: `${coreName} · 按键方案`,
      subtitle: "核心层覆盖全局默认，对使用该核心的所有游戏生效",
      schema,
      effective,
      availableScopes: ["core", "global"],
      defaultScope: "core",
      coreId: profile.scopeKey,
    });
  }

  async function handleDelete(profile: UserInputProfile) {
    try {
      await deleteInputProfile(profile.scope, profile.scopeKey, "bindings");
      notify({ tone: "good", message: "已删除该按键方案。" });
      await reload();
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "删除按键方案失败。" });
    }
  }

  return (
    <>
      <AccountTouchControlsPanel
        profiles={profiles}
        loading={loading}
        catalog={catalog.data}
        onReload={reload}
      />
      <section className="panel account-preferences-panel" aria-label="按键方案管理">
      <div className="panel-head account-panel-head">
        <div>
          <h2>按键方案管理</h2>
          <p>
            {editable
              ? "按「全局默认 < 核心方案 < 游戏方案」三层自动继承。PC 端保存后，移动端游玩也会自动应用。"
              : "移动端暂不提供按键编辑，但会自动生效你在 PC 端保存的全局、核心与游戏按键方案。"}
          </p>
        </div>
        {editable ? (
          <div className="account-panel-actions">
            <button type="button" className="button secondary" onClick={openGlobalEditor}>
              {globalProfile ? "编辑全局方案" : "设置全局方案"}
            </button>
          </div>
        ) : (
          <StatusBadge tone="info">只读 · 自动生效</StatusBadge>
        )}
      </div>

      <div className="panel-body">
        {loading ? (
          <p className={styles.notice}>正在读取已保存的按键方案…</p>
        ) : bindingProfiles.length === 0 ? (
          <p className={styles.notice}>
            {editable
              ? "尚未保存自定义按键方案。可在此设置全局方案，或在游戏详情页与游戏中针对核心或单款游戏自定义。"
              : "尚未在 PC 端保存自定义按键方案，当前游玩将使用各核心默认键位。"}
          </p>
        ) : (
          <div className={styles.profileList}>
            {globalProfile ? (
              <div className={styles.profileItem}>
                <div className={styles.profileMeta}>
                  <strong>全局默认方案</strong>
                  <small>{`版本 v${globalProfile.version} · 已自定义 ${countCustomizedBindingActions(globalProfile)} 项`}</small>
                </div>
                {editable ? (
                  <div className={styles.profileActions}>
                    <button type="button" className="button secondary" onClick={openGlobalEditor}>编辑</button>
                    <button type="button" className="button danger" onClick={() => void handleDelete(globalProfile)}>重置</button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {coreProfiles.map((profile) => {
              const name = profile.coreName || resolveCoreDisplayName(catalog.data, profile.scopeKey);
              return (
                <div className={styles.profileItem} key={profile.id}>
                  <div className={styles.profileMeta}>
                    <strong>{`核心方案 · ${name}`}</strong>
                    <small>{`${profile.scopeKey} · 版本 v${profile.version} · 已自定义 ${countCustomizedBindingActions(profile)} 项`}</small>
                  </div>
                  {editable ? (
                    <div className={styles.profileActions}>
                      <button type="button" className="button secondary" onClick={() => void openCoreEditor(profile)}>编辑</button>
                      <button type="button" className="button danger" onClick={() => void handleDelete(profile)}>删除</button>
                    </div>
                  ) : null}
                </div>
              );
            })}

            {gameProfiles.map((profile) => (
              <div className={styles.profileItem} key={profile.id}>
                <div className={styles.profileMeta}>
                  <strong>{`游戏方案 · ${profile.gameTitle || profile.scopeKey}`}</strong>
                  <small>{`版本 v${profile.version} · 已自定义 ${countCustomizedBindingActions(profile)} 项`}</small>
                </div>
                {editable ? (
                  <div className={styles.profileActions}>
                    <button type="button" className="button danger" onClick={() => void handleDelete(profile)}>删除</button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      {editing ? (
        <InputMappingSheet
          open
          onClose={() => setEditing(null)}
          title={editing.title}
          subtitle={editing.subtitle}
          schema={editing.schema}
          effective={editing.effective}
          availableScopes={editing.availableScopes}
          defaultScope={editing.defaultScope}
          coreId={editing.coreId}
          gameId={editing.gameId}
          onProfilesChanged={(next) => {
            setEditing((prev) => (prev ? { ...prev, effective: next } : null));
            void reload();
          }}
        />
      ) : null}
    </section>
    </>
  );
}
