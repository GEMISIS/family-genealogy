/* The tree on Home drawn in WebGL2: lit, shaded geometry from tree3d-mesh.ts, with a shadow map, fog, bark
   relief and growth, in raw WebGL2 (no library: the whole renderer is a few kilobytes, where a general 3D library
   would be several hundred for the same picture).

   tree3d.ts owns the camera, the loop, the labels and the pointer; this module only draws a frame when asked,
   with the camera tree3d.ts uses for its own projection (the matrices below reproduce tree3d-shape.ts `project`
   exactly, so the labels and the picking line up with the picture to the pixel).

   Frames, in order: the shadow map (the depth of everything as the light sees it), then the opaque scene (limbs,
   joints and roots as tubes; buds; leaves; acorns; grass), then the lawn, translucent, so the roots show through
   it as if through soil. The tree turns about its trunk; the lawn, its grass and the acorns do not (they are in
   the view's own frame, as the owner asked: the tree turns like a sculpture on a lawn).

   A lost context is reported (tree3d.ts then draws in 2D) and, when the browser gives it back, everything is made
   again from the mesh it keeps. */
import { GROVE_GROW, GROVE_STRIDE, INST_STRIDE, TUBE_STRIDE, acornMesh, cameraMatrix, groundMesh, leafMesh, sphereMesh } from './tree3d-mesh.ts';
import type { GroveMesh, TreeMesh } from './tree3d-mesh.ts';
import type { Camera } from './tree3d-shape.ts';

export interface GlColours {
  bark: number[]; barkDark: number[]; soil: number[]; grass: number[]; grassDark: number[];
  side: number[][]; gold: number[]; leaf: number[][]; nut: number[]; cap: number[];
  fog: number[]; sky: number[]; light: number[]; dark: boolean;
}
export interface GlAcorn { pos: [number, number, number]; size: number; tilt: number; turn: number; grow: number; node: number }
export interface GlFrame { cam: Camera; grow: number; highlight: number }
export interface TreeGl {
  resize(cw: number, ch: number, dpr: number): void;
  setColours(c: GlColours): void;
  setAcorns(list: GlAcorn[]): void;
  render(f: GlFrame): void;
  readonly lost: boolean;
  destroy(): void;
}
export interface GlOptions {
  stage: HTMLElement;
  /** the overlay canvas (labels): the WebGL canvas goes under it */
  over: HTMLElement;
  mesh: TreeMesh;
  /** the small trees of the grove (null: none) */
  grove: GroveMesh | null;
  /** the lawn's radius, the scene's bounds (for the light's view) */
  lawn: number;
  bounds: { rxz: number; ymin: number; ymax: number };
  /** shadow map size (smaller on a phone) */
  shadow: number;
  seed: number;
  onLost: () => void;
  onRestored: () => void;
}

/* ---------- shaders ---------- */
const HEAD = '#version 300 es\nprecision highp float;\nprecision highp int;\n';
const LIGHT = `
uniform vec3 uL; uniform vec3 uLightC; uniform vec3 uSky; uniform vec3 uGround; uniform vec3 uFog;
uniform float uFogNear; uniform float uFogFar; uniform float uFogMax;
uniform highp sampler2DShadow uShadow; uniform float uShadowPx;
float shadowAt(vec4 s) {
  vec3 p = s.xyz / s.w * 0.5 + 0.5;
  if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0) return 1.0;
  float b = 0.0025, k = 0.0;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) k += texture(uShadow, vec3(p.xy + vec2(float(x), float(y)) * uShadowPx, p.z - b));
  return k / 9.0;
}
vec3 lit(vec3 albedo, vec3 n, float sh, float back, float depth) {
  float d = max(dot(n, uL), 0.0) * sh + back * max(dot(-n, uL), 0.0) * (0.4 + 0.6 * sh);
  vec3 hemi = mix(uGround, uSky, n.y * 0.5 + 0.5);
  vec3 c = albedo * (hemi * 0.62 + uLightC * d * 0.95);
  float f = smoothstep(uFogNear, uFogFar, depth) * uFogMax;
  return mix(c, uFog, f);
}`;
/* limbs, joints and roots */
const TUBE_VS = HEAD + `
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm; layout(location=2) in vec3 aCtr;
layout(location=3) in float aGrow; layout(location=4) in float aU; layout(location=5) in float aV; layout(location=6) in float aMat;
uniform mat4 uVP; uniform mat3 uRot; uniform mat4 uLS; uniform float uGrowth;
out vec3 vN; out vec3 vW; out vec2 vUV; out float vMat; out float vDepth; out vec4 vSh;
void main() {
  float v = clamp((uGrowth - aGrow) / 0.035, 0.0, 1.0); v = v * v * (3.0 - 2.0 * v);
  vec3 p = mix(aCtr, aPos, v);
  vW = uRot * p; vN = uRot * aNrm; vUV = vec2(aU, aV); vMat = aMat;
  gl_Position = uVP * vec4(p, 1.0); vDepth = gl_Position.w; vSh = uLS * vec4(vW, 1.0);
}`;
const TUBE_FS = HEAD + LIGHT + `
uniform vec3 uBark; uniform vec3 uBarkDark; uniform vec3 uSoil;
in vec3 vN; in vec3 vW; in vec2 vUV; in float vMat; in float vDepth; in vec4 vSh;
out vec4 o;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
void main() {
  /* bark: furrows that run along the limb and wander, broken by cross-cracks; the same height gives the colour
     and, by its slope on screen, a bump in the normal */
  float u = vUV.x + 0.12 * sin(vUV.y * 1.1 + vUV.x * 1.3) + 0.3 * noise(vUV * vec2(1.3, 1.1));
  float g = abs(fract(u) - 0.5) * 2.0;
  float crack = smoothstep(0.7, 1.0, noise(vec2(vUV.x * 2.5, vUV.y * 4.0)));
  float h = smoothstep(0.15, 0.75, g) * (1.0 - 0.6 * crack);
  vec3 n = normalize(vN);
  vec3 dpx = dFdx(vW), dpy = dFdy(vW); float hw = h * 0.0022, dhx = dFdx(hw), dhy = dFdy(hw);
  vec3 r1 = cross(dpy, n), r2 = cross(n, dpx); float det = dot(dpx, r1);
  vec3 grad = sign(det) * (dhx * r1 + dhy * r2);
  if (abs(det) > 1e-12) n = normalize(abs(det) * n - grad);
  vec3 albedo = mix(uBarkDark, uBark, 0.35 + 0.65 * h) * (0.88 + 0.24 * noise(vUV * vec2(3.0, 1.5)));
  if (vMat > 0.5) albedo = mix(albedo, uSoil, 0.35);
  float sh = shadowAt(vSh);
  vec3 c = lit(albedo, n, sh, 0.0, vDepth);
  /* below the lawn: seen through soil */
  if (vW.y < 0.0) c = mix(c, uSoil, clamp(-vW.y * 1.3 + 0.25, 0.0, 0.7));
  o = vec4(c, 1.0);
}`;
/* leaves, buds and acorns: one instanced program; uKind says which */
const INST_VS = HEAD + `
layout(location=0) in vec3 aBase; layout(location=1) in vec3 aBaseN; layout(location=2) in float aBaseM;
layout(location=3) in vec3 aIP; layout(location=4) in vec3 aIA; layout(location=5) in vec3 aIB; layout(location=6) in vec3 aIN;
layout(location=7) in float aCol; layout(location=8) in float aGrow; layout(location=9) in float aNode;
uniform mat4 uVP; uniform mat3 uRot; uniform mat4 uLS; uniform float uGrowth; uniform int uKind; uniform float uHi;
out vec3 vN; out vec3 vW; out float vCol; out float vM; out float vDepth; out vec4 vSh; out float vHi; out vec2 vLeaf;
void main() {
  float v = smoothstep(aGrow, aGrow + (uKind == 0 ? 0.09 : 0.05), uGrowth);
  mat3 F = uKind == 0 ? mat3(aIA, aIB, aIN * length(aIA)) : mat3(aIA, aIB, aIN);
  vec3 b = aBase;
  /* a leaf cups a little along its midrib */
  if (uKind == 0) b.z = 0.18 * b.y * b.y - 0.08 * b.x * b.x;
  vec3 p = aIP + F * b * (uKind == 2 ? 1.0 : v);
  /* an acorn drops onto the lawn */
  if (uKind == 2) p.y += (1.0 - v) * (1.0 - v) * 0.9;
  vec3 n = uKind == 0 ? normalize(aIN + aIA * (b.x * 0.3) / max(1e-5, length(aIA))) : normalize(F * aBaseN);
  vW = uRot * p; vN = uRot * n; vCol = aCol; vM = aBaseM; vHi = abs(aNode - uHi) < 0.5 ? 1.0 : 0.0; vLeaf = aBase.xy;
  gl_Position = uVP * vec4(p, 1.0); vDepth = gl_Position.w; vSh = uLS * vec4(vW, 1.0);
  if (uKind == 2 && v <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
const INST_FS = HEAD + LIGHT + `
uniform int uKind; uniform vec3 uLeaf[6]; uniform vec3 uSide[3]; uniform vec3 uGold; uniform vec3 uNut; uniform vec3 uCap;
in vec3 vN; in vec3 vW; in float vCol; in float vM; in float vDepth; in vec4 vSh; in float vHi; in vec2 vLeaf;
out vec4 o;
void main() {
  vec3 n = normalize(vN); float sh = shadowAt(vSh);
  if (uKind == 0) {
    if (!gl_FrontFacing) n = -n;
    vec3 a = uLeaf[int(vCol + 0.5)] * (1.0 - 0.18 * exp(-abs(vLeaf.y) * 14.0));
    o = vec4(lit(a, n, sh, 0.55, vDepth), 1.0);
  } else if (uKind == 1) {
    vec3 a = uSide[int(vCol + 0.5)];
    vec3 c = lit(a, n, sh, 0.0, vDepth) + a * 0.28;
    c = mix(c, uGold * 1.25 + 0.1, vHi * 0.85);
    o = vec4(c, 1.0);
  } else {
    vec3 a = vM > 0.5 ? uCap : uNut;
    vec3 c = lit(a, n, sh, 0.0, vDepth) + pow(max(dot(reflect(-uL, n), vec3(0.0, 0.0, -1.0)), 0.0), 18.0) * 0.25 * (1.0 - vM);
    c = mix(c, c + uGold * 0.45, vHi);
    o = vec4(c, 1.0);
  }
}`;
const GROUND_VS = HEAD + `
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm;
uniform mat4 uVP; uniform mat4 uLS;
out vec3 vN; out vec3 vW; out float vDepth; out vec4 vSh;
void main() { vW = aPos; vN = aNrm; gl_Position = uVP * vec4(aPos, 1.0); vDepth = gl_Position.w; vSh = uLS * vec4(aPos, 1.0); }`;
const GROUND_FS = HEAD + LIGHT + `
uniform vec3 uGrass; uniform vec3 uGrassDark; uniform vec3 uSoil; uniform float uR;
in vec3 vN; in vec3 vW; in float vDepth; in vec4 vSh;
out vec4 o;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
void main() {
  float r = length(vW.xz) / uR, m = noise(vW.xz * 6.0) * 0.6 + noise(vW.xz * 23.0) * 0.4;
  vec3 a = mix(uGrassDark, uGrass, m);
  a = mix(uSoil, a, smoothstep(0.08, 0.3, r) * 0.85 + 0.15);
  float sh = shadowAt(vSh);
  vec3 c = lit(a, normalize(vN), mix(0.35, 1.0, sh), 0.0, vDepth);
  float alpha = (1.0 - smoothstep(0.55, 1.0, r)) * 0.8;
  o = vec4(c * alpha, alpha);
}`;
const BLADE_VS = HEAD + `
layout(location=0) in vec3 aPos; layout(location=1) in float aShade;
uniform mat4 uVP; uniform mat4 uLS;
out float vS; out float vDepth; out vec4 vSh;
void main() { vS = aShade; gl_Position = uVP * vec4(aPos, 1.0); vDepth = gl_Position.w; vSh = uLS * vec4(aPos, 1.0); }`;
const BLADE_FS = HEAD + LIGHT + `
uniform vec3 uGrass; uniform vec3 uGrassDark;
in float vS; in float vDepth; in vec4 vSh;
out vec4 o;
void main() { vec3 a = mix(uGrassDark, uGrass * 1.1, clamp(fract(vS) * 0.6 + (vS > 1.0 ? 0.4 : 0.0), 0.0, 1.0)); o = vec4(lit(a, vec3(0.0, 1.0, 0.0), mix(0.5, 1.0, shadowAt(vSh)), 0.0, vDepth), 1.0); }`;
/* the light's view: depth only */
const DTUBE_VS = HEAD + `
layout(location=0) in vec3 aPos; layout(location=2) in vec3 aCtr; layout(location=3) in float aGrow;
uniform mat4 uLS; uniform mat3 uRot; uniform float uGrowth;
void main() { float v = clamp((uGrowth - aGrow) / 0.035, 0.0, 1.0); gl_Position = uLS * vec4(uRot * mix(aCtr, aPos, v), 1.0); }`;
const DINST_VS = HEAD + `
layout(location=0) in vec3 aBase; layout(location=3) in vec3 aIP; layout(location=4) in vec3 aIA; layout(location=5) in vec3 aIB; layout(location=6) in vec3 aIN;
layout(location=8) in float aGrow;
uniform mat4 uLS; uniform mat3 uRot; uniform float uGrowth; uniform int uKind;
void main() {
  float v = smoothstep(aGrow, aGrow + 0.06, uGrowth);
  vec3 p = aIP + mat3(aIA, aIB, aIN) * aBase * (uKind == 2 ? 1.0 : v);
  if (uKind == 2) p.y += (1.0 - v) * (1.0 - v) * 0.9;
  gl_Position = uLS * vec4(uRot * p, 1.0);
}`;
const DEPTH_FS = HEAD + 'out vec4 o; void main() { o = vec4(1.0); }';
/* the grove: instanced template trees, standing in the view's own frame; each grows in its own window of the time */
const GROVE_HEAD = `
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm; layout(location=2) in vec3 aCtr;
layout(location=3) in float aGrow; layout(location=4) in float aU; layout(location=5) in float aV; layout(location=6) in float aMat;
layout(location=7) in vec3 aGP; layout(location=8) in vec4 aGS; layout(location=9) in vec2 aGG;
uniform float uGrowth; uniform float uDur;
vec3 place(vec3 p) {
  float c = cos(aGS.z), s = sin(aGS.z);
  vec3 q = vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  return aGP + vec3(q.x * aGS.y, q.y, q.z * aGS.y) * aGS.x;
}
float grown() { float v = clamp((uGrowth - (aGG.x + aGrow * uDur)) / 0.03, 0.0, 1.0); return v * v * (3.0 - 2.0 * v); }`;
const GROVE_VS = HEAD + GROVE_HEAD + `
uniform mat4 uVP; uniform mat4 uLS; uniform float uHi;
out vec3 vN; out vec3 vW; out vec2 vUV; out float vMat; out float vDepth; out vec4 vSh; out float vHue; out float vHi;
void main() {
  vec3 w = place(mix(aCtr, aPos, grown()));
  float c = cos(aGS.z), s = sin(aGS.z);
  vec3 n = vec3(c * aNrm.x + s * aNrm.z, aNrm.y, -s * aNrm.x + c * aNrm.z);
  vN = normalize(vec3(n.x / aGS.y, n.y, n.z / aGS.y)); vW = w; vUV = vec2(aU, aV); vMat = aMat; vHue = aGS.w;
  vHi = abs(aGG.y - uHi) < 0.5 ? 1.0 : 0.0;
  gl_Position = uVP * vec4(w, 1.0); vDepth = gl_Position.w; vSh = uLS * vec4(w, 1.0);
}`;
const GROVE_FS = HEAD + LIGHT + `
uniform vec3 uBark; uniform vec3 uBarkDark; uniform vec3 uSoil; uniform vec3 uLeaf[6]; uniform vec3 uGold;
in vec3 vN; in vec3 vW; in vec2 vUV; in float vMat; in float vDepth; in vec4 vSh; in float vHue; in float vHi;
out vec4 o;
void main() {
  vec3 n = normalize(vN); float sh = shadowAt(vSh); vec3 c;
  if (vMat > 1.5) {
    if (!gl_FrontFacing) n = -n;
    int k = int(vMat - 2.0 + 0.5) % 3;
    /* a partner's tree in a warmer hue than the descendant's beside it */
    vec3 a = mix(uLeaf[k], uLeaf[k + 3], vHue * 0.55) * (1.0 - 0.18 * exp(-abs(vUV.y) * 14.0));
    c = lit(a, n, sh, 0.55, vDepth);
  } else {
    float g = abs(fract(vUV.x + 0.12 * sin(vUV.y * 1.1 + vUV.x * 1.3)) - 0.5) * 2.0;
    vec3 a = mix(uBarkDark, uBark, 0.4 + 0.6 * smoothstep(0.15, 0.75, g));
    if (vMat > 0.5) a = mix(a, uSoil, 0.35);
    c = lit(a, n, sh, 0.0, vDepth);
    if (vW.y < 0.0) c = mix(c, uSoil, clamp(-vW.y * 1.3 + 0.25, 0.0, 0.7));
  }
  c = mix(c, c * 0.7 + uGold * 0.55, vHi * 0.7);
  o = vec4(c, 1.0);
}`;
const DGROVE_VS = HEAD + GROVE_HEAD + `
uniform mat4 uLS;
void main() { gl_Position = uLS * vec4(place(mix(aCtr, aPos, grown())), 1.0); }`;

/** Makes the renderer under the overlay canvas, or null where there is no WebGL2. */
export function createTreeGl(o: GlOptions): TreeGl | null {
  const canvas = document.createElement('canvas');
  canvas.className = 't3-gl'; canvas.setAttribute('aria-hidden', 'true'); canvas.style.pointerEvents = 'none';
  const gl0 = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'default' });
  if (!gl0) return null;
  const gl: WebGL2RenderingContext = gl0;
  o.stage.insertBefore(canvas, o.over);
  const m = o.mesh;
  let lost = false, dead = false, cw = 1, ch = 1, dpr = 1, colours: GlColours | null = null, acorns: GlAcorn[] = [];
  const VP = new Float32Array(16), VP0 = new Float32Array(16), LS = new Float32Array(16), ROT = new Float32Array(9), ID = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const acornBuf = new Float32Array(64 * INST_STRIDE);
  type Prog = { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
  let R: {
    tube: Prog; inst: Prog; ground: Prog; blade: Prog; dtube: Prog; dinst: Prog; grove: Prog; dgrove: Prog; vGrove: (WebGLVertexArrayObject | null)[];
    vTube: WebGLVertexArrayObject; vLeaf: WebGLVertexArrayObject; vBud: WebGLVertexArrayObject; vAcorn: WebGLVertexArrayObject; vGround: WebGLVertexArrayObject; vBlade: WebGLVertexArrayObject;
    acornInst: WebGLBuffer; nLeafIdx: number; nBudIdx: number; nAcornIdx: number; nGroundIdx: number; nBlade: number;
    fb: WebGLFramebuffer; depth: WebGLTexture; bufs: WebGLBuffer[];
  } | null = null;

  function compile(vs: string, fs: string): Prog {
    const p = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as [number, string][]) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error('tree3d-gl: ' + gl.getShaderInfoLog(sh));
      gl.attachShader(p, sh);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error('tree3d-gl: ' + gl.getProgramInfoLog(p));
    const u: Record<string, WebGLUniformLocation | null> = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); if (info) u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name); }
    return { p, u };
  }
  function buffer(target: number, data: ArrayBufferView, usage: number = gl.STATIC_DRAW): WebGLBuffer {
    const b = gl.createBuffer()!; gl.bindBuffer(target, b); gl.bufferData(target, data as ArrayBufferView<ArrayBuffer>, usage); return b;
  }
  /* attribute `loc` of `size` floats at `off` floats into a stride of `stride` floats; `div` 1 for per instance */
  function attr(loc: number, size: number, stride: number, off: number, div = 0): void {
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, off * 4); gl.vertexAttribDivisor(loc, div);
  }
  function instAttrs(): void { attr(3, 3, INST_STRIDE, 0, 1); attr(4, 3, INST_STRIDE, 3, 1); attr(5, 3, INST_STRIDE, 6, 1); attr(6, 3, INST_STRIDE, 9, 1); attr(7, 1, INST_STRIDE, 12, 1); attr(8, 1, INST_STRIDE, 13, 1); attr(9, 1, INST_STRIDE, 14, 1); }
  function init(): void {
    const bufs: WebGLBuffer[] = [];
    const B = (t: number, d: ArrayBufferView, u?: number): WebGLBuffer => { const b = buffer(t, d, u); bufs.push(b); return b; };
    const tube = compile(TUBE_VS, TUBE_FS), inst = compile(INST_VS, INST_FS), ground = compile(GROUND_VS, GROUND_FS), blade = compile(BLADE_VS, BLADE_FS);
    const dtube = compile(DTUBE_VS, DEPTH_FS), dinst = compile(DINST_VS, DEPTH_FS), grove = compile(GROVE_VS, GROVE_FS), dgrove = compile(DGROVE_VS, DEPTH_FS);
    /* the grove: one vertex array per template, all on the same buffers, each starting at its template's instances */
    const vGrove: (WebGLVertexArrayObject | null)[] = [];
    if (o.grove) {
      const gt = B(gl.ARRAY_BUFFER, o.grove.tube), gi = B(gl.ELEMENT_ARRAY_BUFFER, o.grove.tubeIndex), gs = B(gl.ARRAY_BUFFER, o.grove.inst);
      o.grove.groups.forEach((grp) => {
        if (!grp.count) { vGrove.push(null); return; }
        const vao = gl.createVertexArray()!; gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, gt);
        attr(0, 3, TUBE_STRIDE, 0); attr(1, 3, TUBE_STRIDE, 3); attr(2, 3, TUBE_STRIDE, 6); attr(3, 1, TUBE_STRIDE, 9); attr(4, 1, TUBE_STRIDE, 10); attr(5, 1, TUBE_STRIDE, 11); attr(6, 1, TUBE_STRIDE, 12);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gi);
        gl.bindBuffer(gl.ARRAY_BUFFER, gs);
        const off = grp.first * GROVE_STRIDE;
        attr(7, 3, GROVE_STRIDE, off, 1); attr(8, 4, GROVE_STRIDE, off + 3, 1); attr(9, 2, GROVE_STRIDE, off + 7, 1);
        vGrove.push(vao);
      });
      gl.bindVertexArray(null);
    }
    /* tubes */
    const vTube = gl.createVertexArray()!; gl.bindVertexArray(vTube);
    B(gl.ARRAY_BUFFER, m.tube);
    attr(0, 3, TUBE_STRIDE, 0); attr(1, 3, TUBE_STRIDE, 3); attr(2, 3, TUBE_STRIDE, 6); attr(3, 1, TUBE_STRIDE, 9); attr(4, 1, TUBE_STRIDE, 10); attr(5, 1, TUBE_STRIDE, 11); attr(6, 1, TUBE_STRIDE, 12);
    B(gl.ELEMENT_ARRAY_BUFFER, m.tubeIndex);
    /* the three instanced kinds share the layout: a base mesh [position 3, normal 3, material 1] and instances */
    const base = (v: Float32Array, i: Uint16Array, inst2: Float32Array | null, dyn: boolean): { vao: WebGLVertexArrayObject; n: number; ib: WebGLBuffer } => {
      const vao = gl.createVertexArray()!; gl.bindVertexArray(vao);
      B(gl.ARRAY_BUFFER, v); attr(0, 3, 7, 0); attr(1, 3, 7, 3); attr(2, 1, 7, 6);
      B(gl.ELEMENT_ARRAY_BUFFER, i);
      const ib = B(gl.ARRAY_BUFFER, inst2 || acornBuf, dyn ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW); instAttrs();
      return { vao, n: i.length, ib };
    };
    const lf = leafMesh(), lv = new Float32Array((lf.v.length / 2) * 7);
    for (let k = 0; k < lf.v.length / 2; k++) { lv.set([lf.v[k * 2], lf.v[k * 2 + 1], 0, 0, 0, 1, 0], k * 7); }
    const leaf = base(lv, lf.i, m.leaves.subarray(0, Math.max(1, m.leafCount) * INST_STRIDE), false);
    const sp = sphereMesh(8, 12), sv = new Float32Array((sp.v.length / 6) * 7);
    for (let k = 0; k < sp.v.length / 6; k++) { sv.set([sp.v[k * 6], sp.v[k * 6 + 1], sp.v[k * 6 + 2], sp.v[k * 6 + 3], sp.v[k * 6 + 4], sp.v[k * 6 + 5], 0], k * 7); }
    const bud = base(sv, sp.i, m.buds.length ? m.buds : new Float32Array(INST_STRIDE), false);
    const ac = acornMesh(), acorn = base(ac.v, ac.i, null, true);
    /* the lawn and its grass */
    const g = groundMesh(o.lawn, o.seed);
    const vGround = gl.createVertexArray()!; gl.bindVertexArray(vGround);
    B(gl.ARRAY_BUFFER, g.v); attr(0, 3, 6, 0); attr(1, 3, 6, 3); B(gl.ELEMENT_ARRAY_BUFFER, g.i);
    const vBlade = gl.createVertexArray()!; gl.bindVertexArray(vBlade);
    B(gl.ARRAY_BUFFER, g.blades); attr(0, 3, 4, 0); attr(1, 1, 4, 3);
    gl.bindVertexArray(null);
    /* the shadow map */
    const depth = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, depth);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, o.shadow, o.shadow);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    R = { tube, inst, ground, blade, dtube, dinst, grove, dgrove, vGrove, vTube, vLeaf: leaf.vao, vBud: bud.vao, vAcorn: acorn.vao, vGround, vBlade, acornInst: acorn.ib,
      nLeafIdx: leaf.n, nBudIdx: bud.n, nAcornIdx: acorn.n, nGroundIdx: g.i.length, nBlade: g.blades.length / 4, fb, depth, bufs };
    lightMatrix();
    uploadAcorns();
  }
  /* the light: from the upper left, a little in front; its view is an orthographic box round the whole scene */
  const L = (() => { const x = -0.55, y = 0.95, z = -0.5, l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; })();
  function lightMatrix(): void {
    const b = o.bounds, cy = (b.ymin + b.ymax) / 2, rad = Math.hypot(Math.max(b.rxz, o.lawn), (b.ymax - b.ymin) / 2) * 1.02;
    const zx = -L[0], zy = -L[1], zz = -L[2];
    let xx = zz, xy = 0, xz = -zx; const xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    const rows = [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]];
    for (let r = 0; r < 3; r++) {
      const a = rows[r];
      LS[0 * 4 + r] = a[0] / rad; LS[1 * 4 + r] = a[1] / rad; LS[2 * 4 + r] = a[2] / rad; LS[3 * 4 + r] = -(a[1] * cy) / rad;
    }
    LS[3] = 0; LS[7] = 0; LS[11] = 0; LS[15] = 1;
  }
  function uploadAcorns(): void {
    if (!R) return;
    acorns.slice(0, 64).forEach((a, k) => {
      const o2 = k * INST_STRIDE, ct = Math.cos(a.tilt), st = Math.sin(a.tilt), cr = Math.cos(a.turn), sr = Math.sin(a.turn), s = a.size;
      /* tipped over by `tilt` about the z axis, then turned by `turn` about the vertical */
      const X = [ct * cr, st, ct * sr], Y = [-st * cr, ct, -st * sr], Z = [-sr, 0, cr];
      acornBuf.set([a.pos[0], a.pos[1], a.pos[2], X[0] * s, X[1] * s, X[2] * s, Y[0] * s, Y[1] * s, Y[2] * s, Z[0] * s, Z[1] * s, Z[2] * s, 0, a.grow, a.node], o2);
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, R.acornInst); gl.bufferSubData(gl.ARRAY_BUFFER, 0, acornBuf.subarray(0, Math.max(1, Math.min(64, acorns.length)) * INST_STRIDE));
  }
  function setLight(pr: Prog): void {
    const c = colours!, u = pr.u;
    gl.uniform3fv(u.uL, L); gl.uniform3fv(u.uLightC, c.light); gl.uniform3fv(u.uSky, c.sky); gl.uniform3fv(u.uGround, c.soil); gl.uniform3fv(u.uFog, c.fog);
    gl.uniformMatrix4fv(u.uLS, false, LS); gl.uniform1i(u.uShadow, 0); gl.uniform1f(u.uShadowPx, 1 / o.shadow);
  }
  function render(f: GlFrame): void {
    if (!R || lost || dead || !colours) return;
    const cam = f.cam, size = Math.max(o.bounds.rxz, (o.bounds.ymax - o.bounds.ymin) / 2), near = Math.max(0.05, cam.dist - size * 2.2), far = cam.dist + size * 2.6;
    cameraMatrix(cam, cam.yaw, cw, ch, near, far, VP); cameraMatrix(cam, 0, cw, ch, near, far, VP0);
    const c = Math.cos(cam.yaw), s = Math.sin(cam.yaw);
    /* the turn as it acts on a point of the tree: x1 = c x + s z, z1 = -s x + c z */
    ROT[0] = c; ROT[1] = 0; ROT[2] = -s; ROT[3] = 0; ROT[4] = 1; ROT[5] = 0; ROT[6] = s; ROT[7] = 0; ROT[8] = c;
    const nA = Math.min(64, acorns.length);
    /* 1. the light's view */
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, null); /* not read while it is written */
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.fb); gl.viewport(0, 0, o.shadow, o.shadow);
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 3);
    gl.useProgram(R.dtube.p); gl.uniformMatrix4fv(R.dtube.u.uLS, false, LS); gl.uniformMatrix3fv(R.dtube.u.uRot, false, ROT); gl.uniform1f(R.dtube.u.uGrowth, f.grow);
    gl.bindVertexArray(R.vTube); gl.drawElements(gl.TRIANGLES, m.tubeIndex.length, gl.UNSIGNED_INT, 0);
    gl.useProgram(R.dinst.p); gl.uniformMatrix4fv(R.dinst.u.uLS, false, LS); gl.uniform1f(R.dinst.u.uGrowth, f.grow);
    gl.uniformMatrix3fv(R.dinst.u.uRot, false, ROT);
    gl.uniform1i(R.dinst.u.uKind, 0); gl.bindVertexArray(R.vLeaf); if (m.leafCount) gl.drawElementsInstanced(gl.TRIANGLES, R.nLeafIdx, gl.UNSIGNED_SHORT, 0, m.leafCount);
    gl.uniform1i(R.dinst.u.uKind, 2); gl.uniformMatrix3fv(R.dinst.u.uRot, false, ID); gl.bindVertexArray(R.vAcorn); if (nA) gl.drawElementsInstanced(gl.TRIANGLES, R.nAcornIdx, gl.UNSIGNED_SHORT, 0, nA);
    if (o.grove) {
      gl.useProgram(R.dgrove.p); gl.uniformMatrix4fv(R.dgrove.u.uLS, false, LS); gl.uniform1f(R.dgrove.u.uGrowth, f.grow); gl.uniform1f(R.dgrove.u.uDur, GROVE_GROW);
      drawGrove();
    }
    gl.disable(gl.POLYGON_OFFSET_FILL);
    /* 2. the scene */
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, R.depth);
    const col = colours, fogNear = cam.dist - size * 0.6, fogFar = cam.dist + size * 1.6, fogMax = col.dark ? 0.6 : 0.5;
    const common = (pr: Prog, vp: Float32Array, rot: Float32Array): void => {
      gl.useProgram(pr.p); setLight(pr);
      gl.uniformMatrix4fv(pr.u.uVP, false, vp); if (pr.u.uRot) gl.uniformMatrix3fv(pr.u.uRot, false, rot);
      gl.uniform1f(pr.u.uFogNear, fogNear); gl.uniform1f(pr.u.uFogFar, fogFar); gl.uniform1f(pr.u.uFogMax, fogMax);
      if (pr.u.uGrowth) gl.uniform1f(pr.u.uGrowth, f.grow);
    };
    common(R.tube, VP, ROT);
    gl.uniform3fv(R.tube.u.uBark, col.bark); gl.uniform3fv(R.tube.u.uBarkDark, col.barkDark); gl.uniform3fv(R.tube.u.uSoil, col.soil);
    gl.bindVertexArray(R.vTube); gl.drawElements(gl.TRIANGLES, m.tubeIndex.length, gl.UNSIGNED_INT, 0);
    common(R.inst, VP, ROT);
    gl.uniform3fv(R.inst.u.uLeaf, col.leaf.flat()); gl.uniform3fv(R.inst.u.uSide, col.side.flat()); gl.uniform3fv(R.inst.u.uGold, col.gold);
    gl.uniform3fv(R.inst.u.uNut, col.nut); gl.uniform3fv(R.inst.u.uCap, col.cap); gl.uniform1f(R.inst.u.uHi, f.highlight);
    gl.uniform1i(R.inst.u.uKind, 0); gl.bindVertexArray(R.vLeaf); if (m.leafCount) gl.drawElementsInstanced(gl.TRIANGLES, R.nLeafIdx, gl.UNSIGNED_SHORT, 0, m.leafCount);
    gl.uniform1i(R.inst.u.uKind, 1); gl.bindVertexArray(R.vBud); if (m.budCount) gl.drawElementsInstanced(gl.TRIANGLES, R.nBudIdx, gl.UNSIGNED_SHORT, 0, m.budCount);
    /* the acorns lie in the view's own frame: no turn */
    gl.uniformMatrix4fv(R.inst.u.uVP, false, VP0); gl.uniformMatrix3fv(R.inst.u.uRot, false, ID);
    gl.uniform1i(R.inst.u.uKind, 2); gl.bindVertexArray(R.vAcorn); if (nA) gl.drawElementsInstanced(gl.TRIANGLES, R.nAcornIdx, gl.UNSIGNED_SHORT, 0, nA);
    if (o.grove) {
      common(R.grove, VP0, ID);
      gl.uniform3fv(R.grove.u.uBark, col.bark); gl.uniform3fv(R.grove.u.uBarkDark, col.barkDark); gl.uniform3fv(R.grove.u.uSoil, col.soil);
      gl.uniform3fv(R.grove.u.uLeaf, col.leaf.flat()); gl.uniform3fv(R.grove.u.uGold, col.gold); gl.uniform1f(R.grove.u.uHi, f.highlight); gl.uniform1f(R.grove.u.uDur, GROVE_GROW);
      drawGrove();
    }
    common(R.blade, VP0, ID);
    gl.uniform3fv(R.blade.u.uGrass, col.grass); gl.uniform3fv(R.blade.u.uGrassDark, col.grassDark);
    gl.bindVertexArray(R.vBlade); gl.drawArrays(gl.TRIANGLES, 0, R.nBlade);
    /* 3. the lawn, last and translucent, so what is under it shows through as if through soil */
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    common(R.ground, VP0, ID);
    gl.uniform3fv(R.ground.u.uGrass, col.grass); gl.uniform3fv(R.ground.u.uGrassDark, col.grassDark); gl.uniform3fv(R.ground.u.uSoil, col.soil); gl.uniform1f(R.ground.u.uR, o.lawn);
    gl.bindVertexArray(R.vGround); gl.drawElements(gl.TRIANGLES, R.nGroundIdx, gl.UNSIGNED_INT, 0);
    gl.depthMask(true); gl.disable(gl.BLEND); gl.bindVertexArray(null);
  }
  function drawGrove(): void {
    if (!R || !o.grove) return;
    const g = o.grove;
    g.groups.forEach((grp, v) => { const vao = R!.vGrove[v]; if (!vao || !grp.count) return; gl.bindVertexArray(vao); gl.drawElementsInstanced(gl.TRIANGLES, g.parts[v].count, gl.UNSIGNED_INT, g.parts[v].first * 4, grp.count); });
  }
  const onLost = (e: Event): void => { e.preventDefault(); lost = true; R = null; o.onLost(); };
  const onRestored = (): void => { lost = false; try { init(); o.onRestored(); } catch (_) { /* stays in 2D */ } };
  canvas.addEventListener('webglcontextlost', onLost); canvas.addEventListener('webglcontextrestored', onRestored);
  init();
  return {
    get lost() { return lost; },
    resize(w, h, r) { cw = w; ch = h; dpr = r; canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); canvas.style.width = w + 'px'; canvas.style.height = h + 'px'; },
    setColours(c) { colours = c; },
    setAcorns(list) { acorns = list; uploadAcorns(); },
    render,
    destroy() {
      dead = true;
      canvas.removeEventListener('webglcontextlost', onLost); canvas.removeEventListener('webglcontextrestored', onRestored);
      if (R && !gl.isContextLost()) { R.bufs.forEach((b) => { gl.deleteBuffer(b); }); gl.deleteTexture(R.depth); gl.deleteFramebuffer(R.fb); }
      const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
      canvas.remove();
    },
  };
}
