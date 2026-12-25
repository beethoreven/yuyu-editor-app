/** 最小的 WebGL2 合成器：把一格畫面依旋轉角度畫到指定位置。 */
export class Compositor {
  readonly canvas: OffscreenCanvas;
  private gl: WebGL2RenderingContext;
  private rect: WebGLUniformLocation;
  private rot: WebGLUniformLocation;

  constructor(width: number, height: number) {
    this.canvas = new OffscreenCanvas(width, height);
    const gl = this.canvas.getContext('webgl2', { alpha: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('不支援 WebGL2');
    this.gl = gl;
    const program = gl.createProgram()!;
    const add = (type: number, text: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      gl.attachShader(program, s);
    };
    add(gl.VERTEX_SHADER, `#version 300 es
      uniform vec4 rect; uniform int rot; out vec2 uv;
      void main() {
        vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1);
        gl_Position = vec4((rect.xy + p * rect.zw) * vec2(2, -2) + vec2(-1, 1), 0, 1);
        uv = rot == 90 ? vec2(p.y, 1.0 - p.x) : rot == 180 ? 1.0 - p : rot == 270 ? vec2(1.0 - p.y, p.x) : p;
      }`);
    add(gl.FRAGMENT_SHADER, `#version 300 es
      precision highp float; uniform sampler2D tex; in vec2 uv; out vec4 color;
      void main() { color = vec4(texture(tex, uv).rgb, 1); }`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'link');
    gl.useProgram(program);
    this.rect = gl.getUniformLocation(program, 'rect')!;
    this.rot = gl.getUniformLocation(program, 'rot')!;
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [k, v] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.viewport(0, 0, width, height);
  }

  draw(frame: VideoFrame, rotation = 0, rect: [number, number, number, number] = [0, 0, 1, 1]) {
    const gl = this.gl;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    gl.uniform4f(this.rect, ...rect);
    gl.uniform1i(this.rot, rotation);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** 讀一個像素；同時逼 GPU 把前面的工作做完，量速度才準。 */
  pixel(x: number, y: number): number[] {
    const out = new Uint8Array(4);
    const px = Math.floor(x * this.canvas.width);
    const py = this.canvas.height - 1 - Math.floor(y * this.canvas.height);
    this.gl.readPixels(px, py, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, out);
    return [...out.slice(0, 3)];
  }

  renderer(): string {
    const ext = this.gl.getExtension('WEBGL_debug_renderer_info');
    return String(this.gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : this.gl.RENDERER));
  }
}
