import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Schema } from "@/lib/api/types";
import { BiosList } from "./bios-list";

afterEach(cleanup);
const item: Schema<"BiosRequirement"> = {
  key: "runtime/shared/firmware.bin", name: "firmware.bin", platformIds: ["platform"],
  coreIds: ["core-a", "core-b"], required: true, installed: true,
  filename: "installed.bin", sizeBytes: 4096, sha256: "c".repeat(64),
  requirements: [
    { coreId: "core-a", sizeBytes: 16384, sha256: "a".repeat(64), md5: null },
    { coreId: "core-b", sizeBytes: 32768, sha256: null, md5: "b".repeat(32) },
  ],
};
function show(value = item) {
  render(<BiosList items={[value]} catalog={null} onInstall={vi.fn()} onRemove={vi.fn()} />);
  fireEvent.click(screen.getByText("文件校验要求"));
}

it("keeps each core's declared requirements distinct from the installed file facts", () => {
  show();
  const installed = screen.getByText("已安装文件").parentElement!;
  expect(within(installed).getByText("4,096 字节")).toBeVisible();
  expect(within(installed).getByText(item.sha256)).toBeVisible();
  const first = screen.getByRole("region", { name: "核心 core-a 的文件校验要求" });
  expect(within(first).getByText("16,384 字节")).toBeVisible();
  expect(within(first).getByText("a".repeat(64))).toBeVisible();
  expect(within(first).queryByText("MD5")).not.toBeInTheDocument();
  expect(within(first).queryByText(item.sha256)).not.toBeInTheDocument();
  const second = screen.getByRole("region", { name: "核心 core-b 的文件校验要求" });
  expect(within(second).getByText("32,768 字节")).toBeVisible();
  expect(within(second).getByText("b".repeat(32))).toBeVisible();
  expect(within(second).queryByText("SHA-256")).not.toBeInTheDocument();
});

it("does not invent validation values or installed files when metadata is unknown", () => {
  show({ ...item, installed: false, filename: "", sizeBytes: 0, sha256: "",
    requirements: [{ coreId: "core-a", sizeBytes: null, sha256: null, md5: null }] });
  expect(screen.getByText("未声明固定大小或校验值。")).toBeVisible();
  expect(screen.queryByText("已安装文件")).not.toBeInTheDocument();
  expect(screen.queryByText(/字节|SHA-256|MD5/)).not.toBeInTheDocument();
});

it("keeps an installed incomplete archive in the action group and reports unmatched members", () => {
  show({ ...item, verification: { status: "incomplete", matchedMembers: 1, expectedMembers: 2, missingMembers: ["firmware.rom"] } });
  const group = screen.getByRole("heading", { name: "需要处理" }).closest("section")!;
  expect(within(group).getByText("已安装 · 成员不完整")).toBeVisible();
  expect(screen.getByText("包内成员匹配：1 / 2")).toBeVisible();
  expect(screen.getByText("缺少或不匹配：firmware.rom")).toBeVisible();
  expect(screen.getByText("替换文件")).toBeVisible();
});

it("filters via KPI cards and collapses large multi-platform lists by default", () => {
  const many: Schema<"BiosRequirement">[] = ["nes", "snes", "gba", "saturn"].map((platformId, index) => ({
    ...item,
    key: `bios/${platformId}.bin`,
    name: `${platformId}.bin`,
    platformIds: [platformId],
    coreIds: [`core-${platformId}`],
    installed: index >= 2,
    required: index !== 3,
    filename: index >= 2 ? `${platformId}.bin` : "",
  }));
  const catalog: Schema<"RuntimeCatalog"> = {
    platforms: [
      { id: "nes", name: "NES" },
      { id: "snes", name: "SNES" },
      { id: "gba", name: "GBA" },
      { id: "saturn", name: "Sega Saturn" },
    ],
    cores: [],
    providers: [],
    bindings: [],
  };
  render(<BiosList items={many} catalog={catalog} onInstall={vi.fn()} onRemove={vi.fn()} />);
  // 2 platforms in "需要处理" (≤3) auto-expand; clicking "当前已安装" filters down to installed items only
  const installedCard = screen.getByRole("button", { name: /当前已安装/ });
  fireEvent.click(installedCard);
  expect(installedCard).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByText("nes.bin")).not.toBeInTheDocument();
  expect(screen.getByText("gba.bin")).toBeVisible();
  expect(screen.getByText("saturn.bin")).toBeVisible();
});
