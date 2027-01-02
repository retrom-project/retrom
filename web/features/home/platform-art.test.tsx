import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { platformCategory } from "@/features/directories/platform-category";
import { recommendedDirectoryTemplates } from "@/features/directories/recommended-directory-templates";
import { platformArt, platformArtwork } from "./platform-art";
import { HomePlatformArt } from "./home-platform-art";

afterEach(cleanup);
it("serves distinct real local SVG files for every mapped platform, including visual novels and WOLF", () => {
  expect(platformArt("atom")).toBe("/images/platforms/atom.svg");
  expect(platformArt("fds")).toBe("/images/platforms/fds.svg");
  expect(platformArt("kirikiri")).toBe("/images/platforms/kirikiri.svg");
  expect(platformArt("renpy")).toBe("/images/platforms/renpy.svg");
  expect(platformArt("siglus")).toBe("/images/platforms/siglus.svg");
  expect(platformArt("catsystem2")).toBe("/images/platforms/catsystem2.svg");
  expect(platformArt("love2d")).toBe("/images/platforms/love2d.svg");
  expect(platformArt("wolf")).toBe("/images/platforms/wolf.svg");
  expect(platformArt("livemaker")).toBe("/images/platforms/livemaker.svg");
  expect(platformArt("mrp")).toBe("/images/platforms/mrp.svg");
  expect(platformArt("symbian")).toBe("/images/platforms/symbian.svg");
  expect(platformArt("lavax")).toBe("/images/platforms/lavax.svg");
  expect(platformArt("gamecube")).toBe("/images/platforms/gamecube.svg");
  expect(platformArt("wii")).toBe("/images/platforms/wii.svg");
  expect(platformArt("qlie")).toBe("/images/platforms/qlie.svg");
  expect(platformArt("n2system")).toBe("/images/platforms/n2system.svg");
  expect(platformArt("majiro")).toBe("/images/platforms/majiro.svg");
  expect(platformArt("nexas")).toBe("/images/platforms/nexas.svg");
  expect(platformArt("advhd")).toBe("/images/platforms/advhd.svg");
  const requiredPlatforms = new Set([
    ...Object.keys(platformCategory),
    ...recommendedDirectoryTemplates.map(([platformId]) => platformId),
  ]);
  const missingArtwork = [...requiredPlatforms].filter((id) => platformArt(id) === null).sort();
  expect(missingArtwork).toEqual([]);
  const assets = Object.values(platformArtwork);
  expect(new Set(assets).size).toBe(assets.length);
  let totalBytes = 0;
  for (const asset of assets) {
    const source = readFileSync(resolve("public/images/platforms", `${asset}.svg`));
    expect(source.toString()).toContain("<svg");
    expect(source.byteLength).toBeLessThanOrEqual(4096);
    totalBytes += source.byteLength;
  }
  expect(totalBytes).toBeLessThanOrEqual(128 * 1024);
});

it("never requests a guessed asset for an unknown platform", () => {
  expect(platformArt("unrecognized-platform")).toBeNull();
  const view = render(<HomePlatformArt platformId="unrecognized-platform" />);
  expect(view.container.querySelector("img")).toBeNull();
  expect(view.container.querySelector("svg")).toBeInTheDocument();
  expect(view.container.firstElementChild).toHaveClass("home-platform-art");
});

it("keeps the same artwork slot if a known local image fails to load", () => {
  const view = render(<HomePlatformArt platformId="atom" />);
  const image = view.container.querySelector("img")!;
  expect(new URL(image.src).pathname).toBe("/images/platforms/atom.svg");
  fireEvent.error(image);
  expect(view.container.querySelector("img")).toBeNull();
  expect(view.container.querySelector("svg")).toBeInTheDocument();
  expect(view.container.firstElementChild).toHaveClass("home-platform-art");
});
