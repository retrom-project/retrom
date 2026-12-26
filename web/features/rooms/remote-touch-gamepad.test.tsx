import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RemoteTouchGamepad } from "./remote-touch-gamepad";

describe("RemoteTouchGamepad", () => {
  afterEach(cleanup);

  it("emits virtual button press and release events with multi-pointer support", () => {
    const onButtonChange = vi.fn();
    render(<RemoteTouchGamepad visible suppressed={false} onButtonChange={onButtonChange} />);

    const up = screen.getByRole("button", { name: "方向上" });
    const a = screen.getByRole("button", { name: "按键 A" });

    fireEvent.pointerDown(up, { pointerId: 1 });
    fireEvent.pointerDown(a, { pointerId: 2 });
    expect(onButtonChange).toHaveBeenNthCalledWith(1, 12, true);
    expect(onButtonChange).toHaveBeenNthCalledWith(2, 0, true);

    fireEvent.pointerUp(up, { pointerId: 1 });
    expect(onButtonChange).toHaveBeenNthCalledWith(3, 12, false);

    fireEvent.pointerCancel(a, { pointerId: 2 });
    expect(onButtonChange).toHaveBeenNthCalledWith(4, 0, false);
  });

  it("releases all held buttons when suppressed or unmounted", () => {
    const onButtonChange = vi.fn();
    const view = render(<RemoteTouchGamepad visible suppressed={false} onButtonChange={onButtonChange} />);

    fireEvent.pointerDown(screen.getByRole("button", { name: "按键 B" }), { pointerId: 3 });
    expect(onButtonChange).toHaveBeenLastCalledWith(1, true);

    view.rerender(<RemoteTouchGamepad visible suppressed onButtonChange={onButtonChange} />);
    expect(onButtonChange).toHaveBeenLastCalledWith(1, false);
    expect(screen.queryByRole("group", { name: "联机虚拟手柄" })).toBeNull();
  });
});
