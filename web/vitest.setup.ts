import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { clearListScrollCache } from "@/lib/list-scroll-cache";
import { clearRuntimeCatalogCache } from "@/lib/runtime-catalog-cache";
import { clearViewCache } from "@/lib/view-cache";

afterEach(() => {
  clearRuntimeCatalogCache();
  clearListScrollCache();
  clearViewCache();
});

// jsdom has no layout engine or ResizeObserver; components observing size receive no resize notifications in unit tests.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
