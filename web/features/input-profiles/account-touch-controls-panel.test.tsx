import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/toast-provider";
import type { Schema } from "@/lib/api/types";
import { AccountTouchControlsPanel } from "./account-touch-controls-panel";
import type { UserInputProfile } from "./types";

const patchMock = vi.fn();
const deleteMock = vi.fn();

vi.mock("./api", () => ({
  patchInputProfileExtInfo: (...args: unknown[]) => patchMock(...args),
  deleteInputProfile: (...args: unknown[]) => deleteMock(...args),
}));

const testCatalog = {
  cores: [
    { id: "fceumm", name: "NES (FCEUmm)" },
    { id: "kirikiri2", name: "KiriKiri2" },
  ],
} as unknown as Schema<"RuntimeCatalog">;

function makeProfile(overrides: Partial<UserInputProfile>): UserInputProfile {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    scope: "core",
    scopeKey: "fceumm",
    bindings: { ports: {} },
    extInfo: {},
    version: 1,
    createdAtMs: 1,
    updatedAtMs: 1,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  patchMock.mockResolvedValue(makeProfile({}));
  deleteMock.mockResolvedValue(undefined);
});

afterEach(cleanup);

describe("AccountTouchControlsPanel", () => {
  it("updates global defaults and adds core overrides on any device", async () => {
    const onReload = vi.fn(async () => {});
    render(
      <ToastProvider>
        <AccountTouchControlsPanel
          profiles={[]}
          loading={false}
          catalog={testCatalog}
          onReload={onReload}
        />
      </ToastProvider>,
    );

    fireEvent.change(screen.getByLabelText("默认虚拟手柄"), { target: { value: "off" } });
    await waitFor(() => expect(patchMock).toHaveBeenCalledWith("global", "default", {
      touch: { gamepadEnabled: false },
    }));

    fireEvent.change(screen.getByLabelText("默认摇杆模式"), { target: { value: "FIXED" } });
    await waitFor(() => expect(patchMock).toHaveBeenCalledWith("global", "default", {
      touch: { stickMode: "FIXED" },
    }));

    fireEvent.change(screen.getByLabelText("选择要添加触控覆盖的核心"), { target: { value: "kirikiri2" } });
    fireEvent.change(screen.getByLabelText("新增核心虚拟手柄设置"), { target: { value: "off" } });
    fireEvent.click(screen.getByRole("button", { name: "添加覆盖" }));
    await waitFor(() => expect(patchMock).toHaveBeenCalledWith("core", "kirikiri2", {
      touch: { gamepadEnabled: false },
    }));
    expect(onReload).toHaveBeenCalledTimes(3);
  });

  it("resets only extInfo without touching PC keybindings on the same row", async () => {
    const onReload = vi.fn(async () => {});
    const coreProfile = makeProfile({
      id: "00000000-0000-0000-0000-000000000002",
      scope: "core",
      scopeKey: "fceumm",
      coreName: "NES (FCEUmm)",
      bindings: { ports: { "0": { keyboard: { south: ["KeyP"] } } } },
      extInfo: { touch: { gamepadEnabled: false, stickMode: "FIXED" } },
    });

    render(
      <ToastProvider>
        <AccountTouchControlsPanel
          profiles={[coreProfile]}
          loading={false}
          catalog={testCatalog}
          onReload={onReload}
        />
      </ToastProvider>,
    );

    expect(screen.getByText("核心 · NES (FCEUmm)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重置" }));
    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith("core", "fceumm", "extInfo"));
    expect(onReload).toHaveBeenCalledOnce();
  });
});
