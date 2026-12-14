import { levels } from './eq'

export const PRESETS = ['Cover', 'Flow', 'Milk', 'Plasma', 'Tunnel', 'Kaleido', 'Aurora', 'Rings', 'Blobs', 'Stars', 'Spectrum', 'Waves', 'Vortex', 'Grid', 'Hex', 'Pulse', 'Radial'] as const
export type Preset = (typeof PRESETS)[number]
export interface VizOpts { preset: Preset; speed: number; intensity: number; color: 'cover' | 'rainbow' | 'mono'; reactive: boolean; bgMode: 'shader' | 'cover'; dim: number; autoShader: boolean }
export const defaultViz: VizOpts = { preset: 'Cover', speed: 1, intensity: 1, color: 'cover', reactive: true, bgMode: 'shader', dim: 0, autoShader: false }

const VERT = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }'
const HEAD = `precision highp float;
uniform vec2 R; uniform float T, B, M, H, SPD, INT, MODE; uniform vec3 C, C1, C2, C3; uniform sampler2D P; uniform sampler2D K; uniform sampler2D F;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec3 pal(float t){
  if (MODE < .5) { float k = .5 + .5 * sin(t * 6.28318); return mix(C * .35, C * 1.35 + .12, k); }
  if (MODE < 1.5) return .5 + .5 * cos(6.28318 * (t + vec3(0., .33, .67)));
  return vec3(.5 + .5 * sin(t * 6.28318));
}
`
const BODY: Record<Preset, string> = {
  Cover: `void main(){
  vec2 uv = gl_FragCoord.xy / R; float t = T * SPD * .05;
  vec2 p = uv - .5;
  p += (.05 + .03 * M * INT) * vec2(sin(uv.y * 3. + t * 3.) + sin(uv.y * 7. - t * 2.), cos(uv.x * 3. - t * 2.) + cos(uv.x * 6. + t * 3.));
  vec2 q = p * vec2(R.x / R.y, 1.) * (.9 - .16 * B * INT) + .5;
  vec3 col = texture2D(K, q, 5.2).rgb;
  float l = dot(col, vec3(.3, .6, .1));
  col = mix(vec3(l), col, 1.5);
  col *= .72 + .75 * B * INT;
  col *= .5 + .5 * smoothstep(1.3, .2, length(uv - .5) * 1.3);
  gl_FragColor = vec4(col, 1.);
}`,
  Flow: `void main(){
  vec2 p = gl_FragCoord.xy / R * 2. - 1.; p.x *= R.x / R.y; float t = T * SPD * .15;
  float a = sin(p.x * 1.4 + t + sin(p.y * 1.7 - t * 1.3) * 1.2);
  float b = sin(p.y * 1.2 - t * .8 + sin(p.x * 1.9 + t) * 1.1);
  float c = sin((p.x + p.y) * 1.1 + t * 1.1);
  vec3 col = mix(C1, C2, .5 + .5 * a); col = mix(col, C3, .5 + .5 * b);
  col *= .42 + .22 * c + .75 * B * INT;
  gl_FragColor = vec4(col, 1.);
}`,
  Blobs: `void main(){
  vec2 uv = (gl_FragCoord.xy - .5 * R) / R.y; float t = T * SPD * .4; float f = 0.;
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    vec2 c = .42 * vec2(sin(t * (.7 + fi * .23) + fi * 2.), cos(t * (.9 + fi * .17) + fi * 1.7));
    vec2 d = uv - c; f += (.010 + .018 * B * INT) / (dot(d, d) + .004);
  }
  vec3 inside = mix(C1, C2, .5 + .5 * sin(f * .5 + t));
  gl_FragColor = vec4(mix(C3 * .18, inside, smoothstep(.7, 1.5, f)) + C2 * .05 * f * .1, 1.);
}`,
  Stars: `void main(){
  vec2 uv = (gl_FragCoord.xy - .5 * R) / R.y; vec3 col = mix(C3 * .14, vec3(0.), length(uv));
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float depth = fract(T * SPD * .07 * (1. + fi * .5) + fi * .37 + B * .07);
    vec2 g = uv / mix(.05, 2.2, depth) * (4. + fi * 3.);
    vec2 id = floor(g + .5); vec2 f = g - id;
    float h = hash(id + fi * 13.7);
    float star = smoothstep(.05 + .05 * h, 0., length(f - (vec2(hash(id + 1.3), hash(id + 2.7)) - .5) * .6));
    col += pal(h + T * .02) * star * (1. - depth) * (.5 + 1.6 * B * INT);
  }
  gl_FragColor = vec4(col, 1.);
}`,
  Spectrum: `void main(){
  vec2 q = gl_FragCoord.xy / R; float n = 48.; float id = floor(q.x * n); float fx = fract(q.x * n);
  float x = (id + .5) / n;
  float amp = texture2D(F, vec2(x, .5)).r;
  float h = clamp(.04 + amp * INT * .85, 0., .92);
  float on = step(q.y, h) * smoothstep(.08, .2, fx) * smoothstep(.92, .8, fx);
  vec3 col = C3 * .16 * (1. - q.y) + mix(C1, C2, x) * on * (.7 + .5 * q.y) + C2 * .22 * exp(-abs(q.y - h) * 26.) * smoothstep(.1, .3, fx) * smoothstep(.9, .7, fx);
  gl_FragColor = vec4(col, 1.);
}`,
  Vortex: `void main(){
  vec2 p = (gl_FragCoord.xy - .5 * R) / R.y; float t = T * SPD * .3;
  float r = length(p), a = atan(p.y, p.x);
  float arms = 5.;
  float w = sin(a * arms + log(r + .02) * (5. + 3. * B * INT) - t * 2.);
  float ring = .5 + .5 * sin(r * 14. - t * 3. - B * INT * 2.);
  vec3 col = mix(C3 * .16, mix(C1, C2, .5 + .5 * sin(a * 2. + t)), smoothstep(-.2, .9, w) * (.45 + .55 * ring));
  col *= smoothstep(.0, .12, r) * (.65 + .8 * B * INT);
  gl_FragColor = vec4(col, 1.);
}`,
  Grid: `void main(){
  vec2 uv = gl_FragCoord.xy / R; float t = T * SPD;
  float hz = .46;
  vec3 col = mix(C3 * .1, C1 * .5, smoothstep(hz, 1., uv.y));
  vec2 sp = (uv - vec2(.5, .76)) * vec2(R.x / R.y, 1.);
  col += C2 * (.55 + .8 * B * INT) * smoothstep(.2, .195, length(sp)) * smoothstep(.0, .15, sp.y + .2);
  if (uv.y < hz) {
    float d = hz - uv.y; float z = .35 / d;
    float x = (uv.x - .5) * z * 2.;
    float gx = abs(fract(x) - .5), gz = abs(fract(z + t * .8) - .5);
    float line = smoothstep(.06 * z * .5 + .02, 0., min(gx, gz) * .4 - .0);
    float amp = texture2D(F, vec2(clamp(abs(uv.x - .5) * 2., 0., 1.), .5)).r;
    col = mix(C3 * .08, C2 * (.4 + .9 * amp * INT + .5 * B * INT), line * clamp(d * 5., 0., 1.));
  }
  gl_FragColor = vec4(col, 1.);
}`,
  Hex: `void main(){
  vec2 p = (gl_FragCoord.xy - .5 * R) / R.y * 7.; float t = T * SPD * .5;
  vec2 s = vec2(1., 1.7320508);
  vec2 a = mod(p, s) - s * .5, b = mod(p - s * .5, s) - s * .5;
  vec2 g = dot(a, a) < dot(b, b) ? a : b;
  vec2 id = p - g;
  float d = max(abs(g.y), dot(abs(g), normalize(vec2(1., 1.7320508))));
  float edge = smoothstep(.5, .44, d);
  float amp = texture2D(F, vec2(fract(hash(floor(id * 3.)) ), .5)).r;
  float pulse = .5 + .5 * sin(length(id) * 1.2 - t * 3. - B * INT * 3.);
  vec3 col = C3 * .14 + mix(C1, C2, hash(floor(id * 3.))) * edge * (.1 + .7 * pulse * (.4 + amp * INT) + .6 * B * INT * pulse);
  gl_FragColor = vec4(col, 1.);
}`,
  Pulse: `void main(){
  vec2 p = (gl_FragCoord.xy - .5 * R) / R.y; float t = T * SPD;
  float r = length(p); vec3 col = C3 * .12;
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float rr = fract(t * .18 + fi / 6.);
    float ring = smoothstep(.02 + .02 * B * INT, 0., abs(r - rr * .85)) * (1. - rr);
    col += pal(fi * .17 + t * .02) * ring * (.7 + 1.4 * B * INT);
  }
  col += C2 * (.05 + .25 * B * INT) / (r * 6. + .35);
  gl_FragColor = vec4(col, 1.);
}`,
  Radial: `void main(){
  vec2 p = (gl_FragCoord.xy - .5 * R) / R.y; float t = T * SPD * .2;
  float r = length(p), a = atan(p.y, p.x) / 6.28318 + .5;
  float k = abs(fract(a * 2.) * 2. - 1.);
  float amp = texture2D(F, vec2(k * .85, .5)).r;
  float base = .16 + .015 * B * INT;
  float len = base + amp * INT * .26;
  float bars = step(.5, fract(a * 96.)) ;
  float on = step(base, r) * step(r, len) * bars;
  vec3 col = C3 * .12 + mix(C1, C2, k) * on * (.8 + .5 * B * INT);
  col += C2 * .5 * smoothstep(.012, 0., abs(r - base)) * (.5 + B * INT);
  col += C1 * .2 * exp(-abs(r - len) * 30.) * step(base, r);
  gl_FragColor = vec4(col, 1.);
}`,
  Waves: `void main(){
  vec2 uv = gl_FragCoord.xy / R; vec3 col = mix(C3 * .16, C1 * .28, uv.y);
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float y = .5 + .12 * sin(uv.x * (3. + fi * 1.3) + T * SPD * (.6 + fi * .2) + fi) * (.5 + 1.6 * B * INT) + (fi - 2.) * .06;
    col += mix(C1, C2, fi / 4.) * .014 / (abs(uv.y - y) + .01);
  }
  gl_FragColor = vec4(col, 1.);
}`,
  Milk: `void main(){
  vec2 uv = gl_FragCoord.xy / R; vec2 c = uv - .5; float t = T * SPD;
  float ang = .012 * sin(t * .3) + .01 * (M - .15) * INT;
  float zoom = .99 - .035 * B * INT;
  vec2 q = vec2(c.x * cos(ang) - c.y * sin(ang), c.x * sin(ang) + c.y * cos(ang)) * zoom + .5;
  q += .0045 * vec2(sin(c.y * 9. + t), cos(c.x * 9. + t * 1.1));
  vec3 prev = texture2D(P, q).rgb * .965;
  vec2 d = (uv - .5) * vec2(R.x / R.y, 1.);
  float ring = exp(-pow(length(d) - (.18 + .12 * B * INT), 2.) * 900.);
  vec2 o = .28 * vec2(cos(t * .9), sin(t * 1.3));
  float blob = exp(-dot(d - o, d - o) * (260. - H * 120.));
  vec3 col = prev + pal(t * .1 + length(d)) * (ring * 1.2 + blob * (.6 + H * INT)) * .35;
  gl_FragColor = vec4(min(col, vec3(1.5)), 1.);
}`,
  Plasma: `void main(){
  vec2 uv = (gl_FragCoord.xy - .5 * R) / R.y * 3.; float t = T * SPD;
  float v = sin(uv.x * 1.5 + t) + sin(uv.y * 2. + t * 1.3) + sin((uv.x + uv.y) * 1.2 + t * .7) + sin(length(uv) * (2. + B * 6. * INT) - t * 2.);
  gl_FragColor = vec4(pal(v * .25 + t * .05) * (.35 + INT * (.2 + B * 1.4)), 1.);
}`,
  Tunnel: `void main(){
  vec2 uv = (gl_FragCoord.xy - .5 * R) / R.y; float a = atan(uv.y, uv.x); float r = length(uv); float t = T * SPD;
  float z = .4 / max(r, .02) + t * 1.2 + B * 1.4 * INT;
  float s = sin(a * 6. + z * 2. + M * 3.) * .5 + .5;
  float g = smoothstep(.45, .5, abs(fract(z) - .5));
  vec3 col = pal(z * .08 + a / 6.28318) * (.2 + .9 * s * g + INT * B * 1.1) * smoothstep(0., .2, r);
  gl_FragColor = vec4(col, 1.);
}`,
  Kaleido: `void main(){
  vec2 uv = (gl_FragCoord.xy - .5 * R) / R.y; float t = T * SPD * .25;
  float a = atan(uv.y, uv.x); float r = length(uv); float seg = 6.28318 / 6.;
  a = abs(mod(a, seg) - seg * .5);
  vec2 p = r * vec2(cos(a), sin(a)) * 3.;
  vec3 c = vec3(0.);
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    p = abs(p) - vec2(.9 + .15 * sin(t + fi), .6 + .15 * cos(t * 1.3 + fi));
    p *= mat2(cos(t), -sin(t), sin(t), cos(t));
    float d = abs(length(p) - .5 - .45 * B * INT);
    c += pal(fi * .25 + t * .1 + length(p) * .3) * .02 / (d + .02);
  }
  gl_FragColor = vec4(c * (.4 + .5 * B * INT), 1.);
}`,
  Aurora: `void main(){
  vec2 uv = gl_FragCoord.xy / R; float t = T * SPD * .2; vec3 c = vec3(0.);
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float y = uv.y * 3. - fi * .35 + sin(uv.x * 3. + t + fi * 1.7 + M * 2.) * .35;
    float band = exp(-y * y * 6.) * (.4 + INT * (.2 + 1.5 * B));
    c += pal(uv.x * .5 + fi * .18 + t * .2) * band;
  }
  gl_FragColor = vec4(c + vec3(.02, .03, .06), 1.);
}`,
  Rings: `void main(){
  vec2 uv = (gl_FragCoord.xy - .5 * R) / R.y; float r = length(uv); float t = T * SPD;
  float w = sin(r * 22. - t * 3. - B * 10. * INT) * .5 + .5; w = pow(w, 3.);
  gl_FragColor = vec4(pal(r * 1.5 - t * .1) * w * (.35 + B * 2. * INT) / (.4 + r * 2.), 1.);
}`,
}
const COPY = `precision mediump float; uniform vec2 R; uniform sampler2D P; void main(){ gl_FragColor = texture2D(P, gl_FragCoord.xy / R); }`

const toRgb = (css: string): [number, number, number] => {
  try {
    const c = document.createElement('canvas'); c.width = c.height = 1
    const x = c.getContext('2d')!
    x.fillStyle = css; x.fillRect(0, 0, 1, 1)
    const d = x.getImageData(0, 0, 1, 1).data
    return [d[0] / 255, d[1] / 255, d[2] / 255]
  } catch { return [0.12, 0.84, 0.38] }
}

export class Viz {
  private gl: WebGLRenderingContext
  private progs = new Map<string, WebGLProgram>()
  private fbo: { tex: WebGLTexture; fb: WebGLFramebuffer }[] = []
  private size = [0, 0]
  private cur = 0
  private raf = 0
  private t0 = performance.now()
  opts: VizOpts = defaultViz
  color: [number, number, number] = [0.6, 0.62, 0.68]
  pal: [number, number, number][] = [[0.62, 0.64, 0.7], [0.4, 0.42, 0.48], [0.8, 0.82, 0.86]]
  playing = false
  private cover: WebGLTexture | null = null
  private specTex: WebGLTexture | null = null
  private fakeB = 0

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, preserveDrawingBuffer: false })
    if (!gl) throw new Error('WebGL is not available')
    this.gl = gl
    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  }

  setTint(css: string) { this.color = toRgb(css) }

  setCover(url: string) {
    const im = new Image()
    im.crossOrigin = 'anonymous'
    im.onload = () => {
      try {
        const gl = this.gl
        const c = document.createElement('canvas'); c.width = c.height = 256
        const x = c.getContext('2d')!
        const s = Math.min(im.naturalWidth, im.naturalHeight)
        x.drawImage(im, (im.naturalWidth - s) / 2, (im.naturalHeight - s) / 2, s, s, 0, 0, 256, 256)
        const tex = this.cover ?? gl.createTexture()!
        gl.bindTexture(gl.TEXTURE_2D, tex)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c)
        gl.generateMipmap(gl.TEXTURE_2D)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT)
        this.cover = tex
      } catch { this.cover = null }
    }
    im.src = url
  }

  private setSpectrum(bands: Uint8Array) {
    const gl = this.gl
    if (!this.specTex) {
      this.specTex = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, this.specTex)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.bindTexture(gl.TEXTURE_2D, this.specTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, 64, 1, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, bands)
  }
  setPalette(p: [number, number, number][]) { if (p.length >= 3) { this.pal = p.slice(0, 3); this.color = p[0] } }

  private prog(name: string, frag: string) {
    let p = this.progs.get(name)
    if (p) return p
    const gl = this.gl
    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader error'); return s }
    p = gl.createProgram()!
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, frag)); gl.linkProgram(p)
    this.progs.set(name, p)
    return p
  }

  private resize() {
    const gl = this.gl
    const dpr = Math.min(devicePixelRatio || 1, 1.5)
    const w = Math.max(2, Math.round(this.canvas.clientWidth * dpr * 0.75)), h = Math.max(2, Math.round(this.canvas.clientHeight * dpr * 0.75))
    if (w === this.size[0] && h === this.size[1]) return
    this.size = [w, h]
    this.canvas.width = w; this.canvas.height = h
    this.fbo.forEach((f) => { gl.deleteTexture(f.tex); gl.deleteFramebuffer(f.fb) })
    this.fbo = [0, 1].map(() => {
      const tex = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      const fb = gl.createFramebuffer()!
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
      gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT)
      return { tex, fb }
    })
  }

  private draw(p: WebGLProgram, target: WebGLFramebuffer | null, from: WebGLTexture | null, u: Record<string, number | number[]>) {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, target)
    gl.viewport(0, 0, this.size[0], this.size[1])
    gl.useProgram(p)
    const loc = gl.getAttribLocation(p, 'p')
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
    for (const [k, v] of Object.entries(u)) {
      const l = gl.getUniformLocation(p, k)
      if (l == null) continue
      if (typeof v === 'number') gl.uniform1f(l, v)
      else if (v.length === 2) gl.uniform2f(l, v[0], v[1])
      else gl.uniform3f(l, v[0], v[1], v[2])
    }
    if (from) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, from); const l = gl.getUniformLocation(p, 'P'); if (l) gl.uniform1i(l, 0) }
    const fl = gl.getUniformLocation(p, 'F')
    if (fl && this.specTex) { gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.specTex); gl.uniform1i(fl, 2); gl.activeTexture(gl.TEXTURE0) }
    const kl = gl.getUniformLocation(p, 'K')
    if (kl && this.cover) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.cover); gl.uniform1i(kl, 1); gl.activeTexture(gl.TEXTURE0) }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  start() {
    let lastDraw = 0
    const frame = () => {
      this.raf = requestAnimationFrame(frame)
      const nowMs = performance.now()
      if (document.hidden || nowMs - lastDraw < 20) return
      lastDraw = nowMs
      this.resize()
      const o = this.opts
      const t = (performance.now() - this.t0) / 1000
      let b = 0, m = 0, h = 0
      if (o.reactive) {
        const l = this.playing ? levels() : null
        if (l) {
          b = l.b * 0.8 + l.beat * 1.1; m = l.m * 1.1; h = l.h * 1.3
          this.setSpectrum(l.spec)
        }
        else if (this.playing) {
          this.fakeB = Math.max(this.fakeB * 0.92, Math.pow(Math.max(0, Math.sin(t * 7.2)), 8) * 0.85)
          b = this.fakeB; m = 0.25 + 0.15 * Math.sin(t * 1.7); h = 0.2 + 0.15 * Math.sin(t * 3.1)
        }
      } else { b = 0.25; m = 0.2; h = 0.2 }
      const u = { R: this.size, T: t, B: Math.min(b, 1.5), M: Math.min(m, 1.4), H: Math.min(h, 1.4), SPD: o.speed, INT: o.intensity, MODE: o.color === 'cover' ? 0 : o.color === 'rainbow' ? 1 : 2, C: this.color, C1: this.pal[0], C2: this.pal[1], C3: this.pal[2] }
      const next = this.cur ^ 1
      const gl = this.gl
      try {
        const name: Preset = o.preset === 'Cover' && !this.cover ? 'Flow' : o.preset
        this.draw(this.prog(name, HEAD + BODY[name]), this.fbo[next].fb, this.fbo[this.cur].tex, u)
        this.draw(this.prog('copy', COPY), null, this.fbo[next].tex, { R: this.size })
      } catch (e) { cancelAnimationFrame(this.raf); console.warn('visualizer:', e) }
      this.cur = next
      void gl
    }
    frame()
  }

  stop() {
    cancelAnimationFrame(this.raf)
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}

export async function palette(url: string, fallback: [number, number, number]): Promise<[number, number, number][]> {
  const shade = (k: number): [number, number, number] => [Math.min(1, fallback[0] * k), Math.min(1, fallback[1] * k), Math.min(1, fallback[2] * k)]
  const fb: [number, number, number][] = [shade(1.1), shade(0.7), shade(1.4)]
  return new Promise((res) => {
    const im = new Image()
    im.crossOrigin = 'anonymous'
    im.onload = () => {
      try {
        const c = document.createElement('canvas'); c.width = c.height = 24
        const x = c.getContext('2d')!
        x.drawImage(im, 0, 0, 24, 24)
        const d = x.getImageData(0, 0, 24, 24).data
        const buckets = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }))
        for (let i = 0; i < d.length; i += 4) {
          const [r, g, b] = [d[i], d[i + 1], d[i + 2]]
          const mx = Math.max(r, g, b), mn = Math.min(r, g, b)
          const sat = mx ? (mx - mn) / mx : 0
          if (mx < 40) continue
          let h = 0
          if (mx !== mn) h = mx === r ? ((g - b) / (mx - mn) + 6) % 6 : mx === g ? (b - r) / (mx - mn) + 2 : (r - g) / (mx - mn) + 4
          const k = Math.min(11, Math.floor((h / 6) * 12))
          const w = 0.15 + sat * sat * 3 + mx / 800
          const bk = buckets[k]
          bk.w += w; bk.r += r * w; bk.g += g * w; bk.b += b * w
        }
        const top = buckets.filter((b) => b.w > 0).sort((a, b) => b.w - a.w).slice(0, 3).map((b) => [b.r / b.w / 255, b.g / b.w / 255, b.b / b.w / 255] as [number, number, number])

        const sh = (c: [number, number, number], k: number): [number, number, number] => [Math.min(1, c[0] * k), Math.min(1, c[1] * k), Math.min(1, c[2] * k)]
        if (top.length === 0) return res(fb)
        while (top.length < 3) top.push(sh(top[0], top.length === 1 ? 0.55 : 1.35))
        res(top)
      } catch { res(fb) }
    }
    im.onerror = () => res(fb)
    im.src = url
  })
}
