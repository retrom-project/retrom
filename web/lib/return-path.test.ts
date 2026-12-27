import { afterEach, expect, it } from "vitest";
import {
  canPopGameReturn,
  consumeInAppGameReturn,
  readGameReturnPath,
  rememberGameReturnPath,
  returnBackLabel,
  safeReturnPath,
} from "./return-path";

afterEach(() => {
  consumeInAppGameReturn();
  window.sessionStorage.clear();
});

it("accepts only safe same-origin browse paths", () => {
  expect(safeReturnPath("/library?platformInstanceId=gba&offset=48")).toBe(
    "/library?platformInstanceId=gba&offset=48",
  );
  expect(safeReturnPath("https://evil.example/library")).toBe("/library");
  expect(safeReturnPath("//evil.example/library")).toBe("/library");
  expect(safeReturnPath("/login?next=/")).toBe("/library");
  expect(safeReturnPath("/play/abc")).toBe("/library");
});

it("stores and restores return context scoped to the exact gameId", () => {
  rememberGameReturnPath("game-1", "/favorites?sort=title&offset=24");
  expect(readGameReturnPath("game-1")).toBe("/favorites?sort=title&offset=24");
  expect(readGameReturnPath("game-2")).toBe("/library");
});

it("maps known return paths to concise labels", () => {
  expect(returnBackLabel("/")).toBe("首页");
  expect(returnBackLabel("/me")).toBe("我的");
  expect(returnBackLabel("/rooms")).toBe("联机");
  expect(returnBackLabel("/games/abc")).toBe("游戏详情");
  expect(returnBackLabel("/library?platformInstanceId=gba")).toBe("游戏库");
  expect(returnBackLabel("/favorites?folderId=abc")).toBe("我的收藏");
  expect(returnBackLabel("/recent")).toBe("最近游玩");
  expect(returnBackLabel("/saves")).toBe("我的存档");
});

it("tracks in-app return origins separately from persisted sessionStorage", () => {
  window.history.pushState(null, "", "/library?platformInstanceId=nes");
  rememberGameReturnPath("game-1", "/library?platformInstanceId=nes");
  expect(canPopGameReturn("game-1", "/library?platformInstanceId=nes")).toBe(true);
  expect(canPopGameReturn("game-2", "/library?platformInstanceId=nes")).toBe(false);
  consumeInAppGameReturn();
  expect(canPopGameReturn("game-1", "/library?platformInstanceId=nes")).toBe(false);
});
