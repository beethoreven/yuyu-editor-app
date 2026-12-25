import transitions from 'gl-transitions/gl-transitions.json';
import type { Transition } from 'gl-transitions';
import type { Adjust, Project, Transform } from '../core/model';
import type { Layer, Scene } from '../core/scene';
import type { Picture } from './frames';
import { EFFECTS, FILTERS, LUT_SIZE, bakeLut } from './looks';
import { STICKER_SIZE, type StickerFrame } from './stickers';
import { drawText } from './text';

const HEAD = '#version 300 es\nprecision highp float;\nprecision highp sampler3D;\n';
const LAYER_VERTEX = `${HEAD}
uniform mat3 matrix; uniform int rotation; uniform bool flip; out vec2 uv; out vec2 local;
void main() {
  vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  gl_Position = vec4((matrix * vec3(p - 0.5, 1)).xy, 0, 1);
  local = p;
  if (flip) p.x = 1.0 - p.x;
  uv = rotation == 90 ? vec2(p.y, 1.0 - p.x) : rotation == 180 ? 1.0 - p : rotation == 270 ? vec2(1.0 - p.y, p.x) : p;
}`;
const LAYER_FRAGMENT = `${HEAD}
uniform sampler2D image; uniform sampler3D lut; uniform int transfer; uniform bool premultiplied;
uniform float opacity, lutStrength;
uniform float brightness, contrast, saturation, exposure, temperature, tint, sharpness, highlights, shadows, vignette;
in vec2 uv; in vec2 local; out vec4 color;
const vec3 W = vec3(0.2126, 0.7152, 0.0722);

vec3 hlgToNits(vec3 e) {
  vec3 s = mix(e * e / 3.0, (exp((e - 0.55991073) / 0.17883277) + 0.28466892) / 12.0, step(0.5, e));
  float y = dot(s, vec3(0.2627, 0.6780, 0.0593));
  return 1000.0 * pow(max(y, 1e-6), 0.2) * s;
}
vec3 pqToNits(vec3 e) {
  vec3 p = pow(e, vec3(1.0 / 78.84375));
  return 10000.0 * pow(max(p - 0.8359375, 0.0) / (18.8515625 - 18.6875 * p), vec3(1.0 / 0.1593017578125));
}
/** HDR 轉 SDR：參考白是 203 尼特，再往上的亮部平滑壓進最後一段，不直接切掉。 */
vec3 toSdr(vec3 nits) {
  vec3 c = nits / 203.0;
  const float knee = 0.75;
  float m = max(max(c.r, c.g), c.b);
  float room = 1000.0 / 203.0 - knee;
  if (m > knee) {
    float x = (m - knee) / (1.0 - knee);
    float end = room / (1.0 - knee);
    float y = x * (1.0 + x / (end * end)) / (1.0 + x);
    c *= (knee + (1.0 - knee) * min(y, 1.0)) / m;
  }
  c = mat3(1.6605, -0.1246, -0.0182, -0.5876, 1.1329, -0.1006, -0.0728, -0.0083, 1.1187) * c;
  c = clamp(c, 0.0, 1.0);
  return pow(c, vec3(1.0 / 2.2));
}
vec4 read(vec2 p) {
  vec4 c = texture(image, p);
  if (transfer == 1) c.rgb = toSdr(hlgToNits(c.rgb));
  if (transfer == 2) c.rgb = toSdr(pqToNits(c.rgb));
  if (premultiplied && c.a > 0.0) c.rgb /= c.a;
  return c;
}
void main() {
  vec4 c = read(uv);
  if (sharpness > 0.0) {
    vec2 px = 1.0 / vec2(textureSize(image, 0));
    vec3 around = read(uv + vec2(px.x, 0)).rgb + read(uv - vec2(px.x, 0)).rgb + read(uv + vec2(0, px.y)).rgb + read(uv - vec2(0, px.y)).rgb;
    c.rgb += (c.rgb - around / 4.0) * sharpness * 1.5;
  }
  vec3 v = max(c.rgb, 0.0);
  v = pow(pow(v, vec3(2.2)) * exp2(exposure * 1.5), vec3(1.0 / 2.2));
  v += brightness * 0.25;
  v = (v - 0.5) * (1.0 + contrast * 0.6) + 0.5;
  float l = dot(v, W);
  v += shadows * 0.3 * (1.0 - smoothstep(0.0, 0.55, l)) * smoothstep(-0.02, 0.12, l);
  v += highlights * 0.3 * smoothstep(0.45, 1.0, l);
  v += vec3(temperature * 0.1, tint * -0.06, temperature * -0.1);
  v = mix(vec3(dot(v, W)), v, 1.0 + saturation);
  v *= 1.0 - max(vignette, 0.0) * smoothstep(0.35, 0.85, distance(local, vec2(0.5)));
  v = clamp(v, 0.0, 1.0);
  if (lutStrength > 0.0) v = mix(v, texture(lut, v * ${(LUT_SIZE - 1) / LUT_SIZE} + ${0.5 / LUT_SIZE}).rgb, lutStrength);
  float a = c.a * opacity;
  color = vec4(v * a, a);
}`;
const FULL_VERTEX = `${HEAD}
out vec2 uv;
void main() { uv = vec2(gl_VertexID & 1, gl_VertexID >> 1); gl_Position = vec4(uv * 2.0 - 1.0, 0, 1); }`;
const COPY = `${HEAD}uniform sampler2D image; in vec2 uv; out vec4 color; void main() { color = vec4(texture(image, uv).rgb, 1); }`;
const BLUR = `${HEAD}uniform sampler2D image; uniform vec2 step_; in vec2 uv; out vec4 color;
void main() { vec3 s = vec3(0); float w = 0.0; for (int i = -8; i <= 8; i++) { float g = exp(-float(i * i) / 32.0); s += texture(image, uv + step_ * float(i)).rgb * g; w += g; } color = vec4(s / w, 1); }`;

const ALL = transitions as unknown as Transition[];
const BY_NAME = new Map(ALL.map((t) => [t.name, t]));

const ADJUST: (keyof Adjust)[] = ['brightness', 'contrast', 'saturation', 'exposure', 'temperature', 'tint', 'sharpness', 'highlights', 'shadows', 'vignette'];

interface Target { texture: WebGLTexture; buffer: WebGLFramebuffer; width: number; height: number }
interface Program { program: WebGLProgram; at(name: string): WebGLUniformLocation | null }
interface Uploaded { texture: WebGLTexture; stamp: unknown; used: number }

/** 把一個場景畫到畫布上。預覽和輸出用的是同一個類別，只差在畫布大小。 */
export class Renderer {
  readonly gl: WebGL2RenderingContext;
  private programs = new Map<string, Program>();
  private uploads = new Map<string, Uploaded>();
  private luts = new Map<string, WebGLTexture>();
  private targets: Target[] = [];
  private tick = 0;

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('這台裝置不支援 WebGL2');
    this.gl = gl;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  }

  resize(width: number, height: number): void {
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas.width = width;
    this.canvas.height = height;
    for (const t of this.targets) { this.gl.deleteTexture(t.texture); this.gl.deleteFramebuffer(t.buffer); }
    this.targets = [];
  }

  draw(project: Project, scene: Scene, pictures: Map<string, Picture | undefined>, stickers: Map<string, StickerFrame | undefined> = new Map()): void {
    const { gl } = this;
    this.tick++;
    let main = this.target(0);
    this.clear(main, '#000000');
    if (scene.base) {
      this.drawBase(project, scene.base.from, pictures, main);
      if (scene.base.to && scene.base.transition) {
        const second = this.target(1);
        this.drawBase(project, scene.base.to, pictures, second);
        const mixed = this.target(2);
        this.mix(scene.base.transition, main, second, mixed);
        main = mixed;
      }
    }
    for (const effect of scene.effects) {
      const out = this.target(main === this.target(0) ? 1 : 0);
      this.effect(effect, main, out);
      main = out;
    }
    for (const layer of scene.overlays) this.layer(layer, pictures.get(layer.key), main, 0.4);
    for (const s of scene.stickers) {
      const frame = stickers.get(s.key);
      if (!frame) continue;
      const k = (STICKER_SIZE * Math.min(this.canvas.width, this.canvas.height)) / Math.max(frame.image.width, frame.image.height);
      this.quad(s.key, frame.image, frame.stamp, frame.image.width * k, frame.image.height * k, s.transform, main);
    }
    for (const text of scene.texts) {
      const picture = drawText(text, this.canvas.width, this.canvas.height);
      if (picture) this.quad(text.key, picture.canvas, picture.stamp, picture.canvas.width, picture.canvas.height, text.transform, main);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.BLEND);
    const copy = this.use('copy', FULL_VERTEX, COPY);
    this.bind(copy, 'image', main.texture, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.sweep();
  }

  private drawBase(p: Project, layer: Layer, pictures: Map<string, Picture | undefined>, out: Target): void {
    const picture = pictures.get(layer.key);
    const bg = p.canvas.background;
    this.clear(out, bg.type === 'color' ? bg.color : '#000000');
    if (!picture) return;
    if (bg.type === 'blur') this.blurred(layer, picture, out, bg.amount);
    this.layer(layer, picture, out, 1);
  }

  private blurred(layer: Layer, picture: Picture, out: Target, amount: number): void {
    const { gl } = this;
    // 固定用小畫布模糊，模糊程度才不會隨預覽或輸出的解析度改變。
    const [a, b] = [this.target(3, 240), this.target(4, 240)];
    this.clear(a, '#000000');
    const plain: Layer = { ...layer, blend: 'normal', transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1, flip: layer.transform.flip } };
    this.layer(plain, picture, a, 1, true);
    const blur = this.use('blur', FULL_VERTEX, BLUR);
    gl.disable(gl.BLEND);
    for (const [from, to, x, y] of [[a, b, 1, 0], [b, a, 0, 1]] as const) {
      this.into(to);
      this.bind(blur, 'image', from.texture, 0);
      gl.uniform2f(blur.at('step_'), (x * amount * 2) / from.width, (y * amount * 2) / from.height);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    this.into(out);
    const copy = this.use('copy', FULL_VERTEX, COPY);
    this.bind(copy, 'image', a.texture, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** fit 是放進畫面後佔多大：主畫面剛好放滿，畫中畫一開始小一點。 */
  private layer(layer: Layer, picture: Picture | undefined, out: Target, fit: number, cover = false): void {
    if (!picture) return;
    const [w, h] = [out.width, out.height];
    const pick = cover ? Math.max : Math.min;
    const scale = pick(w / picture.width, h / picture.height) * fit;
    this.quad(layer.key, picture.image, picture.stamp, picture.width * scale, picture.height * scale, layer.transform, out, picture, layer);
  }

  private quad(
    key: string, image: TexImageSource, stamp: unknown, width: number, height: number, t: Transform, out: Target, picture?: Picture, layer?: Layer,
  ): void {
    const { gl } = this;
    this.into(out);
    const p = this.use('layer', LAYER_VERTEX, LAYER_FRAGMENT);
    const angle = (t.rotation * Math.PI) / 180;
    const [c, s] = [Math.cos(angle) * t.scale, Math.sin(angle) * t.scale];
    const [sx, sy] = [2 / out.width, -2 / out.height];
    gl.uniformMatrix3fv(p.at('matrix'), false, [
      c * width * sx, s * width * sy, 0, -s * height * sx, c * height * sy, 0, t.x * 2 - 1, 1 - t.y * 2, 1,
    ]);
    gl.uniform1i(p.at('rotation'), picture?.rotation ?? 0);
    gl.uniform1i(p.at('flip'), t.flip ? 1 : 0);
    gl.uniform1i(p.at('transfer'), picture?.transfer === 'hlg' ? 1 : picture?.transfer === 'pq' ? 2 : 0);
    // ImageBitmap 的顏色已經乘過透明度，影片格沒有。
    gl.uniform1i(p.at('premultiplied'), !picture || picture.image instanceof ImageBitmap ? 1 : 0);
    gl.uniform1f(p.at('opacity'), t.opacity);
    for (const name of ADJUST) gl.uniform1f(p.at(name), layer?.clip.adjust[name] ?? 0);
    const filter = layer?.clip.filter;
    gl.uniform1f(p.at('lutStrength'), filter && FILTERS[filter.id] ? filter.strength : 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.lut(filter?.id));
    gl.uniform1i(p.at('lut'), 1);
    this.bind(p, 'image', this.upload(key, image, stamp, !picture), 0);
    gl.enable(gl.BLEND);
    switch (layer?.blend) {
      case 'screen': gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR); break;
      case 'multiply': gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA); break;
      case 'add': gl.blendFunc(gl.ONE, gl.ONE); break;
      default: gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.BLEND);
  }

  private mix(t: { id: string; progress: number }, from: Target, to: Target, out: Target): void {
    const { gl } = this;
    const spec = BY_NAME.get(t.id) ?? BY_NAME.get('Fade')!;
    const p = this.use(`transition:${spec.name}`, FULL_VERTEX, `${HEAD}
      uniform sampler2D from_, to_; uniform float progress, ratio; in vec2 uv; out vec4 outColor;
      vec4 getFromColor(vec2 p) { return texture(from_, p); }
      vec4 getToColor(vec2 p) { return texture(to_, p); }
      ${spec.glsl}
      void main() { outColor = vec4(transition(uv).rgb, 1); }`);
    this.into(out);
    this.bind(p, 'from_', from.texture, 0);
    this.bind(p, 'to_', to.texture, 1);
    gl.uniform1f(p.at('progress'), t.progress);
    gl.uniform1f(p.at('ratio'), out.width / out.height);
    for (const [name, type] of Object.entries(spec.paramsTypes)) this.param(p.at(name), type, spec.defaultParams[name]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private param(at: WebGLUniformLocation | null, type: string, value: number | boolean | number[]): void {
    const { gl } = this;
    const list = Array.isArray(value) ? value : [Number(value)];
    if (type.startsWith('mat')) {
      const f = { mat2: gl.uniformMatrix2fv, mat3: gl.uniformMatrix3fv, mat4: gl.uniformMatrix4fv }[type]!;
      f.call(gl, at, false, list);
    } else if (type === 'int' || type === 'bool' || type.startsWith('ivec')) {
      [gl.uniform1iv, gl.uniform2iv, gl.uniform3iv, gl.uniform4iv][list.length - 1].call(gl, at, list);
    } else {
      [gl.uniform1fv, gl.uniform2fv, gl.uniform3fv, gl.uniform4fv][list.length - 1].call(gl, at, list);
    }
  }

  private effect(e: Scene['effects'][number], from: Target, out: Target): void {
    const { gl } = this;
    const spec = EFFECTS[e.id];
    const p = spec
      ? this.use(`effect:${e.id}`, FULL_VERTEX, `${HEAD}
        uniform sampler2D image; uniform float strength, time, ratio; in vec2 uv; out vec4 color;
        vec3 at(vec2 p) { return texture(image, clamp(p, 0.0, 1.0)).rgb; }
        float rand(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        vec3 effect() { ${spec.glsl} }
        void main() { color = vec4(clamp(effect(), 0.0, 1.0), 1); }`)
      : this.use('copy', FULL_VERTEX, COPY);
    this.into(out);
    this.bind(p, 'image', from.texture, 0);
    gl.uniform1f(p.at('strength'), e.strength);
    gl.uniform1f(p.at('time'), e.time / 1e6);
    gl.uniform1f(p.at('ratio'), out.width / out.height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private use(key: string, vertex: string, fragment: string): Program {
    const { gl } = this;
    let entry = this.programs.get(key);
    if (!entry) {
      const program = gl.createProgram()!;
      for (const [type, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
        const shader = gl.createShader(type)!;
        gl.shaderSource(shader, text);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`${key}：${gl.getShaderInfoLog(shader)}`);
        gl.deleteShader(shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`${key}：${gl.getProgramInfoLog(program)}`);
      const places = new Map<string, WebGLUniformLocation | null>();
      entry = {
        program,
        at: (name) => {
          if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name));
          return places.get(name)!;
        },
      };
      this.programs.set(key, entry);
    }
    gl.useProgram(entry.program);
    return entry;
  }

  private bind(p: Program, name: string, texture: WebGLTexture, unit: number): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(p.at(name), unit);
  }

  private upload(key: string, image: TexImageSource, stamp: unknown, premultiply: boolean): WebGLTexture {
    const { gl } = this;
    let entry = this.uploads.get(key);
    if (!entry) {
      entry = { texture: this.texture(), stamp: undefined, used: 0 };
      this.uploads.set(key, entry);
    }
    entry.used = this.tick;
    if (entry.stamp !== stamp) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, entry.texture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      entry.stamp = stamp;
    }
    return entry.texture;
  }

  /** 好一陣子沒用到的貼圖就釋放。 */
  private sweep(): void {
    for (const [key, u] of this.uploads) if (this.tick - u.used > 90) { this.gl.deleteTexture(u.texture); this.uploads.delete(key); }
  }

  private lut(id: string | undefined): WebGLTexture {
    const { gl } = this;
    const key = id && FILTERS[id] ? id : '';
    let texture = this.luts.get(key);
    if (!texture) {
      texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_3D, texture);
      for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, side, gl.CLAMP_TO_EDGE);
      for (const f of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, f, gl.LINEAR);
      const data = bakeLut(key ? FILTERS[key].apply : (c) => c);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, LUT_SIZE, LUT_SIZE, LUT_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      this.luts.set(key, texture);
    }
    return texture;
  }

  private texture(): WebGLTexture {
    const { gl } = this;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    for (const f of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, f, gl.LINEAR);
    return t;
  }

  private target(index: number, longSide?: number): Target {
    const { gl } = this;
    if (!this.targets[index]) {
      gl.activeTexture(gl.TEXTURE0);
      const { width: w, height: h } = this.canvas;
      const scale = longSide ? longSide / Math.max(w, h) : 1;
      const [width, height] = [w, h].map((n) => Math.max(1, Math.round(n * scale)));
      const texture = this.texture();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const buffer = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      this.targets[index] = { texture, buffer, width, height };
    }
    return this.targets[index];
  }
  private into(t: Target): void {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, t.buffer);
    this.gl.viewport(0, 0, t.width, t.height);
  }
  private clear(t: Target, color: string): void {
    this.into(t);
    const n = Number.parseInt(color.slice(1), 16);
    this.gl.clearColor(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  dispose(): void { this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}

/** 需要額外圖片的轉場無法單獨使用，不列出來。 */
export const TRANSITIONS = ALL.filter((t) => !t.textures.length);
