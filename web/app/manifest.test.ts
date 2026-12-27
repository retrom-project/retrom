import { describe, expect, it } from "vitest";
import manifest from "./manifest";

describe("PWA web app manifest", () => {
  it("declares standalone app metadata and in-scope player shortcuts", () => {
    const data = manifest();
    expect(data.display).toBe("standalone");
    expect(data.scope).toBe("/");
    expect(data.start_url).toBe("/");
    expect(data.icons?.filter((icon) => icon.purpose === "maskable").map((icon) => icon.sizes)).toEqual([
      "192x192",
      "512x512",
    ]);
    expect(data.shortcuts).toBeDefined();
    expect(data.shortcuts?.map((item) => item.url)).toEqual([
      "/library",
      "/recent",
      "/favorites",
      "/saves",
    ]);
    for (const shortcut of data.shortcuts ?? []) {
      expect(shortcut.url.startsWith("/")).toBe(true);
      expect(shortcut.url.startsWith("/admin")).toBe(false);
      expect(shortcut.icons?.[0]?.src).toBe("/pwa/icons/icon-192.png");
    }
  });
});
