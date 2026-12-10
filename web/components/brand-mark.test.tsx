import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BrandMark } from "./brand-mark";

describe("BrandMark", () => {
  it("renders decorative tile SVGs with distinct gradient ids across instances", () => {
    const { container } = render(
      <>
        <BrandMark />
        <BrandMark className="custom-mark" />
      </>,
    );
    const marks = container.querySelectorAll("span[aria-hidden='true']");
    expect(marks).toHaveLength(2);
    expect(marks[0]?.className).toBe("brand-mark");
    expect(marks[1]?.className).toBe("custom-mark");
    const gradientIds = Array.from(container.querySelectorAll("linearGradient, radialGradient"))
      .map((node) => node.getAttribute("id"))
      .filter(Boolean);
    expect(gradientIds).toHaveLength(6);
    expect(new Set(gradientIds).size).toBe(6);
  });

  it("renders monochrome glyph variant for subtle fallbacks", () => {
    const { container } = render(<BrandMark variant="glyph" className="fallback-mark" />);
    const mark = container.querySelector("span.fallback-mark[aria-hidden='true']");
    expect(mark?.querySelector("svg")?.getAttribute("viewBox")).toBe("7 13 50 38");
    expect(container.querySelectorAll("linearGradient")).toHaveLength(0);
  });
});
