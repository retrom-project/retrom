"use client";
import { useState } from "react";
import { useToast } from "@/components/toast-provider";
import { useAuth } from "@/features/auth/auth-provider";
import { PageHeader, StatusBadge } from "@/components/ui";
import { PwaSettings } from "@/features/pwa/pwa-controls";
import { BrowserStorageSettings } from "./browser-storage-settings";
import { PasswordDialog } from "./password-dialog";
import { AccountInputProfilesPanel } from "@/features/input-profiles/account-input-profiles-panel";
export function AccountPage() {
  const { context } = useAuth();
  const [passwordOpen, setPasswordOpen] = useState(false);

  return (
    <>
      <PageHeader
        title="账户设置"
        description="查看账号资料、内容显示偏好、管理 Retrom 应用与本浏览器存储。"
      />
      <div className="account-settings-grid">
        <section className="panel">
          <div className="panel-head account-panel-head">
            <div>
              <h2>账号资料</h2>
              <p>本版本不提供自行修改用户名或显示名称。</p>
            </div>
            <div className="account-panel-actions">
              <button className="button secondary" type="button" onClick={() => setPasswordOpen(true)}>
                修改密码
              </button>
            </div>
          </div>
          <dl className="account-facts">
            <div>
              <dt>用户名</dt>
              <dd>@{context?.user?.username}</dd>
            </div>
            <div>
              <dt>显示名称</dt>
              <dd>{context?.user?.displayName}</dd>
            </div>
            <div>
              <dt>角色</dt>
              <dd>
                <StatusBadge
                  tone={context?.user?.role === "admin" ? "info" : "neutral"}
                >
                  {context?.user?.role === "admin" ? "管理员" : "普通用户"}
                </StatusBadge>
              </dd>
            </div>
            <div>
              <dt>账号状态</dt>
              <dd>
                <StatusBadge tone="good">启用</StatusBadge>
              </dd>
            </div>
          </dl>
        </section>
        <PwaSettings />
      </div>
      <ContentPreferencesPanel />
      <AccountInputProfilesPanel />
      <BrowserStorageSettings />
      {passwordOpen ? <PasswordDialog onClose={() => setPasswordOpen(false)} /> : null}
    </>
  );
}

function ContentPreferencesPanel() {
  const { context, updatePreferences } = useAuth();
  const { notify } = useToast();
  const [saving, setSaving] = useState(false);
  const allowNsfw = Boolean(context?.user?.allowNsfw);

  async function onToggleNsfw(next: boolean) {
    if (saving) {
      return;
    }
    setSaving(true);
    try {
      await updatePreferences(next);
      notify({
        tone: "good",
        message: next ? "已允许显示 NSFW 内容。" : "已开启安全模式，NSFW 内容已隐藏。",
      });
    } catch (failure) {
      notify({
        tone: "bad",
        message: failure instanceof Error ? failure.message : "保存偏好失败，请重试。",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="panel account-preferences-panel">
      <div className="panel-head account-panel-head">
        <div>
          <h2>内容显示偏好</h2>
          <p>控制是否在游戏库、收藏、最近游玩与存档列表中显示带有 NSFW 标签的游戏。</p>
        </div>
        <StatusBadge tone={allowNsfw ? "warn" : "good"}>
          {allowNsfw ? "已显示 NSFW" : "安全模式"}
        </StatusBadge>
      </div>
      <div className="panel-body">
        <label className="account-preference-toggle">
          <input
            type="checkbox"
            checked={allowNsfw}
            disabled={saving}
            onChange={(event) => void onToggleNsfw(event.target.checked)}
          />
          <span>
            <strong>显示 NSFW 内容</strong>
            <small>关闭时将默认隐藏带 NSFW 标签的游戏、最近游玩、存档列表与对应标签；直接打开游戏详情页链接仍可正常访问。</small>
          </span>
        </label>
      </div>
    </section>
  );
}
