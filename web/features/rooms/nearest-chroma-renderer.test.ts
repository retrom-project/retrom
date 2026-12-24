import { describe, expect, it, vi } from "vitest";
import {
  CHROMA_DECONV_WEIGHTS,
  createPixelatedVideoRenderer,
  deconvolveChromaBlock,
  shouldDeconvolveChroma,
} from "./nearest-chroma-renderer";

describe("chroma deconvolution kernel", () => {
  it("keeps uniform chroma regions completely unchanged", () => {
    const sum =
      CHROMA_DECONV_WEIGHTS.center2d +
      4 * CHROMA_DECONV_WEIGHTS.cardinal2d +
      4 * CHROMA_DECONV_WEIGHTS.diagonal2d;
    expect(sum).toBeCloseTo(1, 6);

    const uniform: [number, number] = [-0.25, 0.45];
    const [cb, cr] = deconvolveChromaBlock(
      uniform,
      [uniform, uniform, uniform, uniform],
      [uniform, uniform, uniform, uniform],
    );
    expect(cb).toBeCloseTo(uniform[0], 6);
    expect(cr).toBeCloseTo(uniform[1], 6);
  });

  it("restores 98.4% chroma on a 1-source-pixel horizontal line blurred by YUV 4:2:0 bilinear", () => {
    // True 1px horizontal red bar: C(x, 0) = 1.0, C(x, +-1) = 0.0.
    // After 4:2:0 bilinear blur [1/8, 3/4, 1/8] vertically:
    // center row = 0.75, top & bottom rows = 0.125.
    const center: [number, number] = [0, 0.75];
    const leftRight: [number, number] = [0, 0.75];
    const topBottom: [number, number] = [0, 0.125];
    const [, cr] = deconvolveChromaBlock(
      center,
      [leftRight, leftRight, topBottom, topBottom],
      [topBottom, topBottom, topBottom, topBottom],
    );
    expect(cr).toBeCloseTo(63 / 64, 5);
  });

  it("cancels pink chroma bleed on the adjacent white pixel next to a 1px red line", () => {
    // White neighbor above a 1px red line has bilinear bleed = 0.125 across row y=-1,
    // 0.75 at row y=0 (below), and 0 at row y=-2 (above).
    const whiteNeighbor: [number, number] = [0, 0.125];
    const redRowBelow: [number, number] = [0, 0.75];
    const cleanAbove: [number, number] = [0, 0];
    const [, cr] = deconvolveChromaBlock(
      whiteNeighbor,
      [whiteNeighbor, whiteNeighbor, cleanAbove, redRowBelow],
      [cleanAbove, cleanAbove, redRowBelow, redRowBelow],
    );
    expect(cr).toBeCloseTo(1 / 32, 5);
  });
});

function createMockWebGl() {
  const calls = {
    texImage2D: vi.fn(),
    texParameteri: vi.fn(),
    uniform1i: vi.fn(),
    uniform2f: vi.fn(),
    drawArrays: vi.fn(),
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
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    UNSIGNED_BYTE: 0x1401,
    RGBA: 0x1908,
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
    createTexture: vi.fn(() => ({ id: nextId++ })),
    deleteTexture: calls.deleteTexture,
    activeTexture: vi.fn(),
    bindTexture: vi.fn(),
    texParameteri: calls.texParameteri,
    texImage2D: calls.texImage2D,
    viewport: calls.viewport,
    drawArrays: calls.drawArrays,
    isContextLost: vi.fn(() => false),
  };
  return { gl, calls };
}

describe("WebGL zero-copy chroma-deconvolution renderer", () => {
  it("uploads video directly to a GL_LINEAR texture and renders synchronously with zero readback", () => {
    const { gl, calls } = createMockWebGl();
    const canvas = document.createElement("canvas");
    const getContext = vi.fn((kind: string) => (kind === "webgl2" ? gl : null));
    canvas.getContext = getContext as unknown as typeof canvas.getContext;
    const video = document.createElement("video");
    Object.defineProperty(video, "videoWidth", { value: 640, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 480, configurable: true });

    const renderer = createPixelatedVideoRenderer(canvas)!;
    expect(renderer.mode).toBe("webgl");
    expect(getContext).toHaveBeenCalledWith(
      "webgl2",
      expect.not.objectContaining({ desynchronized: true }),
    );
    expect(calls.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    expect(calls.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    renderer.paint(video);
    expect(canvas.width).toBe(640);
    expect(canvas.height).toBe(480);
    expect(calls.texImage2D).toHaveBeenCalledWith(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    expect(calls.uniform2f).toHaveBeenCalledWith({ name: "u_texSize" }, 640, 480);
    expect(calls.uniform1i).toHaveBeenCalledWith({ name: "u_deconv" }, 1);
    expect(calls.drawArrays).toHaveBeenCalledWith(gl.TRIANGLE_STRIP, 0, 4);

    // Explicit chromaAligned2x overrides resolution heuristics (supports vertical 448x768 and skips non-2x 854x480).
    expect(shouldDeconvolveChroma(448, 768, true)).toBe(true);
    expect(shouldDeconvolveChroma(854, 480, false)).toBe(false);
    expect(shouldDeconvolveChroma(640, 480)).toBe(true);
    expect(shouldDeconvolveChroma(960, 544)).toBe(true);
    expect(shouldDeconvolveChroma(448, 768)).toBe(true);
    expect(shouldDeconvolveChroma(1280, 720)).toBe(false);
    Object.defineProperty(video, "videoWidth", { value: 1280, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 720, configurable: true });
    renderer.paint(video, false);
    expect(calls.uniform1i).toHaveBeenCalledWith({ name: "u_deconv" }, 0);

    renderer.dispose();
    expect(calls.deleteTexture).toHaveBeenCalledTimes(1);
    expect(calls.deleteBuffer).toHaveBeenCalledTimes(1);
    expect(calls.deleteProgram).toHaveBeenCalledTimes(1);
  });

  it("handles webglcontextlost and recovers on webglcontextrestored", () => {
    const { gl, calls } = createMockWebGl();
    const canvas = document.createElement("canvas");
    canvas.getContext = vi.fn((kind: string) => (kind === "webgl2" ? gl : null)) as unknown as typeof canvas.getContext;
    const video = document.createElement("video");
    Object.defineProperty(video, "videoWidth", { value: 640, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 480, configurable: true });

    const renderer = createPixelatedVideoRenderer(canvas)!;
    const lostEvent = new Event("webglcontextlost", { cancelable: true });
    canvas.dispatchEvent(lostEvent);
    expect(lostEvent.defaultPrevented).toBe(true);

    renderer.paint(video);
    expect(calls.drawArrays).not.toHaveBeenCalled();

    canvas.dispatchEvent(new Event("webglcontextrestored"));
    renderer.paint(video);
    expect(calls.drawArrays).toHaveBeenCalledTimes(1);
    renderer.dispose();
  });
});
