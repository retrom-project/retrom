import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoomsLobby } from "./rooms-lobby";

const state = vi.hoisted(() => ({ phone: false }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/features/auth/auth-provider", () => ({
  useAuth: () => ({ context: { user: { id: "user-1" } } }),
}));
vi.mock("@/lib/use-phone-layout", () => ({
  usePhoneLayout: () => state.phone,
}));
vi.mock("@/components/toast-provider", () => ({
  useToast: () => ({ notify: vi.fn() }),
}));
vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(async () => ({ data: { items: [] } })),
    POST: vi.fn(),
    DELETE: vi.fn(),
  },
  result: <T,>(res: { data: T }) => res.data,
}));

beforeEach(() => {
  state.phone = false;
});

afterEach(cleanup);

describe("RoomsLobby refresh control", () => {
  it("shows the explicit refresh button on desktop and hides it on mobile where pull-to-refresh is active", async () => {
    const view = render(<RoomsLobby />);
    expect(await screen.findByRole("button", { name: "刷新列表" })).toBeVisible();

    state.phone = true;
    view.rerender(<RoomsLobby />);
    expect(screen.queryByRole("button", { name: "刷新列表" })).not.toBeInTheDocument();
  });
});
