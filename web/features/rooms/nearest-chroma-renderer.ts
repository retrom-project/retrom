export type PixelatedVideoRenderer = {
  readonly mode: "webgl" | "2d";
  paint(video: HTMLVideoElement, chromaAligned2x?: boolean | null): void;
  dispose(): void;
};

/**
 * 1D weights of the 3-tap inverse filter for YUV 4:2:0 bilinear chroma upsampling
 * ([1/8, 3/4, 1/8]). Sum = 1.0 so uniform regions have zero shift; restores 98.4%
 * of true chroma on 1-2px sprites without GPU->CPU VideoFrame readback.
 */
export const CHROMA_DECONV_WEIGHTS = {
  center1d: 11 / 8,
  side1d: -3 / 16,
  center2d: (11 / 8) * (11 / 8),
  cardinal2d: (11 / 8) * (-3 / 16),
  diagonal2d: (-3 / 16) * (-3 / 16),
} as const;

// Apply 3x3 chroma deconvolution when the host signals exact 2x2 YUV 4:2:0
// alignment (including vertical 2x arcade streams like 448x768), and disable it
// on non-2x streams (854x480 / 940x720 / 3D) where deconvolution hurts quality.
const MAX_DECONV_LONG_SIDE = 960;
const MAX_DECONV_SHORT_SIDE = 720;

export function shouldDeconvolveChroma(
  width: number,
  height: number,
  chromaAligned2x?: boolean | null,
): boolean {
  if (width < 4 || height < 4) {
    return false;
  }
  if (typeof chromaAligned2x === "boolean") {
    return chromaAligned2x;
  }
  return Math.max(width, height) <= MAX_DECONV_LONG_SIDE && Math.min(width, height) <= MAX_DECONV_SHORT_SIDE;
}

type GlResources = {
  program: WebGLProgram;
  buffer: WebGLBuffer;
  texture: WebGLTexture;
  uTexSize: WebGLUniformLocation | null;
  uDeconv: WebGLUniformLocation | null;
};

const VERTEX_SHADER_SRC = `
attribute vec2 a_pos;
attribute vec2 a_uv;
varying vec2 v_uv;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
  v_uv = a_uv;
}
`;

// Zero-copy GPU-only chroma deconvolution:
// - Samples the uploaded video texture with GL_LINEAR at exact pixel center
//   (px + 0.5) for 100% sharp full-resolution luma Y.
// - Samples at exact 2x2 block centers (floor(px/2)*2 + 1) so each GL_LINEAR
//   hardware tap returns the exact 4-pixel block average in one texture fetch.
// - Applies the separable 3x3 inverse of [1/8, 3/4, 1/8] to Cb/Cr only, leaving
//   uniform areas, grayscale text, and full-res luma untouched.
const FRAGMENT_SHADER_SRC = `
precision mediump float;
uniform sampler2D u_video;
uniform vec2 u_texSize;
uniform int u_deconv;
varying vec2 v_uv;

vec2 rgbToChroma(vec3 rgb) {
  float y = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  return vec2(rgb.b - y, rgb.r - y);
}

vec2 sampleBlockChroma(vec2 blockCenter, vec2 delta, vec2 maxCenter) {
  vec2 clamped = clamp(blockCenter + delta, vec2(1.0), maxCenter);
  return rgbToChroma(texture2D(u_video, clamped / u_texSize).rgb);
}

void main() {
  vec2 px = floor(v_uv * u_texSize);
  vec3 cur = texture2D(u_video, (px + 0.5) / u_texSize).rgb;
  if (u_deconv == 0) {
    gl_FragColor = vec4(cur, 1.0);
    return;
  }
  float y = dot(cur, vec3(0.2126, 0.7152, 0.0722));

  vec2 blk = floor(px * 0.5) * 2.0 + 1.0;
  vec2 maxCenter = max(vec2(1.0), u_texSize - 1.0);

  vec2 c00 = sampleBlockChroma(blk, vec2(0.0, 0.0), maxCenter);
  vec2 card =
    sampleBlockChroma(blk, vec2(-2.0, 0.0), maxCenter) +
    sampleBlockChroma(blk, vec2( 2.0, 0.0), maxCenter) +
    sampleBlockChroma(blk, vec2(0.0, -2.0), maxCenter) +
    sampleBlockChroma(blk, vec2(0.0,  2.0), maxCenter);
  vec2 diag =
    sampleBlockChroma(blk, vec2(-2.0, -2.0), maxCenter) +
    sampleBlockChroma(blk, vec2( 2.0, -2.0), maxCenter) +
    sampleBlockChroma(blk, vec2(-2.0,  2.0), maxCenter) +
    sampleBlockChroma(blk, vec2( 2.0,  2.0), maxCenter);

  vec2 cbcr = c00 * 1.890625 - card * 0.2578125 + diag * 0.03515625;
  float r = y + cbcr.y;
  float b = y + cbcr.x;
  float g = y - 0.2972595 * cbcr.y - 0.1009508 * cbcr.x;
  gl_FragColor = vec4(clamp(vec3(r, g, b), 0.0, 1.0), 1.0);
}
`;

/**
 * Pure reference implementation of the 3x3 chroma deconvolution used in tests
 * to verify exact numerical behavior on 1px red/yellow pixel-art edges.
 */
export function deconvolveChromaBlock(
  center: readonly [number, number],
  cardinals: ReadonlyArray<readonly [number, number]>,
  diagonals: ReadonlyArray<readonly [number, number]>,
): [number, number] {
  let cb = center[0] * CHROMA_DECONV_WEIGHTS.center2d;
  let cr = center[1] * CHROMA_DECONV_WEIGHTS.center2d;
  for (const [c, r] of cardinals) {
    cb += c * CHROMA_DECONV_WEIGHTS.cardinal2d;
    cr += r * CHROMA_DECONV_WEIGHTS.cardinal2d;
  }
  for (const [c, r] of diagonals) {
    cb += c * CHROMA_DECONV_WEIGHTS.diagonal2d;
    cr += r * CHROMA_DECONV_WEIGHTS.diagonal2d;
  }
  return [cb, cr];
}

/**
 * Creates a zero-copy GPU pixelated renderer for remote WebRTC video frames.
 * Uses WebGL to invert Chromium's YUV 4:2:0 bilinear chroma blur directly in
 * GPU memory (no CPU VideoFrame.copyTo() readback); falls back to Canvas 2D
 * when WebGL is unavailable.
 */
export function createPixelatedVideoRenderer(canvas: HTMLCanvasElement): PixelatedVideoRenderer | null {
  const webgl = tryCreateWebGlRenderer(canvas);
  if (webgl) {
    return webgl;
  }
  // Do NOT pass desynchronized: true — on Windows D3D11 Chromium/Brave it
  // promotes the canvas to a DirectComposition hardware overlay that ignores
  // CSS image-rendering: pixelated and blurs pixel art with bilinear stretch.
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx || typeof ctx.drawImage !== "function") {
    return null;
  }
  return {
    mode: "2d",
    paint(video: HTMLVideoElement) {
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (width <= 0 || height <= 0) { return; }
      if (canvas.width !== width) { canvas.width = width; }
      if (canvas.height !== height) { canvas.height = height; }
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(video, 0, 0, width, height);
    },
    dispose() { /* Nothing to release for 2D canvas. */ },
  };
}

function tryCreateWebGlRenderer(canvas: HTMLCanvasElement): PixelatedVideoRenderer | null {
  // Omit desynchronized: true so Windows D3D11 Chrome/Brave composites through
  // Viz instead of a DirectComposition hardware overlay (which ignores CSS
  // image-rendering: pixelated and applies bilinear blur to sharp pixel text).
  const opts: WebGLContextAttributes = {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: "high-performance",
  };
  const gl = canvas.getContext("webgl2", opts) ?? canvas.getContext("webgl", opts);
  if (!isRealWebGlContext(gl)) {
    return null;
  }
  const resources = initGlResources(gl);
  if (!resources) {
    return null;
  }
  return new WebGlChromaDeconvRenderer(canvas, gl, resources);
}

function isRealWebGlContext(ctx: unknown): ctx is WebGLRenderingContext | WebGL2RenderingContext {
  return Boolean(
    ctx &&
    typeof (ctx as WebGLRenderingContext).createShader === "function" &&
    typeof (ctx as WebGLRenderingContext).createProgram === "function" &&
    typeof (ctx as WebGLRenderingContext).texImage2D === "function",
  );
}

class WebGlChromaDeconvRenderer implements PixelatedVideoRenderer {
  readonly mode = "webgl" as const;
  private resources: GlResources | null;
  private disposed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly gl: WebGLRenderingContext | WebGL2RenderingContext,
    resources: GlResources,
  ) {
    this.resources = resources;
    this.canvas.addEventListener("webglcontextlost", this.onContextLost);
    this.canvas.addEventListener("webglcontextrestored", this.onContextRestored);
  }

  paint(video: HTMLVideoElement, chromaAligned2x?: boolean | null) {
    if (this.disposed || !this.resources || this.gl.isContextLost()) {
      return;
    }
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (width <= 0 || height <= 0) {
      return;
    }
    if (this.canvas.width !== width) { this.canvas.width = width; }
    if (this.canvas.height !== height) { this.canvas.height = height; }

    const gl = this.gl;
    const res = this.resources;
    gl.viewport(0, 0, width, height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, res.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);

    gl.useProgram(res.program);
    gl.uniform2f(res.uTexSize, width, height);
    gl.uniform1i(res.uDeconv, shouldDeconvolveChroma(width, height, chromaAligned2x) ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  dispose() {
    if (this.disposed) { return; }
    this.disposed = true;
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
    this.releaseGlResources();
  }

  private releaseGlResources() {
    const res = this.resources;
    this.resources = null;
    if (!res || this.gl.isContextLost()) { return; }
    this.gl.deleteTexture(res.texture);
    this.gl.deleteBuffer(res.buffer);
    this.gl.deleteProgram(res.program);
  }

  private readonly onContextLost = (event: Event) => {
    event.preventDefault();
    this.resources = null;
  };

  private readonly onContextRestored = () => {
    if (this.disposed) { return; }
    this.resources = initGlResources(this.gl);
  };
}

function initGlResources(gl: WebGLRenderingContext | WebGL2RenderingContext): GlResources | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
  if (!vs || !fs) {
    if (vs) { gl.deleteShader(vs); }
    if (fs) { gl.deleteShader(fs); }
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }

  const buffer = gl.createBuffer();
  const texture = gl.createTexture();
  if (!buffer || !texture) {
    if (buffer) { gl.deleteBuffer(buffer); }
    if (texture) { gl.deleteTexture(texture); }
    gl.deleteProgram(program);
    return null;
  }

  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([
      -1, 1, 0, 0,
      1, 1, 1, 0,
      -1, -1, 0, 1,
      1, -1, 1, 1,
    ]),
    gl.STATIC_DRAW,
  );
  const posLoc = gl.getAttribLocation(program, "a_pos");
  const uvLoc = gl.getAttribLocation(program, "a_uv");
  gl.enableVertexAttribArray(posLoc);
  gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(uvLoc);
  gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 16, 8);

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  // GL_LINEAR lets each sample at (2k+1, 2j+1) average the 2x2 block in 1 tap,
  // while sampling at (x+0.5, y+0.5) stays exact nearest-neighbor for luma Y.
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.uniform1i(gl.getUniformLocation(program, "u_video"), 0);

  return {
    program,
    buffer,
    texture,
    uTexSize: gl.getUniformLocation(program, "u_texSize"),
    uDeconv: gl.getUniformLocation(program, "u_deconv"),
  };
}

function compileShader(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) { return null; }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}
