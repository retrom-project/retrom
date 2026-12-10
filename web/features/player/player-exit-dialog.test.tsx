import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PlayerExitDialog } from "./player-exit-dialog";
afterEach(cleanup);
function controller() {
  return { open: true, active: true, opening: false, busy: false, saveState: "idle" as const, request: vi.fn(async () => {}), cancel: vi.fn(async () => {}), save: vi.fn(async () => {}), confirm: vi.fn(async () => {}), dismiss: vi.fn(() => true) };
}
it.each([false, true])("native menu exposes data sync instead of instant capture (immersive=%s)", (immersive) => {
  const controls = controller();
  render(<PlayerExitDialog immersive={immersive} native available draft={false} controller={controls} />);
  expect(screen.queryByRole("button", { name: "创建存档" })).not.toBeInTheDocument();
  expect(screen.getByText(/不保存当前画面的即时进度/u)).toBeVisible();
  const sync = screen.getByRole("button", { name: "同步存档" });
  expect(sync).toBeEnabled();
  fireEvent.click(sync);
  expect(controls.save).toHaveBeenCalledOnce();
  expect(controls.confirm).not.toHaveBeenCalled();
});
it("offers retry for the durable native draft even when Runtime has no new export", () => {
  const controls = controller();
  render(<PlayerExitDialog immersive={false} native available={false} draft controller={controls} />);
  const retry = screen.getByRole("button", { name: "重试同步存档" });
  expect(retry).toBeEnabled();
  fireEvent.click(retry);
  expect(controls.save).toHaveBeenCalledOnce();
});
it.each([false, true])("a game that ended itself offers a restart instead of a save action (immersive=%s)", (immersive) => {
  const controls = controller();
  const restart = vi.fn();
  render(<PlayerExitDialog immersive={immersive} native available={false} draft={false} controller={controls} onRestart={restart} />);
  expect(screen.queryByRole("button", { name: "同步存档" })).not.toBeInTheDocument();
  expect(screen.getByText(/游戏已自行结束/u)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "重新启动游戏" }));
  expect(restart).toHaveBeenCalledOnce();
  expect(controls.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "退出游戏" }));
  expect(controls.confirm).toHaveBeenCalledOnce();
});

it("exposes gamepad-friendly emulator settings in immersive game menu without shifting exit button order", () => {
  const controls = controller();
  const onVolume = vi.fn();
  const onMute = vi.fn();
  const onRenderingMode = vi.fn();
  render(
    <PlayerExitDialog
      immersive
      native={false}
      available
      draft={false}
      controller={controls}
      emulatorSettings={{
        capabilities: { nativeSettings: true, volume: true, videoModes: ["pixel", "smooth", "original"], standardGamepad: true },
        volume: 0.5,
        muted: false,
        renderingMode: "pixel",
        onVolume,
        onMute,
        onRenderingMode,
      }}
    />,
  );
  const buttons = screen.getAllByRole("button");
  expect(buttons.map((b) => b.textContent)).toEqual(["取消", "创建存档", "退出游戏", "模拟器设置"]);
  fireEvent.click(screen.getByRole("button", { name: "模拟器设置" }));
  const settingsDialog = screen.getByRole("dialog", { name: "模拟器设置" });
  expect(settingsDialog).toBeVisible();
  fireEvent.keyDown(settingsDialog, { key: "ArrowRight" });
  expect(onRenderingMode).toHaveBeenCalledWith("smooth");
  fireEvent.keyDown(settingsDialog, { key: "ArrowDown" });
  fireEvent.keyDown(settingsDialog, { key: "ArrowRight" });
  expect(onVolume).toHaveBeenCalledWith(0.6);
  fireEvent.keyDown(settingsDialog, { key: "ArrowDown" });
  fireEvent.keyDown(settingsDialog, { key: "ArrowLeft" });
  expect(onMute).toHaveBeenCalledOnce();
  fireEvent.keyDown(settingsDialog, { key: "Escape" });
  expect(screen.getByRole("dialog", { name: "游戏菜单" })).toBeVisible();
  expect(controls.cancel).not.toHaveBeenCalled();
});
