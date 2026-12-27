import transitions from 'gl-transitions/gl-transitions.json';
import type { Transition } from 'gl-transitions';
import { type Face, MAX_FACES, warps } from '../core/face';
import type { Adjust, Cutout, Project, Transform } from '../core/model';
import { type EffectLayer, type Layer, type Scene, placedText } from '../core/scene';
import type { Picture } from './frames';
import { LUT_SIZE, bakeLut, effectOf, filterOf } from './looks';
import { STICKER_SIZE, type StickerFrame } from './stickers';
import { drawText } from './text';

const HEAD = '#version 300 es\nprecision highp float;\nprecision highp sampler3D;\n';
const LAYER_VERTEX = `${HEAD}
uniform mat3 matrix; uniform bool flip; out vec2 local; out vec2 shown;
void main() {
  vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  gl_Position = vec4((matrix * vec3(p - 0.5, 1)).xy, 0, 1);
  local = p;
  if (flip) p.x = 1.0 - p.x;
  shown = p;
}`;
const LAYER_FRAGMENT = `${HEAD}
uniform sampler2D image; uniform sampler3D lut; uniform int transfer; uniform bool premultiplied;
uniform float opacity, lutStrength;
uniform float brightness, contrast, saturation, exposure, temperature, tint, sharpness, highlights, shadows, vignette;
in vec2 local; in vec2 shown; out vec4 color;
uniform int rotation, warpCount, faceCount; uniform vec4 warpA[24]; uniform vec2 warpB[24];
uniform vec4 faceA[3], faceB[3], faceC[3]; uniform float faceAngle[3], skinWhite, skinSmooth, skinRosy;
uniform sampler2D matte, back; uniform int cutout; uniform vec3 cutoutColor; uniform float cutoutEdge, imageRatio, backRatio;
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
/** 顯示方向的座標換成素材原始方向的座標。 */
vec2 spot(vec2 p) { return rotation == 90 ? vec2(p.y, 1.0 - p.x) : rotation == 180 ? 1.0 - p : rotation == 270 ? vec2(1.0 - p.y, p.x) : p; }
vec2 warped(vec2 p) {
  vec2 k = vec2(imageRatio, 1.0);
  vec2 moved = vec2(0.0);
  for (int i = 0; i < warpCount; i++) {
    vec2 d = (p - warpA[i].xy) * k;
    float t = 1.0 - clamp(length(d) / warpA[i].z, 0.0, 1.0);
    t = t * t * (3.0 - 2.0 * t);
    moved -= (d * warpA[i].w + warpB[i] * k) * t;
  }
  return p + moved / k;
}
float ellipse(vec2 p, vec2 c, vec2 r, float angle) {
  vec2 d = (p - c) * vec2(imageRatio, 1.0);
  float s = sin(-angle), o = cos(-angle);
  return length(vec2(d.x * o + d.y * s, -d.x * s + d.y * o) / r);
}
/** 臉的範圍，扣掉眼睛和嘴巴，五官才不會被磨糊。 */
float skinAt(vec2 p, vec3 c) {
  float m = 0.0;
  for (int i = 0; i < faceCount; i++) {
    float f = 1.0 - smoothstep(0.85, 1.12, ellipse(p, faceA[i].xy, faceA[i].zw, faceAngle[i]));
    f *= smoothstep(0.8, 1.2, ellipse(p, faceB[i].xy, vec2(faceC[i].z * 0.75, faceC[i].z * 0.5), faceAngle[i]));
    f *= smoothstep(0.8, 1.2, ellipse(p, faceB[i].zw, vec2(faceC[i].z * 0.75, faceC[i].z * 0.5), faceAngle[i]));
    f *= smoothstep(0.8, 1.2, ellipse(p, faceC[i].xy, vec2(faceC[i].w * 0.6, faceC[i].w * 0.35), faceAngle[i]));
    m = max(m, f);
  }
  float warm = smoothstep(-0.02, 0.06, c.r - c.b) * smoothstep(0.12, 0.28, c.r);
  return m * warm;
}
void main() {
  vec2 at = warpCount > 0 ? warped(shown) : shown;
  vec2 uv = spot(at);
  vec4 c = read(uv);
  if (faceCount > 0 && (skinSmooth > 0.0 || skinWhite > 0.0 || skinRosy > 0.0)) {
    float skin = skinAt(at, c.rgb);
    if (skin > 0.001) {
      vec3 s = vec3(0.0);
      float w = 0.0;
      if (skinSmooth > 0.0) {
        float r = faceA[0].z * 0.022;
        for (int y = -4; y <= 4; y++) for (int x = -4; x <= 4; x++) {
          vec3 n = read(spot(at + vec2(float(x) / imageRatio, float(y)) * r)).rgb;
          vec3 d = n - c.rgb;
          float g = exp(-float(x * x + y * y) / 14.0) * exp(-dot(d, d) * 70.0);
          s += n * g;
          w += g;
        }
        // 留一點原本的細節，皮膚才不會像塑膠。
        c.rgb = mix(c.rgb, mix(s / w, c.rgb, 0.18), skin * skinSmooth);
      }
      c.rgb = mix(c.rgb, 1.0 - pow(1.0 - clamp(c.rgb, 0.0, 1.0), vec3(1.35)), skin * skinWhite * 0.8);
      c.rgb = mix(c.rgb, clamp(c.rgb * vec3(1.05, 0.965, 0.985) + vec3(0.015, 0.0, 0.005), 0.0, 1.0), skin * skinRosy * 1.4);
    }
  }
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
  if (cutout > 0) {
    float raw = texture(matte, shown).r;
    float m = smoothstep(0.45 - cutoutEdge * 0.35, 0.78 - cutoutEdge * 0.35, raw);
    if (cutout == 1) c.a *= m;
    if (cutout == 2) v = mix(cutoutColor, v, m);
    if (cutout == 3) {
      // 圖片填滿整個畫面，比例不同時裁掉多的部分。
      vec2 k = imageRatio > backRatio ? vec2(1.0, backRatio / imageRatio) : vec2(imageRatio / backRatio, 1.0);
      v = mix(texture(back, (local - 0.5) * k + 0.5).rgb, v, m);
    }
    if (cutout == 4) {
      vec3 s = vec3(0.0);
      float w = 0.001;
      for (int y = -3; y <= 3; y++) for (int x = -3; x <= 3; x++) {
        vec2 o = vec2(x, y) * 0.012 * vec2(1.0, imageRatio);
        // 只取背景的顏色，人像才不會在邊緣暈開。
        float g = 1.0 - texture(matte, clamp(shown + o, 0.0, 1.0)).r + 0.02;
        s += textureLod(image, spot(clamp(shown + o, 0.0, 1.0)), 4.0).rgb * g;
        w += g;
      }
      vec3 soft = s / w;
      if (transfer == 1) soft = toSdr(hlgToNits(soft));
      if (transfer == 2) soft = toSdr(pqToNits(soft));
      v = mix(soft, v, m);
    }
    if (cutout == 5) v *= mix(0.28, 1.0, m);
    if (cutout == 6) v = mix(vec3(dot(v, W)), v, m);
    if (cutout == 7) {
      float near = 0.0;
      for (int i = 0; i < 16; i++) { float t = float(i) * 0.3927; near = max(near, texture(matte, shown + vec2(cos(t), sin(t) * imageRatio) * 0.012).r); }
      v = mix(v, cutoutColor, smoothstep(0.45, 0.65, near) * (1.0 - m));
    }
  }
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

interface Extra { matte?: Picture; back?: Picture }
const CUTOUTS: Cutout['mode'][] = ['remove', 'color', 'image', 'blur', 'dim', 'mono', 'outline'];
interface Target { texture: WebGLTexture; buffer: WebGLFramebuffer; width: number; height: number }
interface Program { program: WebGLProgram; at(name: string): WebGLUniformLocation | null }
interface Uploaded { texture: WebGLTexture; stamp: unknown; used: number }

const extraOf = (l: Layer, pictures: Map<string, Picture | undefined>): Extra => ({ matte: pictures.get(`${l.key}:matte`), back: pictures.get(`${l.key}:back`) });

/** 把一個場景畫到畫布上。預覽和輸出用的是同一個類別，只差在畫布大小。 */
export class Renderer {
  readonly gl: WebGL2RenderingContext;
  private programs = new Map<string, Program>();
  private uploads = new Map<string, Uploaded>();
  private luts = new Map<string, WebGLTexture>();
  private targets: Target[] = [];
  private tick = 0;
  private faces = new Map<string, Face[]>();
  private lost = false;
  /** 顯示晶片重設後畫布又能用了，要重畫一次。 */
  onRestored: () => void = () => {};
  /** 顯示晶片曾經重設過。畫到一半的內容可能已經是黑的，輸出時不能當作沒事。 */
  get wasLost(): boolean { return this.lost || this.gl.isContextLost(); }

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('這台裝置不支援 WebGL2');
    this.gl = gl;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.rebuild);
  }
  // 不擋下預設動作的話，瀏覽器不會把畫布還回來。
  private onLost = (e: Event): void => { e.preventDefault(); this.lost = true; };
  /** 舊的程式、貼圖和畫布都跟著顯示晶片一起不見了，全部忘掉，用到時會重新建立。 */
  private rebuild = (): void => {
    this.programs.clear();
    this.uploads.clear();
    this.luts.clear();
    this.targets = [];
    this.empty = undefined;
    this.gl.pixelStorei(this.gl.UNPACK_ALIGNMENT, 1);
    this.onRestored();
  };

  resize(width: number, height: number): void {
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas.width = width;
    this.canvas.height = height;
    for (const t of this.targets) { this.gl.deleteTexture(t.texture); this.gl.deleteFramebuffer(t.buffer); }
    this.targets = [];
  }

  /** 畫到畫布上。顯示晶片重設期間什麼都不做，恢復後會通知重畫。 */
  draw(...what: Parameters<Renderer['compose']>): void {
    const { gl } = this;
    this.steady(() => {
      const main = this.compose(...what);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.disable(gl.BLEND);
      const copy = this.use('copy', FULL_VERTEX, COPY);
      this.bind(copy, 'image', main.texture, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      this.sweep();
    });
  }
  /** 合成同樣的畫面，但不動畫布，直接拿像素。 */
  capture(...what: Parameters<Renderer['compose']>): ImageData | undefined {
    const { gl } = this;
    return this.steady(() => {
      const { buffer, width, height } = this.compose(...what);
      const raw = new Uint8Array(width * height * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
      this.sweep();
      // WebGL 的第一列是最下面那一列。
      const out = new ImageData(width, height);
      for (let y = 0; y < height; y++) out.data.set(raw.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
      return out;
    });
  }
  private steady<T>(job: () => T): T | undefined {
    if (this.gl.isContextLost()) return undefined;
    try {
      const made = job();
      return this.gl.isContextLost() ? undefined : made;
    } catch (e) { if (this.gl.isContextLost()) return undefined; throw e; }
  }

  private compose(
    project: Project, scene: Scene, pictures: Map<string, Picture | undefined>, stickers: Map<string, StickerFrame | undefined> = new Map(), faces: Map<string, Face[]> = new Map(),
  ): Target {
    this.faces = faces;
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
    for (const item of scene.above) {
      if (item.type === 'effect') {
        const out = this.target(main === this.target(0) ? 1 : 0);
        this.effect(item.effect, main, out);
        main = out;
      } else if (item.type === 'overlay') this.layer(item.layer, pictures.get(item.layer.key), main, 0.4, false, extraOf(item.layer, pictures));
      else if (item.type === 'sticker') {
        const frame = stickers.get(item.sticker.key);
        if (!frame) continue;
        const k = (STICKER_SIZE * Math.min(this.canvas.width, this.canvas.height)) / Math.max(frame.image.width, frame.image.height);
        this.quad(item.sticker.key, frame.image, frame.stamp, frame.image.width * k, frame.image.height * k, item.sticker.transform, main);
      } else {
        const picture = drawText(item.text, this.canvas.width, this.canvas.height);
        if (picture) this.quad(item.text.key, picture.canvas, picture.stamp, picture.canvas.width, picture.canvas.height, placedText(item.text, picture, this.canvas), main);
      }
    }
    return main;
  }

  private drawBase(p: Project, layer: Layer, pictures: Map<string, Picture | undefined>, out: Target): void {
    const picture = pictures.get(layer.key);
    const bg = p.canvas.background;
    this.clear(out, bg.type === 'color' ? bg.color : '#000000');
    if (!picture) return;
    if (bg.type === 'blur') this.blurred(layer, picture, out, bg.amount);
    this.layer(layer, picture, out, 1, false, extraOf(layer, pictures));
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
  private layer(layer: Layer, picture: Picture | undefined, out: Target, fit: number, cover = false, extra: Extra = {}): void {
    if (!picture) return;
    const [w, h] = [out.width, out.height];
    const pick = cover ? Math.max : Math.min;
    const scale = pick(w / picture.width, h / picture.height) * fit;
    this.quad(layer.key, picture.image, picture.stamp, picture.width * scale, picture.height * scale, layer.transform, out, picture, layer, extra);
  }

  private quad(
    key: string, image: TexImageSource, stamp: unknown, width: number, height: number, t: Transform, out: Target, picture?: Picture, layer?: Layer, extra: Extra = {},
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
    gl.uniform1f(p.at('lutStrength'), filter && filterOf(filter.id) ? filter.strength : 0);
    const cut = extra.matte && layer?.clip.cutout;
    gl.uniform1i(p.at('cutout'), cut ? CUTOUTS.indexOf(cut.mode) + 1 : 0);
    if (cut) {
      const n = Number.parseInt(cut.color.slice(1), 16);
      gl.uniform3f(p.at('cutoutColor'), ((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
      gl.uniform1f(p.at('cutoutEdge'), cut.edge);
      gl.uniform1f(p.at('backRatio'), extra.back ? extra.back.width / extra.back.height : 1);
    }
    gl.uniform1f(p.at('imageRatio'), width / height);
    this.beautify(p, layer);
    // 沒用到的貼圖也要指到不同的位置，不同種類的貼圖不能共用同一個。
    this.bind(p, 'matte', cut ? this.upload(`${key}:matte`, extra.matte!.image, extra.matte!.stamp, false) : this.blank(), 2);
    this.bind(p, 'back', cut && extra.back ? this.upload(`${key}:back`, extra.back.image, extra.back.stamp, false) : this.blank(), 3);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.lut(filter?.id));
    gl.uniform1i(p.at('lut'), 1);
    this.bind(p, 'image', this.upload(key, image, stamp, !picture), 0);
    // 背景模糊要讀縮小版的畫面。
    const mips = cut && cut.mode === 'blur';
    if (mips) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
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

  private beautify(p: Program, layer: Layer | undefined): void {
    const { gl } = this;
    const b = layer?.clip.beauty;
    const faces = (b && this.faces.get(layer.key))?.slice(0, MAX_FACES) ?? [];
    const list = b ? warps(faces, b) : new Float32Array(0);
    const count = list.length / 6;
    gl.uniform1i(p.at('warpCount'), count);
    gl.uniform1i(p.at('faceCount'), faces.length);
    gl.uniform1f(p.at('skinWhite'), b?.white ?? 0);
    gl.uniform1f(p.at('skinSmooth'), b?.smooth ?? 0);
    gl.uniform1f(p.at('skinRosy'), b?.rosy ?? 0);
    if (count) {
      gl.uniform4fv(p.at('warpA'), Array.from({ length: count }, (_, i) => [...list.subarray(i * 6, i * 6 + 4)]).flat());
      gl.uniform2fv(p.at('warpB'), Array.from({ length: count }, (_, i) => [...list.subarray(i * 6 + 4, i * 6 + 6)]).flat());
    }
    if (faces.length) {
      gl.uniform4fv(p.at('faceA'), faces.flatMap((f) => [...f.center, ...f.axes]));
      gl.uniform4fv(p.at('faceB'), faces.flatMap((f) => f.eyes.flat()));
      gl.uniform4fv(p.at('faceC'), faces.flatMap((f) => [...f.mouth, f.eye, f.mouthWidth]));
      gl.uniform1fv(p.at('faceAngle'), faces.map((f) => f.angle));
    }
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

  private effect(e: EffectLayer, from: Target, out: Target): void {
    const { gl } = this;
    const spec = effectOf(e.id);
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

  private empty: WebGLTexture | undefined;
  private blank(): WebGLTexture {
    if (!this.empty) { this.gl.activeTexture(this.gl.TEXTURE2); this.empty = this.texture(); this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGBA, 1, 1, 0, this.gl.RGBA, this.gl.UNSIGNED_BYTE, new Uint8Array(4)); }
    return this.empty;
  }

  private lut(id: string | undefined): WebGLTexture {
    const { gl } = this;
    const filter = filterOf(id);
    const key = filter ? id! : '';
    let texture = this.luts.get(key);
    if (!texture) {
      texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_3D, texture);
      for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, side, gl.CLAMP_TO_EDGE);
      for (const f of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, f, gl.LINEAR);
      // 這個設定開著時，3D 貼圖會上傳失敗而變成全黑。
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      const data = bakeLut(filter ? filter.apply : (c) => c);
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

  dispose(): void {
    // 接下來是自己放掉的，不用等它恢復。
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.rebuild);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

/** 需要額外圖片的轉場無法單獨使用，不列出來。 */
export const TRANSITIONS = ALL.filter((t) => !t.textures.length);
