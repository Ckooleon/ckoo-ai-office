/* CKOO AI OFFICE · v4.4 — depth-test compositor for actor sprites and door leaves.
   All color comes from the same offline Cycles stills; this module only replaces
   the CSS z-index cut-out ordering with a per-pixel depth test against the
   static Cycles depth map.  It draws 2D quads in scene-normalized coordinates. */
(function () {
  'use strict';
  const C = window.CKOO;
  if (!C || C.createActorDepthRenderer) return;
  const V = C.v4;
  if (!V || !V.depthCompositor) return;

  const CFG = V.depthCompositor;
  const W = CFG.canvasWidth || 3200;
  const H = CFG.canvasHeight || 1800;
  const NEAR = CFG.depthNear;
  const FAR = CFG.depthFar;
  const SPAN = FAR - NEAR;

  function createActorDepthRenderer() {
    const canvas = document.createElement('canvas');
    canvas.className = 'actor-depth-canvas';
    canvas.width = W;
    canvas.height = H;
    canvas.setAttribute('aria-hidden', 'true');
    const gl = canvas.getContext('webgl', {
      alpha: true, premultipliedAlpha: true, antialias: false,
      depth: false, stencil: false, powerPreference: 'high-performance',
    });
    if (!gl) return null;

    const VERT = `
      attribute vec2 aUnit;
      uniform vec4 uRect;
      uniform vec4 uUV;
      varying vec2 vScene;
      varying vec2 vTex;
      void main() {
        vec2 sc = uRect.xy + aUnit * uRect.zw;
        vScene = sc;
        vTex = uUV.xy + aUnit * uUV.zw;
        gl_Position = vec4(sc.x * 2.0 - 1.0, 1.0 - sc.y * 2.0, 0.0, 1.0);
      }`;
    const FRAG = `
      precision highp float;
      varying vec2 vScene;
      varying vec2 vTex;
      uniform sampler2D uTex;
      uniform sampler2D uDepth;
      uniform float uOpacity;
      uniform float uUseDepth;
      uniform float uActorDepth;
      void main() {
        vec4 c = texture2D(uTex, vTex);
        c *= uOpacity;
        if (c.a < 0.002) discard;
        if (uUseDepth > 0.5) {
          vec4 d = texture2D(uDepth, vScene);
          float hi = floor(d.r * 255.0 + 0.5);
          float lo = floor(d.g * 255.0 + 0.5);
          float dn = (hi * 256.0 + lo) / 65535.0;
          if (uActorDepth > dn + 0.00002) discard;
        }
        gl_FragColor = c;
      }`;

    function compile(type, src) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error('actor-depth shader: ' + gl.getShaderInfoLog(sh));
      }
      return sh;
    }
    let prog;
    try {
      prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        throw new Error('actor-depth link: ' + gl.getProgramInfoLog(prog));
      }
    } catch (err) {
      console.warn(err.message);
      return null;
    }
    gl.useProgram(prog);

    const U = {
      rect: gl.getUniformLocation(prog, 'uRect'),
      uv: gl.getUniformLocation(prog, 'uUV'),
      tex: gl.getUniformLocation(prog, 'uTex'),
      depth: gl.getUniformLocation(prog, 'uDepth'),
      opacity: gl.getUniformLocation(prog, 'uOpacity'),
      useDepth: gl.getUniformLocation(prog, 'uUseDepth'),
      actorDepth: gl.getUniformLocation(prog, 'uActorDepth'),
    };

    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const aUnit = gl.getAttribLocation(prog, 'aUnit');
    gl.enableVertexAttribArray(aUnit);
    gl.vertexAttribPointer(aUnit, 2, gl.FLOAT, false, 0, 0);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);

    const state = {
      active: false,
      depthReady: false,
      depthTex: null,
      onTextureReady: () => {},
      lastMode: null,
    };

    /* -------------------------------------------------------- textures */
    const RGBA = (entry) => entry.w * entry.h * 4;
    let bytesUsed = 0;
    let pinned = new Set();
    const cache = new Map();
    const pending = new Map();

    function uploadTexture(img, premultiply, nearest) {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !!premultiply);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, nearest ? gl.NEAREST : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, nearest ? gl.NEAREST : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return tex;
    }

    function entryFor(url) {
      let e = cache.get(url);
      if (e) return e;
      e = { url, img: null, tex: null, ready: false, failed: false, bytes: 0, lastUsed: 0 };
      cache.set(url, e);
      if (!pending.has(url)) {
        const img = new Image();
        const p = new Promise((resolve) => {
          img.onload = () => {
            pending.delete(url);
            e.img = img;
            e.w = img.naturalWidth; e.h = img.naturalHeight;
            try {
              e.tex = uploadTexture(img, true, false);
              e.ready = true;
              e.lastUsed = performance.now();
              e.bytes = RGBA(e);
              bytesUsed += e.bytes;
              evict();
              state.onTextureReady();
              resolve(true);
            } catch (err) {
              e.failed = true;
              console.warn('actor-depth texture upload failed', url, err && err.message);
              resolve(false);
            }
          };
          img.onerror = () => {
            pending.delete(url);
            e.failed = true;
            resolve(false);
          };
          img.decoding = 'async';
          img.src = url;
        });
        pending.set(url, p);
        // Keep the loading image referenced by the entry even before onload.
        e.img = img;
      }
      return e;
    }

    function ensureTexture(url) {
      const e = entryFor(url);
      return e.ready ? Promise.resolve(e) : pending.get(url);
    }

    function evict() {
      let budgetMB = CFG.textureBudgetMB || 256;
      if (window.innerWidth < 900) budgetMB = Math.min(budgetMB, 128);
      const budget = budgetMB * 1024 * 1024;
      if (bytesUsed <= budget) return;
      const activeFrame = new Set(state.frameUrls || []);
      const fallback = new Set();
      fallbackByKey.forEach((e) => { if (e) fallback.add(e.url); });
      doorFallback.forEach((e) => { if (e) fallback.add(e.url); });
      const candidates = Array.from(cache.values())
        .filter((e) => e.ready && !pinned.has(e.url) && !activeFrame.has(e.url) && !fallback.has(e.url))
        .sort((a, b) => a.lastUsed - b.lastUsed);
      for (const e of candidates) {
        if (bytesUsed <= budget) break;
        if (e.tex) gl.deleteTexture(e.tex);
        bytesUsed -= e.bytes;
        cache.delete(e.url);
      }
    }

    function loadDepthTexture(url) {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          try {
            state.depthTex = uploadTexture(img, false, true);
            state.depthReady = true;
            resolve(true);
          } catch (err) {
            console.warn('actor-depth depth upload failed', err && err.message);
            resolve(false);
          }
        };
        img.onerror = () => resolve(false);
        img.decoding = 'async';
        img.src = url;
      });
    }

    // A soft contact shadow generated once on the CPU. Uploaded premultiplied.
    function makeShadowTexture() {
      const c = document.createElement('canvas');
      c.width = 128; c.height = 128;
      const ctx = c.getContext('2d');
      const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
      g.addColorStop(0, 'rgba(26, 14, 8, 0.86)');
      g.addColorStop(0.34, 'rgba(26, 14, 8, 0.52)');
      g.addColorStop(0.68, 'rgba(26, 14, 8, 0.16)');
      g.addColorStop(1, 'rgba(26, 14, 8, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 128, 128);
      return uploadTexture(c, true, false);
    }
    const shadowTex = CFG.shadow === false ? null : makeShadowTexture();

    /* -------------------------------------------------------- frame state */
    const fallbackByKey = new Map();
    const doorFallback = new Map();
    let activeUrls = [];
    let drawCalls = 0;
    let fallbacksUsed = 0;
    let missingSprites = 0;
    let totalMissingSprites = 0;
    let totalFallbacks = 0;
    const fallbackLog = new Map();

    function cameraDepth(x, y, z) {
      const P = V.projection;
      const row = P[2];
      return -(row[0] * x + row[1] * y + row[2] * z + row[3]) * CFG.cameraScale;
    }

    function normalizedActorDepth(z) {
      return (z - CFG.actorBias - NEAR) / SPAN;
    }

    function projectWorld(x, y, z) {
      const P = V.projection;
      const r0 = P[0][0] * x + P[0][1] * y + P[0][2] * z + P[0][3];
      const r1 = P[1][0] * x + P[1][1] * y + P[1][2] * z + P[1][3];
      const r2 = P[2][0] * x + P[2][1] * y + P[2][2] * z + P[2][3];
      return { u: r0 / r2, v: r1 / r2 };
    }

    function drawQuad(tex, rect, uv, useDepth, actorDepth, opacity) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(U.tex, 0);
      gl.uniform4f(U.rect, rect[0], rect[1], rect[2], rect[3]);
      gl.uniform4f(U.uv, uv[0], uv[1], uv[2], uv[3]);
      gl.uniform1f(U.opacity, opacity);
      gl.uniform1f(U.useDepth, useDepth ? 1 : 0);
      gl.uniform1f(U.actorDepth, actorDepth);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      drawCalls += 1;
    }

    function render(spec) {
      if (!state.active || !state.depthReady) return;
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      const frameUrls = new Set();
      drawCalls = 0;
      fallbacksUsed = 0;
      missingSprites = 0;

      const items = [];
      const actors = spec.actors || [];
      for (const a of actors) {
        const z = cameraDepth(a.pos[0], a.pos[1], a.pos[2]);
        items.push({ kind: 'actor', z, actor: a, depthNorm: normalizedActorDepth(z) });
      }
      for (const d of spec.doors || []) {
        items.push({ kind: 'door', z: cameraDepth(d.pos[0], d.pos[1], d.pos[2]), door: d });
      }
      items.sort((a, b) => b.z - a.z);

      // Depth texture is sampled in the fragment shader in the same scene-UV
      // space as the actor quads and the static Cycles depth plate.
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, state.depthTex);
      gl.uniform1i(U.depth, 1);

      for (const item of items) {
        if (item.kind === 'door') {
          const d = item.door;
          const cell = Math.max(0, Math.min((d.cells || 5) - 1, d.cell || 0));
          const src = d.src;
          if (!src) continue;
          const entry = entryFor(src);
          let tex = null;
          if (entry.ready) {
            entry.lastUsed = performance.now();
            doorFallback.set(d.id, entry);
            frameUrls.add(src);
            tex = entry.tex;
          } else {
            const prev = doorFallback.get(d.id);
            if (prev) tex = prev.tex;
          }
          if (!tex) continue;
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.uniform1i(U.tex, 0);
          gl.uniform4f(U.rect, d.rect[0], d.rect[1], d.rect[2], d.rect[3]);
          gl.uniform4f(U.uv, cell / (d.cells || 5), 0, 1 / (d.cells || 5), 1);
          gl.uniform1f(U.opacity, 1);
          gl.uniform1f(U.useDepth, 0);
          gl.uniform1f(U.actorDepth, 0);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          drawCalls += 1;
          continue;
        }

        const a = item.actor;
        const actor = a;
        const frameH = V.actor.frameHeight;
        const frameW = frameH * (384 / 512) * (9 / 16);
        const rect = [
          a.root.u - V.actor.anchorU * frameW,
          a.root.v - V.actor.anchorV * frameH,
          frameW, frameH,
        ];

        // Contact shadow at the floor plane (seated sprites sit higher, but the
        // shadow belongs on the floor). Drawn before the sprite layers.
        if (shadowTex) {
          const floorZ = a.pos[0] < V.platform.x_max ? V.platform.z : 0;
          const g = projectWorld(a.pos[0], a.pos[1], floorZ);
          const sw = CFG.shadowWidth, sh = CFG.shadowHeight;
          drawQuad(shadowTex,
            [g.u - sw / 2 + CFG.shadowOffsetU, g.v - sh / 2 + CFG.shadowOffsetV, sw, sh],
            [0, 0, 1, 1], CFG.shadowDebug === true ? false : true, item.depthNorm, CFG.shadowOpacity);
        }

        for (const layer of a.layers || []) {
          if (!layer || layer.opacity <= 0.004 || !layer.url) continue;
          const key = a.id + ':' + (layer.kind || 'sprite');
          const entry = entryFor(layer.url);
          const cells = Math.max(1, layer.cells || 1);
          const cell = Math.max(0, Math.min(cells - 1, layer.cell || 0));
          let tex = null;
          let texCells = cells;
          let texCell = cell;
          if (entry.ready) {
            entry.lastUsed = performance.now();
            frameUrls.add(layer.url);
            fallbackByKey.set(key, { tex: entry.tex, url: layer.url, cells });
            tex = entry.tex;
          } else {
            const prev = fallbackByKey.get(key);
            if (prev) {
              tex = prev.tex;
              texCells = prev.cells || cells;
              texCell = Math.min(texCells - 1, cell);
            } else if (layer.kind === 'transition') {
              // Before the transition strip uploads, keep an existing body
              // frame visible instead of letting the actor disappear.  Rising
              // from a chair has no standing frame yet, so fall back to the sit
              // frame there; sitting down can fall back to the stand frame.
              const standPrev = fallbackByKey.get(a.id + ':stand');
              const sitPrev = fallbackByKey.get(a.id + ':sit');
              const frames = Math.max(1, layer.cells || 8);
              const progress = frames > 1 ? cell / (frames - 1) : 0;
              // Standing up runs the strip backwards, so the cell index still
              // tells us whether the body is closer to the chair or to standing.
              if (progress >= 0.5) {
                if (sitPrev) { tex = sitPrev.tex; texCells = 1; texCell = 0; }
                else if (standPrev) { tex = standPrev.tex; texCells = standPrev.cells || 5; texCell = 0; }
              } else {
                if (standPrev) { tex = standPrev.tex; texCells = standPrev.cells || 5; texCell = 0; }
                else if (sitPrev) { tex = sitPrev.tex; texCells = 1; texCell = 0; }
              }
            }
            if (tex) {
              fallbacksUsed += 1;
              const fk = key + '|' + (layer.url || '?');
              fallbackLog.set(fk, (fallbackLog.get(fk) || 0) + 1);
            } else missingSprites += 1;
          }
          if (!tex) continue;
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.uniform1i(U.tex, 0);
          gl.uniform4f(U.rect, rect[0], rect[1], rect[2], rect[3]);
          gl.uniform4f(U.uv, texCell / texCells, 0, 1 / texCells, 1);
          gl.uniform1f(U.opacity, layer.opacity);
          gl.uniform1f(U.useDepth, 1);
          gl.uniform1f(U.actorDepth, item.depthNorm);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          drawCalls += 1;
        }
      }

      state.frameUrls = Array.from(frameUrls);
      activeUrls = state.frameUrls;
      totalMissingSprites += missingSprites;
      totalFallbacks += fallbacksUsed;
      evict();
    }

    function prepare(urls) {
      const list = Array.from(new Set((urls || []).filter(Boolean)));
      return Promise.all(list.map((url) => ensureTexture(url)));
    }

    function prefetch(urls) {
      for (const url of (urls || [])) if (url) entryFor(url);
    }

    function setPinned(urls) {
      pinned = new Set((urls || []).filter(Boolean));
    }

    function clearFallback() {
      fallbackByKey.clear();
      doorFallback.clear();
    }

    function setActive(v) {
      state.active = !!v;
      canvas.classList.toggle('is-active', !!v);
    }

    const ready = loadDepthTexture(CFG.depthSrc).then((ok) => {
      if (!ok) state.depthReady = false;
      return ok;
    });

    return {
      canvas,
      gl,
      ready,
      render,
      prepare,
      prefetch,
      setPinned,
      clearFallback,
      setActive,
      get active() { return state.active; },
      get depthReady() { return state.depthReady; },
      setOnTextureReady(fn) { state.onTextureReady = typeof fn === 'function' ? fn : () => {}; },
      get debug() {
        return {
          active: state.active, depthReady: state.depthReady,
          textures: cache.size, bytesUsed, pinned: pinned.size,
          activeUrls: activeUrls.length, drawCalls,
          fallbacksUsed, missingSprites, totalMisses: totalMissingSprites, totalFallbacks,
          fallbackLog: Object.fromEntries(fallbackLog),
        };
      },
    };
  }

  C.createActorDepthRenderer = createActorDepthRenderer;
})();
