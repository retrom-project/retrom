import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UserTable } from "./user-table";
import type { Schema } from "@/lib/api/types";

afterEach(cleanup);

function makeUser(overrides: Partial<Schema<"User">> = {}): Schema<"User"> {
  return {
    id: "u1",
    username: "alice",
    displayName: "Alice",
    role: "admin",
    status: "active",
    version: 1,
    createdAtMs: 1_766_640_000_000,
    lastLoginAtMs: 1_766_640_000_000,
    allowNsfw: false,
    ...overrides,
  };
}

it("centers the role column header and role badge cells for both admins and ordinary users", () => {
  const { container } = render(
    <UserTable
      users={[
        makeUser({ id: "u1", username: "admin", displayName: "Admin", role: "admin" }),
        makeUser({ id: "u2", username: "player", displayName: "Player", role: "user", lastLoginAtMs: null }),
      ]}
      onEdit={vi.fn()}
    />,
  );

  const roleHeader = screen.getByRole("columnheader", { name: "角色" });
  expect(roleHeader).toHaveClass("user-role-col");

  const roleCells = container.querySelectorAll('tbody td[data-label="角色"]');
  expect(roleCells).toHaveLength(2);
  for (const cell of roleCells) {
    expect(cell).toHaveClass("user-role-col");
    expect(cell.querySelector(".user-role-badge > .user-role-badge-label")).not.toBeNull();
  }
  expect(screen.getByText("管理员")).toBeInTheDocument();
  expect(screen.getByText("普通用户")).toBeInTheDocument();
  expect(screen.getByText("从未登录")).toBeInTheDocument();
});
