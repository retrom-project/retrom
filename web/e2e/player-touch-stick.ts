import {expect, test, type Frame, type Page} from "@playwright/test";
import {nesPlayerCounter} from "./nes-playback";
import {revealPlayerControls} from "./clean-refactor-support";

/** Exercise live stick-mode switching in the real provider without restarting the session. */
export async function verifyTouchStickMode(page: Page, frame: Frame): Promise<Frame> {
  if (test.info().project.name !== "chrome-mobile") {return frame;}
  const before = await nesPlayerCounter(frame);
  await openMenu(page);
  const floating = page.getByRole("menuitem", {name: "摇杆模式：浮动摇杆", exact: true});
  await expect(floating).toBeVisible();
  await floating.click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  const fixed = page.getByRole("menuitem", {name: "摇杆模式：固定摇杆", exact: true});
  await expect(fixed).toBeVisible();
  await expect(page.getByText("下次进入游戏生效", {exact: true})).toHaveCount(0);
  expect(frame.isDetached()).toBe(false);
  expect(await nesPlayerCounter(frame)).toBe(before);
  await page.screenshot({path: test.info().outputPath("touch-stick-applied.png")});
  await page.locator(".player-menu-backdrop").click({position: {x: 10, y: 10}});
  await expect(page.locator(".player-pause-overlay")).toHaveCount(0);
  return frame;
}

async function openMenu(page: Page) {
  await revealPlayerControls(page);
  await page.getByRole("button", {name: "更多操作", exact: true}).click();
  await expect(page.getByRole("menu", {name: "Player 更多操作"})).toBeVisible();
  await expect(page.locator(".player-pause-overlay")).toBeVisible();
}
