import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/toast-provider";
import { InputMappingSheet } from "./input-mapping-sheet";
import type { InputSchemaVariant } from "./types";

const upsertMock = vi.fn();
const deleteMock = vi.fn();

vi.mock("./api", () => ({
  upsertInputProfile: (...args: unknown[]) => upsertMock(...args),
  deleteInputProfile: (...args: unknown[]) => deleteMock(...args),
}));

const testSchema: InputSchemaVariant = {
  mode: "STANDARD_PAD",
  maxLocalPorts: 2,
  actions: [
    { id: "dpad_up", label: "方向上", group: "direction" },
    { id: "south", label: "B 键", group: "action" },
    { id: "east", label: "A 键", group: "action" },
  ],
  defaults: {
    ports: {
      "0": {
        keyboard: { dpad_up: ["KeyW"], south: ["KeyK"], east: ["KeyJ"] },
        gamepad: {
          dpad_up: [{ kind: "button", index: 12 }],
          south: [{ kind: "button", index: 0 }],
          east: [{ kind: "button", index: 1 }],
        },
      },
      "1": {
        keyboard: { dpad_up: ["ArrowUp"], south: ["Numpad2"], east: ["Numpad1"] },
        gamepad: {
          dpad_up: [{ kind: "button", index: 12 }],
          south: [{ kind: "button", index: 0 }],
          east: [{ kind: "button", index: 1 }],
        },
      },
    },
  },
};

function stubMatchMedia(matchesMobile: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation(() => ({
      matches: matchesMobile,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  stubMatchMedia(false);
});

afterEach(() => {
  cleanup();
});

describe("InputMappingSheet", () => {
  it("shows explicit conflict confirmation modal before clearing cross-port conflicting keys and saves P1+P2 together", async () => {
    const onProfilesChanged = vi.fn();
    upsertMock.mockResolvedValue({
      id: "00000000-0000-0000-0000-000000000001",
      scope: "game",
      scopeKey: "game-1",
      bindings: { ports: {} },
      extInfo: {},
      version: 1,
      createdAtMs: 1,
      updatedAtMs: 1,
    });

    render(
      <ToastProvider>
        <InputMappingSheet
          open
          onClose={vi.fn()}
          schema={testSchema}
          effective={{}}
          availableScopes={["game", "core", "global"]}
          defaultScope="game"
          coreId="snes9x"
          gameId="game-1"
          onProfilesChanged={onProfilesChanged}
        />
      </ToastProvider>,
    );

    // Click "+ 添加" on 1P B 键 (second action row)
    const addButtons = screen.getAllByRole("button", { name: "+ 添加" });
    fireEvent.click(addButtons[1]!);

    // Bind ArrowUp which conflicts with 2P 方向上 (default)
    fireEvent.keyDown(window, { code: "ArrowUp", key: "ArrowUp" });

    // Conflict dialog must appear listing 2P · 方向上
    const dialog = screen.getByRole("alertdialog", { name: "按键冲突确认" });
    expect(dialog.textContent).toContain("2P · 方向上");

    // Confirm clear and bind
    fireEvent.click(screen.getByRole("button", { name: "清空冲突键并绑定" }));

    // Switch to 2P tab (must NOT auto-save; shared draft preserves 2P empty tombstone!)
    fireEvent.click(screen.getByRole("tab", { name: /2P/ }));
    expect(upsertMock).not.toHaveBeenCalled();
    expect(screen.getByText("未绑定")).toBeTruthy();

    // Save all changes at once
    fireEvent.click(screen.getByRole("button", { name: "保存并生效" }));
    await waitFor(() => expect(upsertMock).toHaveBeenCalledOnce());

    const [scope, scopeKey, bindings] = upsertMock.mock.calls[0]!;
    expect(scope).toBe("game");
    expect(scopeKey).toBe("game-1");
    expect(bindings.ports["0"]?.keyboard?.south).toEqual(["KeyK", "ArrowUp"]);
    expect(bindings.ports["1"]?.keyboard?.dpad_up).toEqual([]);
    expect(onProfilesChanged).toHaveBeenCalledOnce();
  });

  it("does not render the editing sheet on mobile/touch viewports", () => {
    stubMatchMedia(true);
    const { container } = render(
      <ToastProvider>
        <InputMappingSheet
          open
          onClose={vi.fn()}
          schema={testSchema}
          effective={{}}
          availableScopes={["game", "core", "global"]}
          defaultScope="game"
          coreId="snes9x"
          gameId="game-1"
          onProfilesChanged={vi.fn()}
        />
      </ToastProvider>,
    );
    expect(container.textContent).toBe("");
  });
});
