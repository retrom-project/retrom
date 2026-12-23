import { describe, expect, it, vi } from "vitest";
import {
  createPixelatedVideoRenderer,
  isSupportedYuv420Format,
  packPlaneRows,
  resolveYuvColorCoefficients,
} from "./nearest-chroma-renderer";

function evalRgb(Y: number, U: number, V: number, coeff: ReturnType<typeof resolveYuvColorCoefficients>) {
  const y = (Y / 255 - coeff.yOffset) * coeff.yScale;
  const u = U / 255 - coeff.uvOffset;
  const v = V / 255 - coeff.uvOffset;
  const clamp = (x: number) => Math.max(0, Math.min(255, Math.round(x * 255)));
  return [
    clamp(y + coeff.rv * v),
    clamp(y + coeff.gu * u + coeff.gv * v),
    clamp(y + coeff.bu * u),
  ];
}

describe("nearest-chroma-renderer helpers", () => {
  it("recognizes supported YUV 4:2:0 VideoFrame formats", () => {
    expect(isSupportedYuv420Format("NV12")).toBe(true);
    expect(isSupportedYuv420Format("I420")).toBe(true);
    expect(isSupportedYuv420Format("I420A")).toBe(true);
    expect(isSupportedYuv420Format("RGBA")).toBe(false);
    expect(isSupportedYuv420Format("I444")).toBe(false);
    expect(isSupportedYuv420Format(null)).toBe(false);
  });

  it("reconstructs exact BT.709 limited RGB for Quote red and neutral tones", () => {
    const bt709 = resolveYuvColorCoefficients({ matrix: "bt709", fullRange: false });
    const fallback = resolveYuvColorCoefficients(null);
    expect(fallback).toEqual(bt709);

    // Measured NV12 sample for Cave Story Quote red RGB(255, 68, 41) in Chromium WebRTC.
    expect(evalRgb(107, 98, 215, bt709)).toEqual([255, 66, 43]);
    // Exact limited-range neutral black & white.
    expect(evalRgb(16, 128, 128, bt709)).toEqual([0, 0, 0]);
    expect(evalRgb(235, 128, 128, bt709)).toEqual([255, 255, 255]);
  });

  it("honors explicit BT.601 and full-range color spaces", () => {
    const bt601 = resolveYuvColorCoefficients({ matrix: "smpte170m", fullRange: false });
    const full = resolveYuvColorCoefficients({ matrix: "bt709", fullRange: true });
    expect(evalRgb(16, 128, 128, bt601)).toEqual([0, 0, 0]);
    expect(evalRgb(235, 128, 128, bt601)).toEqual([255, 255, 255]);
    expect(evalRgb(0, 128, 128, full)).toEqual([0, 0, 0]);
    expect(evalRgb(255, 128, 128, full)).toEqual([255, 255, 255]);
    expect(bt601.rv).not.toBeCloseTo(full.rv, 2);
  });

  it("packs strided planes tightly while keeping tight planes zero-copy", () => {
    const tight = new Uint8Array([1, 2, 3, 4, 5, 6]);
    const scratch = new Uint8Array(6);
    const tightView = packPlaneRows(tight, 0, 3, 3, 2, scratch);
    expect(tightView.buffer).toBe(tight.buffer);
    expect(Array.from(tightView)).toEqual([1, 2, 3, 4, 5, 6]);

    const padded = new Uint8Array([
      99,
      10, 11, 12, 0, 0,
      20, 21, 22, 0, 0,
    ]);
    const packed = packPlaneRows(padded, 1, 5, 3, 2, scratch);
    expect(packed.buffer).toBe(scratch.buffer);
    expect(Array.from(packed)).toEqual([10, 11, 12, 20, 21, 22]);
  });
});

function createMockWebGl2() {
  const calls = {
    texImage2D: vi.fn(),
    texSubImage2D: vi.fn(),
    uniform1i: vi.fn(),
    uniform2f: vi.fn(),
    drawArrays: vi.fn(),
    pixelStorei: vi.fn(),
    viewport: vi.fn(),
    deleteTexture: vi.fn(),
    deleteBuffer: vi.fn(),
    deleteProgram: vi.fn(),
  };
  let nextId = 1;
  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812f,
    UNPACK_ALIGNMENT: 0x0cf5,
    UNPACK_ROW_LENGTH: 0x0cf2,
    UNSIGNED_BYTE: 0x1401,
    RGBA: 0x1908,
    R8: 0x8229,
    RED: 0x1903,
    RG8: 0x822b,
    RG: 0x8227,
    LUMINANCE: 0x1909,
    LUMINANCE_ALPHA: 0x190a,
    TRIANGLE_STRIP: 0x0005,
    createShader: vi.fn(() => ({ id: nextId++ })),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({ id: nextId++ })),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    deleteProgram: calls.deleteProgram,
    createBuffer: vi.fn(() => ({ id: nextId++ })),
    deleteBuffer: calls.deleteBuffer,
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    getAttribLocation: vi.fn(() => 0),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    getUniformLocation: vi.fn((_p: unknown, name: string) => ({ name })),
    useProgram: vi.fn(),
    uniform1i: calls.uniform1i,
    uniform2f: calls.uniform2f,
    uniform3f: vi.fn(),
    uniform4f: vi.fn(),
    createTexture: vi.fn(() => ({ id: nextId++ })),
    deleteTexture: calls.deleteTexture,
    activeTexture: vi.fn(),
    bindTexture: vi.fn(),
    texParameteri: vi.fn(),
    pixelStorei: calls.pixelStorei,
    texImage2D: calls.texImage2D,
    texSubImage2D: calls.texSubImage2D,
    viewport: calls.viewport,
    drawArrays: calls.drawArrays,
    isContextLost: vi.fn(() => false),
  };
  return { gl, calls };
}

describe("WebGL nearest-chroma renderer", () => {
  it("uploads NV12 planes with GL_NEAREST, respects visibleRect, and always closes VideoFrame", async () => {
    const { gl, calls } = createMockWebGl2();
    const canvas = document.createElement("canvas");
    canvas.getContext = vi.fn((kind: string) => (kind === "webgl2" ? gl : null)) as unknown as typeof canvas.getContext;
    const video = document.createElement("video");
    Object.defineProperty(video, "videoWidth", { value: 640 });
    Object.defineProperty(video, "videoHeight", { value: 480 });

    const close = vi.fn();
    const origVideoFrame = (globalThis as Record<string, unknown>).VideoFrame;
    class FakeVideoFrame {
      readonly format = "NV12";
      readonly codedWidth = 640;
      readonly codedHeight = 496;
      readonly visibleRect = { x: 0, y: 0, width: 640, height: 480 };
      readonly colorSpace = { matrix: "bt709", fullRange: false };
      allocationSize() { return 640 * 496 + 640 * 248; }
      async copyTo() {
        return [
          { offset: 0, stride: 640 },
          { offset: 640 * 496, stride: 640 },
        ];
      }
      close = close;
    }
    (globalThis as Record<string, unknown>).VideoFrame = FakeVideoFrame;

    try {
      const renderer = createPixelatedVideoRenderer(canvas)!;
      expect(renderer.mode).toBe("webgl");

      await renderer.paint(video);
      expect(canvas.width).toBe(640);
      expect(canvas.height).toBe(480);
      expect(close).toHaveBeenCalledTimes(1);
      expect(calls.texImage2D).toHaveBeenCalledTimes(2);
      expect(calls.uniform1i).toHaveBeenCalledWith({ name: "u_mode" }, 1);
      expect(calls.uniform2f).toHaveBeenCalledWith({ name: "u_uvScale" }, 1, 480 / 496);
      expect(calls.drawArrays).toHaveBeenCalledTimes(1);

      // Second frame reuses texture storage via texSubImage2D.
      await renderer.paint(video);
      expect(calls.texSubImage2D).toHaveBeenCalledTimes(2);
      expect(close).toHaveBeenCalledTimes(2);

      renderer.dispose();
      expect(calls.deleteTexture).toHaveBeenCalledTimes(3);
      expect(calls.deleteProgram).toHaveBeenCalledTimes(1);
    } finally {
      if (origVideoFrame === undefined) { delete (globalThis as Record<string, unknown>).VideoFrame; }
      else { (globalThis as Record<string, unknown>).VideoFrame = origVideoFrame; }
    }
  });

  it("falls back to WebGL RGBA video upload when VideoFrame copyTo fails and closes frame", async () => {
    const { gl, calls } = createMockWebGl2();
    const canvas = document.createElement("canvas");
    canvas.getContext = vi.fn((kind: string) => (kind === "webgl2" ? gl : null)) as unknown as typeof canvas.getContext;
    const video = document.createElement("video");
    Object.defineProperty(video, "videoWidth", { value: 640 });
    Object.defineProperty(video, "videoHeight", { value: 480 });

    const close = vi.fn();
    const origVideoFrame = (globalThis as Record<string, unknown>).VideoFrame;
    class FailingVideoFrame {
      readonly format = "NV12";
      readonly codedWidth = 640;
      readonly codedHeight = 480;
      readonly visibleRect = { x: 0, y: 0, width: 640, height: 480 };
      readonly colorSpace = null;
      allocationSize() { return 640 * 480 * 1.5; }
      async copyTo() { throw new Error("gpu readback denied"); }
      close = close;
    }
    (globalThis as Record<string, unknown>).VideoFrame = FailingVideoFrame;

    try {
      const renderer = createPixelatedVideoRenderer(canvas)!;
      await renderer.paint(video);
      expect(close).toHaveBeenCalledTimes(1);
      expect(calls.uniform1i).toHaveBeenCalledWith({ name: "u_mode" }, 0);
      expect(calls.texImage2D).toHaveBeenCalledWith(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
      expect(calls.drawArrays).toHaveBeenCalledTimes(1);
      renderer.dispose();
    } finally {
      if (origVideoFrame === undefined) { delete (globalThis as Record<string, unknown>).VideoFrame; }
      else { (globalThis as Record<string, unknown>).VideoFrame = origVideoFrame; }
    }
  });
});
