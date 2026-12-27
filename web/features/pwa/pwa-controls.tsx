"use client";
import { useEffect, useState } from "react";
import { FeedbackBanner, StatusBadge } from "@/components/ui";
import { useToast } from "@/components/toast-provider";
import type { StatusTone } from "@/lib/status";
import { usePwa } from "./pwa-provider";

const RECONNECTED_BANNER_MS = 2800;

/** Connection and update notices float above the page so they never push its layout down. */
export function PwaNotice() {
  const pwa = usePwa();
  const online = pwa?.online ?? true;
  const [tracking, setTracking] = useState({ lastOnline: online, reconnected: false });
  if (tracking.lastOnline !== online) {
    setTracking({ lastOnline: online, reconnected: !tracking.lastOnline && online });
  }
  useEffect(() => {
    if (!tracking.reconnected) {
      return;
    }
    const timer = window.setTimeout(() => {
      setTracking((current) => (current.reconnected ? { ...current, reconnected: false } : current));
    }, RECONNECTED_BANNER_MS);
    return () => window.clearTimeout(timer);
  }, [tracking.reconnected]);
  if (!pwa) { return null; }
  if (!pwa.online) {
    return <div className="pwa-floating"><FeedbackBanner tone="info">当前网络已断开。启动游戏和同步存档需要恢复连接。</FeedbackBanner></div>;
  }
  if (tracking.reconnected) {
    return <div className="pwa-floating"><FeedbackBanner tone="good">网络已恢复连接。</FeedbackBanner></div>;
  }
  if (!pwa.update) { return null; }
  return <div className="pwa-floating"><FeedbackBanner tone="info"><div className="pwa-notice">
    <span>{pwa.updateMessage || "Retrom 有新版本，可在结束游玩后点击更新。"}</span>
    <button className="button secondary" type="button" disabled={pwa.updating} onClick={() => void pwa.applyUpdate()}>{pwa.updating ? "正在更新…" : "点击更新"}</button>
  </div></FeedbackBanner></div>;
}

export function PwaSettings() {
  const pwa = usePwa();
  if (!pwa) { return null; }
  const guide = installationGuide(pwa);
  const status = applicationStatus(pwa);
  const canCheckUpdate = pwa.secure && pwa.offlineSupported;
  const canInstall = !pwa.installed && pwa.secure && pwa.available;
  return <section className="panel pwa-settings" aria-labelledby="pwa-heading">
    <div className="panel-head account-panel-head">
      <div><h2 id="pwa-heading">Retrom 应用</h2><p>从桌面或主屏幕打开自己的游戏库。</p></div>
      {canCheckUpdate || canInstall ? <div className="account-panel-actions">
        {canCheckUpdate ? <UpdateCheckButton pwa={pwa} /> : null}
        {canInstall ? <button className="button" type="button" disabled={pwa.busy} onClick={() => void pwa.install()}>{pwa.busy ? "正在打开安装提示…" : "安装 Retrom"}</button> : null}
      </div> : null}
    </div>
    <dl className="account-facts pwa-facts">
      <div>
        <dt>应用状态</dt>
        <dd><StatusBadge tone={status.tone}>{status.label}</StatusBadge></dd>
      </div>
      <div>
        <dt>{pwa.installed ? "打开方式" : "安装方式"}</dt>
        <dd className="account-fact-text">{guide}</dd>
      </div>
      <div>
        <dt>联网说明</dt>
        <dd className="account-fact-text is-muted">游玩和同步存档需要连接服务器。安装后仍使用当前游戏库。</dd>
      </div>
    </dl>
    {pwa.message ? <div className="pwa-status-wrap"><p className="account-status-note" role="status">{pwa.message}</p></div> : null}
  </section>;
}

function UpdateCheckButton({ pwa }: { pwa: NonNullable<ReturnType<typeof usePwa>> }) {
  const { notify } = useToast();
  const [checking, setChecking] = useState(false);
  async function checkUpdate() {
    if (checking) { return; }
    setChecking(true);
    try {
      const result = await pwa.checkUpdate();
      const messages = {
        current: "当前已经是最新版本了。",
        installing: "正在准备更新，请稍候。",
        available: "发现新版本，请点击顶部的“点击更新”。",
        failed: "检查更新失败，请稍后重试。",
      };
      notify({ tone: result === "failed" ? "bad" : "good", message: messages[result] });
    } finally { setChecking(false); }
  }
  return <button className="button secondary" type="button" disabled={!pwa.online || checking} onClick={() => void checkUpdate()}>{checking ? "正在检查…" : "检查更新"}</button>;
}

function applicationStatus(pwa: NonNullable<ReturnType<typeof usePwa>>): { tone: StatusTone; label: string } {
  if (pwa.installed) { return { tone: "good", label: "已安装" }; }
  if (!pwa.secure) { return { tone: "warn", label: "需 HTTPS" }; }
  if (pwa.available) { return { tone: "info", label: "可安装" }; }
  return { tone: "neutral", label: "浏览器打开" };
}

function installationGuide(pwa: NonNullable<ReturnType<typeof usePwa>>) {
  if (pwa.installed) { return "可以从设备上的 Retrom 图标打开应用。"; }
  if (!pwa.secure) { return "当前连接不支持安装，请通过 HTTPS 地址打开 Retrom。"; }
  if (pwa.ios) { return "在浏览器中打开分享菜单，选择“添加到主屏幕”；如有“作为 Web App 打开”选项，请将其开启。"; }
  if (pwa.available) { return "安装后以独立窗口打开，方便随时回来继续游玩。"; }
  return "如浏览器提供“安装应用”或“添加到主屏幕”，可通过浏览器菜单安装。";
}
