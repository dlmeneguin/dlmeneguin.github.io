/**
 * Single-Scrollbar Pure Vanilla WebGL2 Text-to-Particles Morph Engine
 * - Uses ONLY the browser's native page scrollbar (zero fixed stage, zero nested scrollbars).
 * - Sections flow naturally below the 64px navbar; .morph-spacer corridors between sections
 *   trigger a silky 14,500-particle dissolve -> dynamic 3D center dance -> pixel-exact rematerialize.
 * - Zero external dependencies, 1 GPU draw call, 0% idle CPU/GPU when settled or hidden.
 */
(() => {
  'use strict';

  const SECTION_SELECTOR = '.morph-section';
  const NAV_HEIGHT = 64;
  const REST_PAD = 28;       // Tiny resting margin (px) so particles trigger almost immediately
  const SMOOTHING = 0.11;    // Silky scroll damping
  const SETTLE_PX = 0.6;

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const canvas = document.getElementById('particle-canvas');
  const sections = Array.from(document.querySelectorAll(SECTION_SELECTOR));

  if (!canvas || sections.length < 2) return;

  const offCanvas = document.createElement('canvas');
  const offCtx = offCanvas.getContext('2d', { willReadFrequently: true });

  // WebGL2 state (with automatic Canvas 2D fallback)
  let gl = null;
  let ctx2d = null;
  let program = null;
  let uniforms = null;
  let sectionBuffers = [];
  let randBuffer = null;
  let boundPairKey = '';
  let cpuClouds = [];

  // Measured single-page document geometry
  let sectionGeom = [];  // [{ top, height, bottom, baseY }]
  let transitions = [];  // [{ fromIdx, toIdx, tStart, tEnd }]

  let enabled = false;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let particleCount = 14500;

  let smoothScrollY = 0;
  let activeSectionIndex = 0;
  let lastCanvasVisible = false;
  let rafId = 0;
  let startTime = performance.now();
  let resizeTimer = 0;

  // Active manual transition corridor & direct cinematic morph state
  let activeCorridor = null; // { fromIdx, toIdx, t } when paused/scrolling mid-particles
  let navMorph = null;       // { fromIdx, toIdx, startT, lastT, startMs, duration, startY, targetY, lastSetY }

  const mouse = { x: -9999, y: -9999, smX: -9999, smY: -9999, active: 0 };

  // =========================================================
  // GLSL SHADERS (WebGL2 — 14,500 luminous 3D particles in 1 draw call)
  // =========================================================
  const VERT_SRC = `#version 300 es
  precision highp float;

  layout(location = 0) in vec2 aSrcPos;
  layout(location = 1) in vec3 aSrcCol;
  layout(location = 2) in vec2 aDstPos;
  layout(location = 3) in vec3 aDstCol;
  layout(location = 4) in vec4 aRand; // x: seed, y: orbitalBand, z: grainDelay, w: phase

  uniform vec2 uRes;
  uniform float uT;
  uniform float uTime;
  uniform float uDir;
  uniform float uDpr;
  uniform float uSrcOffsetY;
  uniform float uDstOffsetY;
  uniform float uNavH;
  uniform vec2 uMouse;
  uniform float uMouseActive;

  out vec3 vColor;
  out float vAlpha;
  out float vEnergy;

  float smoother(float x) {
    return x * x * x * (x * (x * 6.0 - 15.0) + 10.0);
  }

  void main() {
    vec2 srcPos = vec2(aSrcPos.x, aSrcPos.y - uSrcOffsetY);
    vec2 dstPos = vec2(aDstPos.x, aDstPos.y - uDstOffsetY);

    // Keep 100% of particles pixel-locked on source glyphs for t <= 0.04 and on target glyphs
    // for t >= 0.96 so DOM crossfade finishes cleanly BEFORE any particle moves (0px separation!)
    float tMove = clamp((uT - 0.04) / 0.92, 0.0, 1.0);
    float wave = clamp((srcPos.x / max(1.0, uRes.x)) * 0.5 + (srcPos.y / max(1.0, uRes.y)) * 0.5, 0.0, 1.0);
    float delay = (wave * 0.52 + aRand.z * 0.48) * 0.18;
    float u = clamp((tMove - delay) / 0.82, 0.0, 1.0);
    float ease = smoother(u);

    // Broad lingering bell so particles gather and dance unhurriedly in the center
    float s = sin(3.14159265 * u);
    float gather = smoothstep(0.0, 0.84, s) * (0.74 + 0.26 * s);

    // Center of visible area below navbar
    vec2 center = vec2(uRes.x * 0.5, uNavH + (uRes.y - uNavH) * 0.5);
    float minDim = min(uRes.x, uRes.y - uNavH);

    // ---------------------------------------------------------
    // Dynamic 3D Center Vortex & Fluid Dance (NOT a rigid 360)
    // ---------------------------------------------------------
    float rNorm = mix(0.04, 0.37, pow(aRand.y, 0.76));
    float baseAngle = aRand.w * 6.2831853;

    float scrollSwirl = (u - 0.5) * (2.6 + (1.0 - rNorm) * 2.2) * uDir;
    float liveSwirl   = uTime * (0.48 + (1.0 - rNorm) * 0.72) * (aRand.x > 0.18 ? uDir : -0.65 * uDir);
    float theta = baseAngle + scrollSwirl + liveSwirl;

    float w1 = sin(theta * 2.0 + uTime * 1.15 + aRand.x * 6.2831);
    float w2 = cos(theta * 3.0 - uTime * 0.82 + aRand.y * 6.2831);
    float rad = rNorm * minDim * (1.0 + 0.24 * w1 + 0.13 * w2);

    float planeSign = aRand.x > 0.5 ? 1.0 : -1.0;
    float x3 = cos(theta) * rad * 1.22;
    float y3 = sin(theta) * rad * 0.68;
    float z3 = (sin(theta * 1.5 + aRand.w * 6.2831 + uTime * 0.75) * 0.78 + cos(theta * 0.8) * 0.28 * planeSign) * rad;

    float tiltX = (0.48 * sin(u * 3.14159 + uTime * 0.32)) * planeSign;
    float ct = cos(tiltX);
    float st = sin(tiltX);
    float ry3 = y3 * ct - z3 * st;
    float rz3 = y3 * st + z3 * ct;

    float curlX = sin(ry3 * 0.013 + uTime * 1.25 + aRand.x * 11.0) * 28.0
                + cos(rz3 * 0.011 - uTime * 0.9 + aRand.w * 7.0) * 16.0;
    float curlY = cos(x3  * 0.013 - uTime * 1.10 + aRand.y * 11.0) * 28.0
                + sin(rz3 * 0.012 + uTime * 0.8 + aRand.x * 5.0) * 16.0;

    float persp = clamp(760.0 / (760.0 - rz3), 0.50, 1.85);
    vec2 dancePos = center + vec2(x3 + curlX, ry3 + curlY) * persp;

    vec2 anchorPos = mix(srcPos, dstPos, ease);
    float crumble = s * (1.0 - gather * 0.55);
    vec2 crumbleOffset = vec2(
      cos(aRand.w * 6.2831 + u * 4.2),
      sin(aRand.x * 6.2831 - u * 3.8)
    ) * crumble * (14.0 + aRand.y * 22.0);

    vec2 pos = mix(anchorPos + crumbleOffset, dancePos, gather * 0.94);

    // Soft organic fluid-eddy cursor interaction (Lamb-Oseen profile: zero vacuum hole at center!)
    if (uMouseActive > 0.01 && gather > 0.12) {
      vec2 toMouse = pos - uMouse;
      float mDist = length(toMouse);
      float mRadius = 120.0;
      if (mDist < mRadius * 2.2 && mDist > 0.5) {
        float normD = mDist / mRadius;
        float eddy = normD * exp(-normD * normD * 1.65);
        float grain = 0.6 + 0.8 * aRand.x;
        float strength = eddy * gather * uMouseActive * grain;
        vec2 dir = toMouse / mDist;
        vec2 tangent = vec2(-dir.y, dir.x);
        // Subtle feathered tangential swirl + gentle radial ripple
        pos += (tangent * 34.0 + dir * 8.0) * strength;
      }
    }

    vec2 clip = (pos / uRes) * 2.0 - 1.0;
    clip.y = -clip.y;
    gl_Position = vec4(clip, 0.0, 1.0);

    // Color morph + luminous cobalt/ice shimmer in the swirling vortex
    vec3 baseCol = mix(aSrcCol, aDstCol, ease);
    vec3 cobaltGlow = vec3(0.255, 0.412, 1.0);
    vec3 iceGlow    = vec3(0.68, 0.80, 1.0);

    float twinkle = 0.5 + 0.5 * sin(uTime * (2.6 + aRand.x * 3.8) + aRand.w * 12.0);
    float energy = gather * (0.45 + 0.55 * twinkle);

    vec3 swirlCol = aRand.x > 0.48
      ? mix(baseCol, cobaltGlow, gather * 0.52)
      : mix(baseCol, iceGlow, gather * 0.28);

    vColor = mix(baseCol, swirlCol, gather);
    vEnergy = energy;

    float baseSize = mix(1.85, 2.55, aRand.x);
    float depthSize = mix(1.0, persp * (0.85 + 0.45 * twinkle), gather);
    gl_PointSize = clamp(baseSize * depthSize * uDpr, 1.4, 7.5);

    // Clean viewport mask at rest so offscreen particles never overlap the navbar
    float topMask = mix(smoothstep(uNavH - 4.0, uNavH + 6.0, pos.y), 1.0, smoothstep(0.05, 0.35, gather));
    float botMask = mix(smoothstep(uRes.y + 8.0, uRes.y - 4.0, pos.y), 1.0, smoothstep(0.05, 0.35, gather));
    float depthFade = mix(1.0, clamp(0.42 + 0.58 * persp, 0.32, 1.0), gather);
    vAlpha = topMask * botMask * depthFade * mix(0.95, 0.78 + 0.22 * twinkle, gather);
  }
  `;

  const FRAG_SRC = `#version 300 es
  precision highp float;

  in vec3 vColor;
  in float vAlpha;
  in float vEnergy;

  out vec4 fragColor;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float d2 = dot(uv, uv);
    if (d2 > 0.25) discard;

    float d = sqrt(d2);
    float core = smoothstep(0.5, 0.08, d);
    float glow = exp(-d2 * 14.0);
    float shape = core * 0.68 + glow * 0.52;

    vec3 col = mix(vColor, vec3(0.92, 0.96, 1.0), glow * vEnergy * 0.42);
    float alpha = clamp(vAlpha * shape, 0.0, 1.0);
    fragColor = vec4(col, alpha);
  }
  `;

  function hash01(n) {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
    return x - Math.floor(x);
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function easeInOutSine(t) {
    return 0.5 - 0.5 * Math.cos(Math.PI * t);
  }

  function applyTextTransform(str, transform) {
    if (transform === 'uppercase') return str.toUpperCase();
    if (transform === 'lowercase') return str.toLowerCase();
    if (transform === 'capitalize') return str.replace(/\b\w/g, (c) => c.toUpperCase());
    return str;
  }

  function compileShader(context, type, src) {
    const sh = context.createShader(type);
    context.shaderSource(sh, src);
    context.compileShader(sh);
    if (!context.getShaderParameter(sh, context.COMPILE_STATUS)) {
      console.error('Particle shader error:', context.getShaderInfoLog(sh));
      context.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function initRenderer() {
    const webgl2 = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      powerPreference: 'high-performance'
    });

    if (webgl2) {
      const vs = compileShader(webgl2, webgl2.VERTEX_SHADER, VERT_SRC);
      const fs = compileShader(webgl2, webgl2.FRAGMENT_SHADER, FRAG_SRC);
      if (vs && fs) {
        const prog = webgl2.createProgram();
        webgl2.attachShader(prog, vs);
        webgl2.attachShader(prog, fs);
        webgl2.linkProgram(prog);
        webgl2.deleteShader(vs);
        webgl2.deleteShader(fs);

        if (webgl2.getProgramParameter(prog, webgl2.LINK_STATUS)) {
          gl = webgl2;
          program = prog;
          uniforms = {
            uRes: gl.getUniformLocation(prog, 'uRes'),
            uT: gl.getUniformLocation(prog, 'uT'),
            uTime: gl.getUniformLocation(prog, 'uTime'),
            uDir: gl.getUniformLocation(prog, 'uDir'),
            uDpr: gl.getUniformLocation(prog, 'uDpr'),
            uSrcOffsetY: gl.getUniformLocation(prog, 'uSrcOffsetY'),
            uDstOffsetY: gl.getUniformLocation(prog, 'uDstOffsetY'),
            uNavH: gl.getUniformLocation(prog, 'uNavH'),
            uMouse: gl.getUniformLocation(prog, 'uMouse'),
            uMouseActive: gl.getUniformLocation(prog, 'uMouseActive')
          };
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          gl.useProgram(prog);
          for (let loc = 0; loc <= 4; loc++) {
            gl.enableVertexAttribArray(loc);
          }
          return true;
        }
      }
    }

    ctx2d = canvas.getContext('2d', { alpha: true });
    return Boolean(ctx2d);
  }

  function disposeGpuBuffers() {
    if (!gl) return;
    sectionBuffers.forEach((b) => gl.deleteBuffer(b));
    sectionBuffers = [];
    boundPairKey = '';
    if (randBuffer) {
      gl.deleteBuffer(randBuffer);
      randBuffer = null;
    }
  }

  function clearSectionStyles() {
    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      sec.style.opacity = '';
      sec.style.visibility = '';
      sec.style.transform = '';
      sec.style.pointerEvents = '';
    }
  }

  /**
   * Measures canonical document coordinates of every section and the exact
   * scroll corridors between them (with ZERO transform interference).
   */
  function measureGeometry() {
    clearSectionStyles();
    const scrollY = window.scrollY;

    sectionGeom = sections.map((sec) => {
      const rect = sec.getBoundingClientRect();
      const top = rect.top + scrollY;
      const secH = rect.height;
      const bottom = top + secH;
      const baseY = Math.max(0, top - NAV_HEIGHT);
      return { top, height: secH, bottom, baseY };
    });

    transitions = [];
    for (let k = 0; k < sections.length - 1; k++) {
      const a = sectionGeom[k];
      const b = sectionGeom[k + 1];
      // Start dissolving right when the bottom of section A reaches the bottom of the viewport
      const rawStart = Math.max(a.baseY, a.bottom - height);
      // Finish materializing right when the top of section B sits cleanly below the navbar
      const rawEnd = b.baseY;

      const span = Math.max(120, rawEnd - rawStart);
      const pad = Math.min(REST_PAD, span * 0.08);
      transitions.push({
        fromIdx: k,
        toIdx: k + 1,
        tStart: rawStart + pad,
        tEnd: rawEnd - pad
      });
    }
  }

  /**
   * Captures every visible text glyph of section `sectionIdx` in coordinates
   * relative to `baseY = secTop - NAV_HEIGHT` (so screenY = y - (scrollY - baseY)).
   */
  function captureTextCloud(sectionEl, sectionIdx) {
    const geom = sectionGeom[sectionIdx];
    const scrollY = window.scrollY;
    const baseY = geom.baseY;

    const sampleScale = width < 900 ? 0.65 : 0.75;
    const captureHeight = Math.max(height, Math.ceil(geom.height + NAV_HEIGHT + 24));
    const cw = Math.max(200, Math.round(width * sampleScale));
    const ch = Math.max(200, Math.round(captureHeight * sampleScale));

    if (offCanvas.width !== cw || offCanvas.height !== ch) {
      offCanvas.width = cw;
      offCanvas.height = ch;
    }

    offCtx.setTransform(sampleScale, 0, 0, sampleScale, 0, 0);
    offCtx.clearRect(0, 0, width, captureHeight);

    // 1. Subtle cobalt accent rule in Hero
    const accentRule = sectionEl.querySelector('.hero-accent-rule');
    if (accentRule) {
      const r = accentRule.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        const y = (r.top + scrollY) - baseY;
        offCtx.fillStyle = '#4169ff';
        offCtx.fillRect(r.left, y, r.width, Math.max(2, r.height));
      }
    }

    // 2. Every visible text node measured word-by-word via Range
    const walker = document.createTreeWalker(sectionEl, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let textNode;

    while ((textNode = walker.nextNode())) {
      const rawText = textNode.nodeValue;
      if (!rawText || !rawText.trim()) continue;
      const parent = textNode.parentElement;
      if (!parent) continue;
      if (parent.closest('.success-box:not(.show)')) continue;

      const cs = getComputedStyle(parent);
      if (cs.display === 'none') continue;

      offCtx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      offCtx.fillStyle = cs.color;
      offCtx.textBaseline = 'middle';
      if ('letterSpacing' in offCtx) {
        offCtx.letterSpacing = (cs.letterSpacing && cs.letterSpacing !== 'normal') ? cs.letterSpacing : '0px';
      }

      const wordRe = /\S+/g;
      let match;
      while ((match = wordRe.exec(rawText)) !== null) {
        range.setStart(textNode, match.index);
        range.setEnd(textNode, match.index + match[0].length);
        const rect = range.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;

        const yMid = (rect.top + scrollY) - baseY + rect.height * 0.5;
        if (yMid < -20 || yMid > captureHeight + 20) continue;

        const word = applyTextTransform(match[0], cs.textTransform);
        offCtx.fillText(word, rect.left, yMid);
      }
    }

    // 3. Input / textarea values & placeholders
    const fields = sectionEl.querySelectorAll('input, textarea');
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      const val = f.value || f.getAttribute('placeholder') || '';
      if (!val) continue;
      const rect = f.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;

      const cs = getComputedStyle(f);
      const padL = parseFloat(cs.paddingLeft) || 16;
      const padT = parseFloat(cs.paddingTop) || 12;
      const fontSize = parseFloat(cs.fontSize) || 14;
      const topRel = (rect.top + scrollY) - baseY;
      const yMid = f.tagName === 'INPUT'
        ? topRel + rect.height * 0.5
        : topRel + padT + fontSize * 0.6;
      if (yMid < -20 || yMid > captureHeight + 20) continue;

      offCtx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      offCtx.fillStyle = f.value ? cs.color : 'rgba(136,136,146,0.75)';
      offCtx.textBaseline = 'middle';
      if ('letterSpacing' in offCtx) offCtx.letterSpacing = '0px';
      offCtx.fillText(val, rect.left + padL, yMid, Math.max(20, rect.width - padL * 2));
    }

    // 4. Sample opaque text glyph pixels
    const imgData = offCtx.getImageData(0, 0, cw, ch).data;
    const rawPts = [];

    for (let py = 0; py < ch; py++) {
      const rowOffset = py * cw * 4;
      for (let px = 0; px < cw; px++) {
        const idx = rowOffset + px * 4;
        const a = imgData[idx + 3];
        if (a < 58) continue;
        rawPts.push({
          x: px / sampleScale,
          y: py / sampleScale,
          r: imgData[idx] / 255,
          g: imgData[idx + 1] / 255,
          b: imgData[idx + 2] / 255
        });
      }
    }

    if (rawPts.length === 0) {
      for (let i = 0; i < particleCount; i++) {
        rawPts.push({
          x: width * (0.25 + 0.5 * hash01(i + sectionIdx * 31)),
          y: height * (0.25 + 0.5 * hash01(i * 3 + sectionIdx * 17)),
          r: 0.93,
          g: 0.93,
          b: 0.93
        });
      }
    }

    // 5. Stratified resample to exact particleCount
    const sampled = new Array(particleCount);
    const total = rawPts.length;

    if (total >= particleCount) {
      const step = total / particleCount;
      for (let i = 0; i < particleCount; i++) {
        const pick = Math.min(total - 1, Math.floor((i + 0.5) * step));
        sampled[i] = rawPts[pick];
      }
    } else {
      for (let i = 0; i < particleCount; i++) {
        const src = rawPts[i % total];
        const j = i >= total ? 1.3 : 0.0;
        sampled[i] = {
          x: src.x + (hash01(i * 11 + sectionIdx) - 0.5) * j,
          y: src.y + (hash01(i * 17 + sectionIdx) - 0.5) * j,
          r: src.r,
          g: src.g,
          b: src.b
        };
      }
    }

    // 6. Sort into organic spiral-ribbon order for cohesive flow between ANY pair
    const cx = width * 0.5;
    const cy = NAV_HEIGHT + (height - NAV_HEIGHT) * 0.5;
    for (let i = 0; i < sampled.length; i++) {
      const p = sampled[i];
      const dx = p.x - cx;
      const dy = p.y - cy;
      const angle = Math.atan2(dy, dx);
      const dist = Math.hypot(dx, dy);
      p.key = angle * 1.15 + dist * 0.0032 + (hash01(i * 7.3 + sectionIdx * 13.1) - 0.5) * 0.45;
    }
    sampled.sort((a, b) => a.key - b.key);

    return sampled;
  }

  function buildGpuBuffers(clouds) {
    disposeGpuBuffers();
    if (!gl) {
      cpuClouds = clouds;
      return;
    }

    for (let s = 0; s < clouds.length; s++) {
      const cloud = clouds[s];
      const data = new Float32Array(particleCount * 5);
      for (let i = 0; i < particleCount; i++) {
        const p = cloud[i];
        const o = i * 5;
        data[o + 0] = p.x;
        data[o + 1] = p.y;
        data[o + 2] = p.r;
        data[o + 3] = p.g;
        data[o + 4] = p.b;
      }
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      sectionBuffers.push(buf);
    }

    const randData = new Float32Array(particleCount * 4);
    for (let i = 0; i < particleCount; i++) {
      const o = i * 4;
      randData[o + 0] = hash01(i * 19.31 + 7.13);
      randData[o + 1] = hash01(i * 41.73 + 29.53);
      randData[o + 2] = hash01(i * 53.17 + 11.41);
      randData[o + 3] = hash01(i * 67.19 + 97.31);
    }
    randBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, randBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, randData, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  function rebuildAll() {
    width = window.innerWidth;
    height = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (gl) {
      particleCount = width < 900 ? 8500 : 14500;
    } else {
      particleCount = width < 900 ? 1800 : 3200;
    }

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    if (gl) {
      gl.viewport(0, 0, canvas.width, canvas.height);
    } else if (ctx2d) {
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    measureGeometry();
    const clouds = sections.map((sec, idx) => captureTextCloud(sec, idx));
    buildGpuBuffers(clouds);
  }

  function notifyActiveSection(idx) {
    if (idx === activeSectionIndex) return;
    activeSectionIndex = idx;
    window.dispatchEvent(new CustomEvent('portfolio:stage-change', {
      detail: { index: idx, id: sections[idx].id }
    }));
  }

  function hideCanvas() {
    if (!lastCanvasVisible) return;
    if (gl) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    } else if (ctx2d) {
      ctx2d.clearRect(0, 0, width, height);
    }
    canvas.style.opacity = '0';
    lastCanvasVisible = false;
  }

  function drawWebGL(fromIdx, toIdx, t, elapsed, pairDir, srcOffsetY, dstOffsetY) {
    const srcBuf = sectionBuffers[fromIdx];
    const dstBuf = sectionBuffers[toIdx];
    if (!gl || !program || !srcBuf || !dstBuf || !randBuffer) return;

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(program);

    const pairKey = `${fromIdx}:${toIdx}`;
    if (pairKey !== boundPairKey) {
      const stride5 = 5 * 4;
      gl.bindBuffer(gl.ARRAY_BUFFER, srcBuf);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride5, 0);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride5, 8);

      gl.bindBuffer(gl.ARRAY_BUFFER, dstBuf);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride5, 0);
      gl.vertexAttribPointer(3, 3, gl.FLOAT, false, stride5, 8);

      gl.bindBuffer(gl.ARRAY_BUFFER, randBuffer);
      gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 16, 0);
      boundPairKey = pairKey;
    }

    gl.uniform2f(uniforms.uRes, width, height);
    gl.uniform1f(uniforms.uT, t);
    gl.uniform1f(uniforms.uTime, elapsed);
    gl.uniform1f(uniforms.uDir, pairDir);
    gl.uniform1f(uniforms.uDpr, dpr);
    gl.uniform1f(uniforms.uSrcOffsetY, srcOffsetY);
    gl.uniform1f(uniforms.uDstOffsetY, dstOffsetY);
    gl.uniform1f(uniforms.uNavH, NAV_HEIGHT);
    gl.uniform2f(uniforms.uMouse, mouse.smX, mouse.smY);
    gl.uniform1f(uniforms.uMouseActive, mouse.active);

    gl.drawArrays(gl.POINTS, 0, particleCount);
  }

  function drawCanvas2D(fromIdx, toIdx, t, elapsed, pairDir, srcOffsetY, dstOffsetY) {
    if (!ctx2d || !cpuClouds[fromIdx] || !cpuClouds[toIdx]) return;
    const src = cpuClouds[fromIdx];
    const dst = cpuClouds[toIdx];

    ctx2d.clearRect(0, 0, width, height);
    const cx = width * 0.5;
    const cy = NAV_HEIGHT + (height - NAV_HEIGHT) * 0.5;
    const minDim = Math.min(width, height - NAV_HEIGHT);

    for (let i = 0; i < particleCount; i++) {
      const a = src[i];
      const b = dst[i];
      const seed = hash01(i * 19.31 + 7.13);
      const band = hash01(i * 41.73 + 29.53);
      const phase = hash01(i * 67.19 + 97.31);
      const tMove = clamp((t - 0.04) / 0.92, 0, 1);
      const u = clamp((tMove - seed * 0.18) / 0.82, 0, 1);
      const ease = u * u * (3 - 2 * u);
      const s = Math.sin(Math.PI * u);
      const gather = Math.min(1, s * 1.25) * (0.75 + 0.25 * s);

      const theta = phase * Math.PI * 2 + (u - 0.5) * (2.6 + (1 - band) * 2.0) * pairDir + elapsed * (0.5 + (1 - band) * 0.65) * pairDir;
      const rad = (0.05 + 0.34 * Math.pow(band, 0.78)) * minDim * (1 + 0.2 * Math.sin(theta * 2 + elapsed));
      const dx = cx + Math.cos(theta) * rad * 1.18;
      const dy = cy + Math.sin(theta) * rad * 0.68;

      const ay0 = a.y - srcOffsetY;
      const by0 = b.y - dstOffsetY;
      const ax = a.x + (b.x - a.x) * ease;
      const ay = ay0 + (by0 - ay0) * ease;
      const px = ax + (dx - ax) * gather * 0.94;
      const py = ay + (dy - ay) * gather * 0.94;

      if ((py < NAV_HEIGHT || py > height) && gather < 0.2) continue;
      const r = ((a.r + (b.r - a.r) * ease) * 255) | 0;
      const g = ((a.g + (b.g - a.g) * ease) * 255) | 0;
      const bl = ((a.b + (b.b - a.b) * ease) * 255) | 0;
      ctx2d.fillStyle = `rgba(${r},${g},${bl},0.88)`;
      ctx2d.fillRect(px, py, 2, 2);
    }
  }

  /**
   * Renders an active particle transition between (fromIdx, toIdx) at unified progress t in (0, 1).
   * Guaranteed overlap crossfade: particles reach opacity 1.0 BEFORE DOM fades out, and
   * incoming DOM reaches opacity 1.0 BEFORE particles fade out — zero blank frames or blink!
   */
  function renderActiveMorph(fromIdx, toIdx, t, srcScrollAnchor, dstScrollAnchor, nowMs) {
    notifyActiveSection(t < 0.5 ? fromIdx : toIdx);

    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      if (i === fromIdx) {
        // Particles hit 1.0 at t=0.018 while locked on letters; DOM fades cleanly to 0 by t=0.044 BEFORE particles move!
        const fadeOut = clamp(1 - easeOutCubic(clamp((t - 0.018) / 0.026, 0, 1)), 0, 1);
        if (fadeOut > 0.005) {
          sec.style.opacity = fadeOut.toFixed(3);
          sec.style.visibility = 'visible';
          sec.style.pointerEvents = 'none';
        } else {
          sec.style.opacity = '0';
          sec.style.visibility = 'hidden';
          sec.style.pointerEvents = 'none';
        }
      } else if (i === toIdx) {
        // 100% of particles lock onto target letters by t=0.96; DOM fades cleanly to 1.0 across [0.956, 0.984] before particles hide!
        const fadeIn = clamp(easeOutCubic(clamp((t - 0.956) / 0.028, 0, 1)), 0, 1);
        if (fadeIn > 0.005) {
          sec.style.opacity = fadeIn.toFixed(3);
          sec.style.visibility = 'visible';
          sec.style.pointerEvents = 'none';
        } else {
          sec.style.opacity = '0';
          sec.style.visibility = 'hidden';
          sec.style.pointerEvents = 'none';
        }
      } else {
        sec.style.opacity = '0';
        sec.style.visibility = 'hidden';
        sec.style.pointerEvents = 'none';
      }
    }

    // Particles reach 1.0 by t=0.018 and stay 1.0 until t=0.982 -> zero blink AND zero moving-DOM mismatch!
    const canvasAlpha = Math.min(1, t / 0.018, (1 - t) / 0.018);
    canvas.style.opacity = canvasAlpha.toFixed(3);
    lastCanvasVisible = true;

    mouse.smX += (mouse.x - mouse.smX) * 0.12;
    mouse.smY += (mouse.y - mouse.smY) * 0.12;
    mouse.active *= 0.968;

    const elapsed = (nowMs - startTime) * 0.001;
    const pairDir = (fromIdx + toIdx) % 2 === 1 ? (toIdx > fromIdx ? 1.0 : -1.0) : (fromIdx % 2 === 0 ? 1.0 : -1.0);
    const srcOffsetY = srcScrollAnchor - sectionGeom[fromIdx].baseY;
    const dstOffsetY = dstScrollAnchor - sectionGeom[toIdx].baseY;

    if (gl && program) {
      drawWebGL(fromIdx, toIdx, t, elapsed, pairDir, srcOffsetY, dstOffsetY);
    } else {
      drawCanvas2D(fromIdx, toIdx, t, elapsed, pairDir, srcOffsetY, dstOffsetY);
    }
  }

  /**
   * Evaluates current smoothScrollY against the natural page transition corridors.
   * Returns true if currently mid-transition so the particle dance keeps breathing live!
   */
  function renderManualScroll(scrollY, nowMs) {
    const liveY = window.scrollY;

    for (let k = 0; k < transitions.length; k++) {
      const tr = transitions[k];
      if (scrollY > tr.tStart && scrollY < tr.tEnd) {
        const span = Math.max(1, tr.tEnd - tr.tStart);
        const t = clamp((scrollY - tr.tStart) / span, 0, 1);
        activeCorridor = { fromIdx: tr.fromIdx, toIdx: tr.toIdx, t };

        // Strictly monotonic t + live window.scrollY tracking -> zero backward jump, zero blink!
        renderActiveMorph(tr.fromIdx, tr.toIdx, t, liveY, liveY, nowMs);
        return true;
      }
    }

    activeCorridor = null;
    // Outside corridors: 100% pure native DOM flow, canvas completely hidden & sleeping!
    clearSectionStyles();
    hideCanvas();

    const midY = scrollY + height * 0.45;
    let current = 0;
    for (let i = 0; i < sectionGeom.length; i++) {
      if (midY >= sectionGeom[i].top - 40) {
        current = i;
      }
    }
    notifyActiveSection(current);
    return false;
  }

  function tick(nowMs) {
    rafId = 0;
    if (document.hidden) return;

    // Mode A: Direct cinematic morph from navbar / CTA click
    if (navMorph) {
      const raw = clamp((nowMs - navMorph.startMs) / navMorph.duration, 0, 1);
      const tMorph = navMorph.startT + (1 - navMorph.startT) * easeInOutSine(raw);
      navMorph.lastT = tMorph;

      // Hold scroll steady during dissolve (tMorph < 0.06) & materialize (tMorph > 0.94);
      // if starting already mid-particles (startT >= 0.06), glide scroll smoothly from startT -> 0.94!
      const scrollStart = Math.max(0.06, navMorph.startT);
      const scrollSpan = Math.max(0.08, 0.94 - scrollStart);
      const scrollPhase = easeInOutSine(clamp((tMorph - scrollStart) / scrollSpan, 0, 1));
      const nextY = Math.round(navMorph.startY + (navMorph.targetY - navMorph.startY) * scrollPhase);
      if (nextY !== navMorph.lastSetY) {
        navMorph.lastSetY = nextY;
        window.scrollTo(0, nextY);
      }

      if (raw >= 1) {
        const finalY = Math.round(navMorph.targetY);
        const destIdx = navMorph.toIdx;
        navMorph = null;
        activeCorridor = null;
        window.scrollTo(0, finalY);
        smoothScrollY = finalY;
        clearSectionStyles();
        hideCanvas();
        notifyActiveSection(destIdx);
        return;
      }

      renderActiveMorph(navMorph.fromIdx, navMorph.toIdx, tMorph, navMorph.startY, navMorph.targetY, nowMs);
      rafId = requestAnimationFrame(tick);
      return;
    }

    // Mode B: Natural single-scrollbar page choreography
    const targetY = window.scrollY;
    const diff = targetY - smoothScrollY;

    if (Math.abs(diff) < SETTLE_PX) {
      smoothScrollY = targetY;
    } else {
      smoothScrollY += diff * SMOOTHING;
    }

    const isMidDance = renderManualScroll(smoothScrollY, nowMs);

    if (Math.abs(targetY - smoothScrollY) >= SETTLE_PX || isMidDance) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function wakeLoop() {
    if (!enabled) return;
    if (!rafId) {
      rafId = requestAnimationFrame(tick);
    }
  }

  /**
   * Direct, calm cinematic morph when clicking navbar / CTA / footer links.
   * Morphs straight from whatever is currently visible on screen into the target section!
   */
  function scrollToStage(id) {
    const targetIdx = sections.findIndex((s) => s.id === id);
    if (targetIdx === -1) return;

    if (!enabled || !sectionGeom[targetIdx]) {
      sections[targetIdx].scrollIntoView({ behavior: reducedMotionQuery.matches ? 'auto' : 'smooth' });
      return;
    }

    // Ignore duplicate click if already morphing to the exact same destination
    if (navMorph && navMorph.toIdx === targetIdx) return;

    const curY = window.scrollY;
    const targetY = sectionGeom[targetIdx].baseY;

    // Check if user clicked while particles are already dissolved / dancing between sections!
    const midState = navMorph
      ? { fromIdx: navMorph.fromIdx, toIdx: navMorph.toIdx, t: navMorph.lastT }
      : activeCorridor;

    if (midState && midState.t > 0.05 && midState.t < 0.95) {
      let fromIdx = midState.fromIdx;
      let startT = midState.t;

      if (fromIdx === targetIdx) {
        fromIdx = midState.toIdx;
        startT = 1 - midState.t;
      }

      const remaining = Math.max(0.25, 1 - startT);
      const duration = Math.round(clamp(remaining * 1550, 520, 1450));

      navMorph = {
        fromIdx,
        toIdx: targetIdx,
        startT,
        lastT: startT,
        startMs: performance.now(),
        duration,
        startY: curY,
        targetY,
        lastSetY: Math.round(curY)
      };

      if (!rafId) {
        rafId = requestAnimationFrame(tick);
      }
      return;
    }

    const currentIdx = activeSectionIndex;
    if (currentIdx === targetIdx) {
      window.scrollTo({ top: Math.round(targetY), behavior: 'smooth' });
      return;
    }

    const jumpSpan = Math.abs(targetIdx - currentIdx);
    const duration = jumpSpan > 1 ? 1600 : 1400;

    navMorph = {
      fromIdx: currentIdx,
      toIdx: targetIdx,
      startT: 0,
      lastT: 0,
      startMs: performance.now(),
      duration,
      startY: curY,
      targetY,
      lastSetY: Math.round(curY)
    };

    if (!rafId) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function interruptNavMorph() {
    if (!navMorph) return;
    navMorph = null;
    smoothScrollY = window.scrollY;
    wakeLoop();
  }

  function enableMorph() {
    if (enabled) return;
    if (!gl && !ctx2d && !initRenderer()) return;
    enabled = true;
    document.documentElement.classList.add('particle-morph-ready');

    requestAnimationFrame(() => {
      rebuildAll();
      smoothScrollY = window.scrollY;
      renderManualScroll(smoothScrollY, performance.now());
    });
  }

  function disableMorph() {
    if (!enabled) return;
    enabled = false;
    navMorph = null;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    document.documentElement.classList.remove('particle-morph-ready');
    clearSectionStyles();
    hideCanvas();
  }

  function syncMode() {
    if (!reducedMotionQuery.matches) {
      if (!enabled) {
        enableMorph();
      } else {
        rebuildAll();
        smoothScrollY = window.scrollY;
        renderManualScroll(smoothScrollY, performance.now());
      }
    } else {
      disableMorph();
    }
  }

  window.PortfolioStage = {
    scrollToStage,
    isParticleStageEnabled: () => enabled
  };

  window.addEventListener('scroll', () => {
    if (navMorph) {
      if (Math.abs(window.scrollY - navMorph.lastSetY) > 18) {
        interruptNavMorph();
      }
      return;
    }
    wakeLoop();
  }, { passive: true });

  window.addEventListener('wheel', () => {
    if (navMorph) interruptNavMorph();
  }, { passive: true });

  window.addEventListener('touchstart', () => {
    if (navMorph) interruptNavMorph();
  }, { passive: true });

  window.addEventListener('keydown', (e) => {
    if (!navMorph) return;
    if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(e.key)) {
      interruptNavMorph();
    }
  });

  window.addEventListener('mousemove', (e) => {
    mouse.x = e.clientX;
    mouse.y = e.clientY;
    mouse.active = 1;
  }, { passive: true });

  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(syncMode, 180);
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) wakeLoop();
  });

  if (typeof reducedMotionQuery.addEventListener === 'function') {
    reducedMotionQuery.addEventListener('change', syncMode);
  }

  function boot() {
    const start = () => {
      syncMode();
      const hashId = window.location.hash.replace('#', '');
      if (hashId && sections.some((s) => s.id === hashId)) {
        const idx = sections.findIndex((s) => s.id === hashId);
        if (sectionGeom[idx]) {
          window.scrollTo(0, sectionGeom[idx].baseY);
          smoothScrollY = sectionGeom[idx].baseY;
          renderManualScroll(smoothScrollY, performance.now());
        }
      }
    };

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(start);
    } else {
      start();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
