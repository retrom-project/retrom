export type YuvColorCoefficients = {
  yOffset: number;
  yScale: number;
  uvOffset: number;
  rv: number;
  gu: number;
  gv: number;
  bu: number;
};

export type SupportedYuv420Format = "NV12" | "I420" | "I420A";

export type PixelatedVideoRenderer = {
  readonly mode: "webgl" | "2d";
  paint(video: HTMLVideoElement): Promise<void> | void;
  dispose(): void;
};

type YuvColorSpaceLike = {
  matrix?: string | null;
  fullRange?: boolean | null;
};

type PlaneLayout = {
  offset: number;
  stride: number;
};

type VideoFrameLike = {
  readonly format: string | null;
  readonly codedWidth: number;
  readonly codedHeight: number;
  readonly visibleRect: { x: number; y: number; width: number; height: number } | null;
  readonly colorSpace: YuvColorSpaceLike | null;
  allocationSize(): number;
  copyTo(destination: AllowSharedBufferSource): Promise<PlaneLayout[]>;
  close(): void;
};

type VideoFrameConstructor = new (source: HTMLVideoElement) => VideoFrameLike;

type TextureSlot = {
  tex: WebGLTexture;
  width: number;
  height: number;
  internalFormat: number;
  format: number;
};

type GlResources = {
  program: WebGLProgram;
  buffer: WebGLBuffer;
  textures: [TextureSlot, TextureSlot, TextureSlot];
  uMode: WebGLUniformLocation | null;
  uUvOffset: WebGLUniformLocation | null;
  uUvScale: WebGLUniformLocation | null;
  uYParams: WebGLUniformLocation | null;
  uCoeff: WebGLUniformLocation | null;
};

// Cap direct CPU copyTo() at 1080p so high-resolution streams stay zero-copy RGBA.
const MAX_YUV_PIXELS = 1920 * 1080;

const VERTEX_SHADER_SRC = `
attribute vec2 a_pos;
attribute vec2 a_uv;
uniform vec2 u_uvOffset;
uniform vec2 u_uvScale;
varying vec2 v_uv;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
  v_uv = u_uvOffset + a_uv * u_uvScale;
}
`;

function buildFragmentShader(isWebGL2: boolean): string {
  const nv12VChannel = isWebGL2 ? "g" : "a";
  return `
precision mediump float;
uniform sampler2D u_tex0;
uniform sampler2D u_tex1;
uniform sampler2D u_tex2;
uniform int u_mode;
uniform vec3 u_yParams;
uniform vec4 u_coeff;
varying vec2 v_uv;
void main() {
  if (u_mode == 0) {
    gl_FragColor = vec4(texture2D(u_tex0, v_uv).rgb, 1.0);
    return;
  }
  float y = (texture2D(u_tex0, v_uv).r - u_yParams.x) * u_yParams.y;
  float u;
  float v;
  if (u_mode == 1) {
    vec4 uv = texture2D(u_tex1, v_uv);
    u = uv.r - u_yParams.z;
    v = uv.${nv12VChannel} - u_yParams.z;
  } else {
    u = texture2D(u_tex1, v_uv).r - u_yParams.z;
    v = texture2D(u_tex2, v_uv).r - u_yParams.z;
  }
  vec3 rgb = clamp(vec3(
    y + u_coeff.x * v,
    y + u_coeff.y * u + u_coeff.z * v,
    y + u_coeff.w * u
  ), 0.0, 1.0);
  gl_FragColor = vec4(rgb, 1.0);
}
`;
}

export function isSupportedYuv420Format(format: string | null | undefined): format is SupportedYuv420Format {
  return format === "NV12" || format === "I420" || format === "I420A";
}

function isCopyableYuvFrame(frame: VideoFrameLike): boolean {
  return (
    isSupportedYuv420Format(frame.format) &&
    frame.codedWidth >= 2 &&
    frame.codedHeight >= 2 &&
    frame.codedWidth * frame.codedHeight <= MAX_YUV_PIXELS
  );
}

/**
 * Resolves exact normalized-texel YUV->RGB conversion coefficients.
 * Chromium encodes canvas.captureStream() WebRTC video in BT.709 limited range
 * (even when VP8/H.264 leaves colorSpace.matrix or fullRange null), so unspecified
 * metadata defaults to BT.709 limited range while explicit BT.601/BT.2020/fullRange
 * tags are honored accurately.
 */
export function resolveYuvColorCoefficients(colorSpace?: YuvColorSpaceLike | null): YuvColorCoefficients {
  const fullRange = colorSpace?.fullRange === true;
  const matrix = colorSpace?.matrix ?? "bt709";
  let kr = 0.2126;
  let kb = 0.0722;
  if (matrix === "bt470bg" || matrix === "smpte170m") {
    kr = 0.299;
    kb = 0.114;
  } else if (matrix === "bt2020-ncl") {
    kr = 0.2627;
    kb = 0.0593;
  }
  const kg = 1 - kr - kb;
  const yOffset = fullRange ? 0 : 16 / 255;
  const yScale = fullRange ? 1 : 255 / 219;
  const uvOffset = 128 / 255;
  const uvScale = fullRange ? 1 : 255 / 224;
  return {
    yOffset,
    yScale,
    uvOffset,
    rv: 2 * (1 - kr) * uvScale,
    gu: -(2 * kb * (1 - kb) / kg) * uvScale,
    gv: -(2 * kr * (1 - kr) / kg) * uvScale,
    bu: 2 * (1 - kb) * uvScale,
  };
}

/**
 * Returns a tightly packed view for a YUV plane, copying into `scratch` only
 * when row stride exceeds `rowBytes` (e.g. hardware-padded WebGL1 uploads).
 */
export function packPlaneRows(
  source: Uint8Array,
  offset: number,
  stride: number,
  rowBytes: number,
  rows: number,
  scratch: Uint8Array,
): Uint8Array {
  const totalBytes = rowBytes * rows;
  if (stride === rowBytes) {
    return source.subarray(offset, offset + totalBytes);
  }
  for (let row = 0; row < rows; row++) {
    const srcStart = offset + row * stride;
    scratch.set(source.subarray(srcStart, srcStart + rowBytes), row * rowBytes);
  }
  return scratch.subarray(0, totalBytes);
}

/**
 * Creates a pixelated renderer for remote WebRTC video frames.
 * Uses WebGL nearest-neighbor YUV chroma upsampling via WebCodecs VideoFrame
 * whenever available so 1-2px pixel-art colors do not wash out under 4:2:0
 * bilinear decode; gracefully falls back to WebGL RGBA or Canvas 2D.
 */
export function createPixelatedVideoRenderer(canvas: HTMLCanvasElement): PixelatedVideoRenderer | null {
  const webgl = tryCreateWebGlRenderer(canvas);
  if (webgl) {
    return webgl;
  }
  const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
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
  const opts: WebGLContextAttributes = {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: true,
    desynchronized: true,
    powerPreference: "high-performance",
  };
  const gl2 = canvas.getContext("webgl2", opts);
  const isWebGL2 = isRealWebGlContext(gl2);
  const gl = isWebGL2 ? (gl2 as WebGL2RenderingContext) : canvas.getContext("webgl", opts);
  if (!isRealWebGlContext(gl)) {
    return null;
  }
  const resources = initGlResources(gl, isWebGL2);
  if (!resources) {
    return null;
  }
  return new WebGlNearestChromaRenderer(canvas, gl, isWebGL2, resources);
}

function isRealWebGlContext(ctx: unknown): ctx is WebGLRenderingContext | WebGL2RenderingContext {
  return Boolean(
    ctx &&
    typeof (ctx as WebGLRenderingContext).createShader === "function" &&
    typeof (ctx as WebGLRenderingContext).createProgram === "function" &&
    typeof (ctx as WebGLRenderingContext).texImage2D === "function",
  );
}

class WebGlNearestChromaRenderer implements PixelatedVideoRenderer {
  readonly mode = "webgl" as const;
  private resources: GlResources | null;
  private copyBuf = new Uint8Array(0);
  private packBuf = new Uint8Array(0);
  private disposed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly gl: WebGLRenderingContext | WebGL2RenderingContext,
    private readonly isWebGL2: boolean,
    resources: GlResources,
  ) {
    this.resources = resources;
    this.canvas.addEventListener("webglcontextlost", this.onContextLost);
    this.canvas.addEventListener("webglcontextrestored", this.onContextRestored);
  }

  async paint(video: HTMLVideoElement): Promise<void> {
    if (this.disposed || !this.resources || this.gl.isContextLost()) {
      return;
    }
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (width <= 0 || height <= 0) {
      return;
    }
    if (width * height <= MAX_YUV_PIXELS && await this.tryPaintYuv(video)) {
      return;
    }
    if (!this.disposed && this.resources && !this.gl.isContextLost()) {
      this.paintRgbaVideo(video, width, height);
    }
  }

  dispose() {
    if (this.disposed) { return; }
    this.disposed = true;
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
    this.releaseGlResources();
    this.copyBuf = new Uint8Array(0);
    this.packBuf = new Uint8Array(0);
  }

  private async tryPaintYuv(video: HTMLVideoElement): Promise<boolean> {
    const VideoFrameCtor = (globalThis as { VideoFrame?: VideoFrameConstructor }).VideoFrame;
    if (typeof VideoFrameCtor !== "function") {
      return false;
    }
    let frame: VideoFrameLike | null = null;
    try {
      frame = new VideoFrameCtor(video);
      if (!isCopyableYuvFrame(frame)) {
        return false;
      }
      const needed = frame.allocationSize();
      if (needed <= 0) {
        return false;
      }
      const view = this.ensureCopyView(needed);
      const layout = await frame.copyTo(view);
      const neededPlanes = frame.format === "NV12" ? 2 : 3;
      if (layout.length < neededPlanes) {
        return false;
      }
      if (!this.isRenderable()) {
        return true;
      }
      this.drawYuvPlanes(frame, view, layout);
      return true;
    } catch {
      return false;
    } finally {
      try { frame?.close(); } catch { /* Frame already closed. */ }
    }
  }

  private ensureCopyView(needed: number): Uint8Array {
    if (this.copyBuf.byteLength < needed) {
      this.copyBuf = new Uint8Array(needed);
    }
    return this.copyBuf.subarray(0, needed);
  }

  private isRenderable(): boolean {
    return !this.disposed && Boolean(this.resources) && !this.gl.isContextLost();
  }

  private drawYuvPlanes(frame: VideoFrameLike, data: Uint8Array, layout: PlaneLayout[]) {
    const res = this.resources;
    if (!res) { return; }
    const codedW = frame.codedWidth;
    const codedH = frame.codedHeight;
    const chromaW = Math.ceil(codedW / 2);
    const chromaH = Math.ceil(codedH / 2);
    const rect = frame.visibleRect;
    const visX = rect ? rect.x : 0;
    const visY = rect ? rect.y : 0;
    const visW = rect && rect.width > 0 ? rect.width : codedW;
    const visH = rect && rect.height > 0 ? rect.height : codedH;

    this.resizeCanvas(visW, visH);
    const gl = this.gl;
    const lumaFmt = this.isWebGL2 ? (gl as WebGL2RenderingContext).R8 : gl.LUMINANCE;
    const lumaBase = this.isWebGL2 ? (gl as WebGL2RenderingContext).RED : gl.LUMINANCE;

    this.uploadPlane(0, data, layout[0], codedW, codedH, 1, lumaFmt, lumaBase);
    let mode = 1;
    if (frame.format === "NV12") {
      const uvFmt = this.isWebGL2 ? (gl as WebGL2RenderingContext).RG8 : gl.LUMINANCE_ALPHA;
      const uvBase = this.isWebGL2 ? (gl as WebGL2RenderingContext).RG : gl.LUMINANCE_ALPHA;
      this.uploadPlane(1, data, layout[1], chromaW, chromaH, 2, uvFmt, uvBase);
    } else {
      mode = 2;
      this.uploadPlane(1, data, layout[1], chromaW, chromaH, 1, lumaFmt, lumaBase);
      this.uploadPlane(2, data, layout[2], chromaW, chromaH, 1, lumaFmt, lumaBase);
    }

    const coeff = resolveYuvColorCoefficients(frame.colorSpace);
    gl.useProgram(res.program);
    gl.uniform1i(res.uMode, mode);
    gl.uniform2f(res.uUvOffset, visX / codedW, visY / codedH);
    gl.uniform2f(res.uUvScale, visW / codedW, visH / codedH);
    gl.uniform3f(res.uYParams, coeff.yOffset, coeff.yScale, coeff.uvOffset);
    gl.uniform4f(res.uCoeff, coeff.rv, coeff.gu, coeff.gv, coeff.bu);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private paintRgbaVideo(video: HTMLVideoElement, width: number, height: number) {
    const res = this.resources;
    if (!res) { return; }
    this.resizeCanvas(width, height);
    const gl = this.gl;
    const slot = res.textures[0];
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, slot.tex);
    if (this.isWebGL2) {
      gl.pixelStorei((gl as WebGL2RenderingContext).UNPACK_ROW_LENGTH, 0);
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    slot.width = width;
    slot.height = height;
    slot.internalFormat = gl.RGBA;
    slot.format = gl.RGBA;

    gl.useProgram(res.program);
    gl.uniform1i(res.uMode, 0);
    gl.uniform2f(res.uUvOffset, 0, 0);
    gl.uniform2f(res.uUvScale, 1, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private uploadPlane(
    unit: 0 | 1 | 2,
    data: Uint8Array,
    plane: PlaneLayout,
    width: number,
    height: number,
    bytesPerPixel: 1 | 2,
    internalFormat: number,
    format: number,
  ) {
    const res = this.resources;
    if (!res) { return; }
    const gl = this.gl;
    const slot = res.textures[unit];
    const rowBytes = width * bytesPerPixel;
    const canUseRowLength =
      this.isWebGL2 &&
      plane.stride >= rowBytes &&
      plane.stride % bytesPerPixel === 0 &&
      plane.offset + plane.stride * height <= data.byteLength;

    let pixels: Uint8Array;
    let unpackRowLength = 0;
    if (canUseRowLength) {
      pixels = data.subarray(plane.offset, plane.offset + plane.stride * height);
      unpackRowLength = plane.stride === rowBytes ? 0 : plane.stride / bytesPerPixel;
    } else {
      const tightBytes = rowBytes * height;
      if (this.packBuf.byteLength < tightBytes) {
        this.packBuf = new Uint8Array(tightBytes);
      }
      pixels = packPlaneRows(data, plane.offset, plane.stride, rowBytes, height, this.packBuf);
    }

    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, slot.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (this.isWebGL2) {
      gl.pixelStorei((gl as WebGL2RenderingContext).UNPACK_ROW_LENGTH, unpackRowLength);
    }
    const sameStorage =
      slot.width === width &&
      slot.height === height &&
      slot.internalFormat === internalFormat &&
      slot.format === format;
    if (sameStorage) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, format, gl.UNSIGNED_BYTE, pixels);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, gl.UNSIGNED_BYTE, pixels);
      slot.width = width;
      slot.height = height;
      slot.internalFormat = internalFormat;
      slot.format = format;
    }
    if (this.isWebGL2 && unpackRowLength !== 0) {
      gl.pixelStorei((gl as WebGL2RenderingContext).UNPACK_ROW_LENGTH, 0);
    }
  }

  private resizeCanvas(width: number, height: number) {
    if (this.canvas.width !== width) { this.canvas.width = width; }
    if (this.canvas.height !== height) { this.canvas.height = height; }
    this.gl.viewport(0, 0, width, height);
  }

  private releaseGlResources() {
    const res = this.resources;
    this.resources = null;
    if (!res || this.gl.isContextLost()) { return; }
    for (const slot of res.textures) {
      this.gl.deleteTexture(slot.tex);
    }
    this.gl.deleteBuffer(res.buffer);
    this.gl.deleteProgram(res.program);
  }

  private readonly onContextLost = (event: Event) => {
    event.preventDefault();
    this.resources = null;
  };

  private readonly onContextRestored = () => {
    if (this.disposed) { return; }
    this.resources = initGlResources(this.gl, this.isWebGL2);
  };
}

function initGlResources(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  isWebGL2: boolean,
): GlResources | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, buildFragmentShader(isWebGL2));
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
  const t0 = createNearestTexture(gl);
  const t1 = createNearestTexture(gl);
  const t2 = createNearestTexture(gl);
  if (!buffer || !t0 || !t1 || !t2) {
    if (buffer) { gl.deleteBuffer(buffer); }
    if (t0) { gl.deleteTexture(t0.tex); }
    if (t1) { gl.deleteTexture(t1.tex); }
    if (t2) { gl.deleteTexture(t2.tex); }
    gl.deleteProgram(program);
    return null;
  }

  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  // Interleaved (clipX, clipY, u, v) triangle strip with top-left origin.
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
  gl.uniform1i(gl.getUniformLocation(program, "u_tex0"), 0);
  gl.uniform1i(gl.getUniformLocation(program, "u_tex1"), 1);
  gl.uniform1i(gl.getUniformLocation(program, "u_tex2"), 2);

  return {
    program,
    buffer,
    textures: [t0, t1, t2],
    uMode: gl.getUniformLocation(program, "u_mode"),
    uUvOffset: gl.getUniformLocation(program, "u_uvOffset"),
    uUvScale: gl.getUniformLocation(program, "u_uvScale"),
    uYParams: gl.getUniformLocation(program, "u_yParams"),
    uCoeff: gl.getUniformLocation(program, "u_coeff"),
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

function createNearestTexture(gl: WebGLRenderingContext | WebGL2RenderingContext): TextureSlot | null {
  const tex = gl.createTexture();
  if (!tex) { return null; }
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return { tex, width: 0, height: 0, internalFormat: 0, format: 0 };
}
