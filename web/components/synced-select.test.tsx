import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SyncedSelect } from "./synced-select";

afterEach(cleanup);

it("syncs the selected option after async options finish loading", () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <SyncedSelect
      ariaLabel="标签"
      value="tag-rpg"
      options={[]}
      loaded={false}
      emptyLabel="全部标签"
      unavailableLabel="已失效标签"
      onChange={onChange}
    />,
  );

  const select = screen.getByRole("combobox", { name: "标签" }) as HTMLSelectElement;
  expect(select.value).toBe("");

  rerender(
    <SyncedSelect
      ariaLabel="标签"
      value="tag-rpg"
      options={[
        { id: "tag-act", name: "动作" },
        { id: "tag-rpg", name: "角色扮演" },
      ]}
      loaded={true}
      emptyLabel="全部标签"
      unavailableLabel="已失效标签"
      onChange={onChange}
    />,
  );

  expect(select.value).toBe("tag-rpg");
  expect(select.selectedOptions[0]?.textContent).toBe("角色扮演");

  fireEvent.change(select, { target: { value: "" } });
  expect(onChange).toHaveBeenCalledWith("");
});

it("shows an unavailable option when loaded options do not contain the active URL value", () => {
  const onChange = vi.fn();
  render(
    <SyncedSelect
      ariaLabel="标签"
      value="tag-deleted"
      options={[{ id: "tag-rpg", name: "角色扮演" }]}
      loaded={true}
      emptyLabel="全部标签"
      unavailableLabel="已失效标签"
      onChange={onChange}
    />,
  );

  const select = screen.getByRole("combobox", { name: "标签" }) as HTMLSelectElement;
  expect(select.value).toBe("tag-deleted");
  expect(select.selectedOptions[0]?.textContent).toBe("已失效标签");

  fireEvent.change(select, { target: { value: "" } });
  expect(onChange).toHaveBeenCalledWith("");
});
