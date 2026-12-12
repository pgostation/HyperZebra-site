// The WebGL 2 drawing of the 3D scene part (VR-SPEC-ja.md §5): the frames WebScene3d.java sends (the frame uniform,
// the draw list, each draw's uniform), drawn with Shading3DGlsl's shaders - Shading3DWgsl's line for line - so a scene looks
// as it does with WebGPU and on the desktop. It is for VR headsets (xr.js): WebXR draws only into a WebGL layer, each eye a
// view. The card's pictures stay WebGPU's or Java's (no WebGL 2 backend, 2026-11-29), but for the check mode webgl3d=1
// (scene3d.js: pictureOf, to compare a headset's drawing with WebGPU's on a computer).
//
// The meshes and textures come from the store scene3d.js keeps of what the worker sent ({meshes, textures}: id → data and a
// version); each is made on the graphics card the first time a draw uses it, and again when its version moved on.
self.hzScene3dGl = function (gl, sources, store) {
  "use strict";
  const DRAW_INTS = 13, DRAW_FLOATS = 128, DRAW_VEC4S = 20, SHADOW_PARAMS = 153 * 4, FRAME_FLOATS = 159 * 4, LOOK = 155 * 4; // (Shading3DWgsl: DRAW_STRIDE/4, DRAW_VEC4S, SHADOW_PARAMS, FRAME_VEC4S, LOOK_AT)
  // (the main program is made again when the worker sends shaders with a scene's stack shaders: store.glsl, glslVersion)
  let program = link(sources[0], sources[1]), glslVersion = store.glslVersion || 0;
  const shadowProgram = link(sources[2], sources[3]);
  // (a dithered eye's background: Shading3DGlsl.BACKGROUND_*)
  const bgProgram = sources.length > 5 ? link(sources[4], sources[5]) : null;
  // (the particles: Shading3DGlsl.PARTICLE_*; PARTICLE-3D-SPEC-ja.md §7)
  const partProgram = sources.length > 7 ? link(sources[6], sources[7]) : null;
  const loc = {
    D: gl.getUniformLocation(program, "D"), zFix: gl.getUniformLocation(program, "uZFix"),
    dither: gl.getUniformLocation(program, "uDither"), ink: gl.getUniformLocation(program, "uInk"), paper: gl.getUniformLocation(program, "uPaper"),
    bg: bgProgram && { color: gl.getUniformLocation(bgProgram, "uColor"), dither: gl.getUniformLocation(bgProgram, "uDither"),
      ink: gl.getUniformLocation(bgProgram, "uInk"), paper: gl.getUniformLocation(bgProgram, "uPaper") },
    tex: ["tBase", "tMR", "tNormal", "tOcc", "tEm"].map((n) => gl.getUniformLocation(program, n)),
    shadow: gl.getUniformLocation(program, "tShadow"),
    sD: gl.getUniformLocation(shadowProgram, "D"), sView: gl.getUniformLocation(shadowProgram, "uView"),
    part: partProgram && { D: gl.getUniformLocation(partProgram, "D"), zFix: gl.getUniformLocation(partProgram, "uZFix"),
      eye: gl.getUniformLocation(partProgram, "uEye"), ahead: gl.getUniformLocation(partProgram, "uAhead"),
      base: gl.getUniformLocation(partProgram, "tBase"), dither: gl.getUniformLocation(partProgram, "uDither"),
      ink: gl.getUniformLocation(partProgram, "uInk"), paper: gl.getUniformLocation(partProgram, "uPaper") }
  };
  for (const p of partProgram ? [program, shadowProgram, partProgram] : [program, shadowProgram]) gl.uniformBlockBinding(p, gl.getUniformBlockIndex(p, "Frame"), 0);
  /** The main program of the shaders the store has now (a scene's stack shaders in; SHADER-SPEC-ja.md H2), when newer */
  function relink() {
    if ((store.glslVersion || 0) === glslVersion || !store.glsl) return;
    glslVersion = store.glslVersion;
    let p;
    try { p = link(store.glsl[0], store.glsl[1]); } catch (e) { console.warn(String(e && e.message || e)); return; } // (the old one draws on)
    gl.deleteProgram(program);
    program = p;
    loc.D = gl.getUniformLocation(p, "D"); loc.zFix = gl.getUniformLocation(p, "uZFix");
    loc.dither = gl.getUniformLocation(p, "uDither"); loc.ink = gl.getUniformLocation(p, "uInk"); loc.paper = gl.getUniformLocation(p, "uPaper");
    loc.tex = ["tBase", "tMR", "tNormal", "tOcc", "tEm"].map((n) => gl.getUniformLocation(p, n));
    loc.shadow = gl.getUniformLocation(p, "tShadow");
    gl.uniformBlockBinding(p, gl.getUniformBlockIndex(p, "Frame"), 0);
  }
  const ubo = gl.createBuffer();
  gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
  gl.bufferData(gl.UNIFORM_BUFFER, FRAME_FLOATS * 4, gl.DYNAMIC_DRAW);
  const frameData = new Float32Array(FRAME_FLOATS);
  const meshes = new Map(), textures = new Map();
  const white = texture(1, 1, new Int32Array([-1]), true, true), flatNormal = texture(1, 1, new Int32Array([0xff8080ff | 0]), true, true);
  let shadowTex = null, shadowFb = null, shadowSize = 0, picture = null;
  /** the frame the shadow map was last made for: a headset draws the same frame 90 times a second while the worker sends a
   *  new one at its own pace, and the shadows do not depend on the eye */
  let shadowOf = null;

  function compile(type, text) {
    const s = gl.createShader(type);
    gl.shaderSource(s, text);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error("3D (WebGL): " + gl.getShaderInfoLog(s));
    return s;
  }
  function link(vs, fs) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("3D (WebGL): " + gl.getProgramInfoLog(p));
    return p;
  }

  /** ARGB ints (Java's) → RGBA bytes, first row first (the top: the shaders read uv 0,0 there, as WebGPU does) */
  function rgba(argb) {
    const out = new Uint8Array(argb.length * 4);
    for (let i = 0; i < argb.length; i++) {
      const c = argb[i];
      out[i * 4] = (c >>> 16) & 255; out[i * 4 + 1] = (c >>> 8) & 255; out[i * 4 + 2] = c & 255; out[i * 4 + 3] = c >>> 24;
    }
    return out;
  }
  function texture(w, h, argb, smooth, repeat) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, argb ? rgba(argb) : null); // (a video's: filled below)
    const mode = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE, filter = smooth ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, mode);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, mode);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    return t;
  }

  /** The mesh's buffers on the graphics card, made again when the store has a newer version */
  function mesh(id) {
    const src = store.meshes.get(id);
    if (!src) return null;
    let m = meshes.get(id);
    if (m && m.ver === src.ver) return m;
    if (m && m.indexVer === src.indexVer) { // (only the vertices moved: an animation's pose)
      gl.bindBuffer(gl.ARRAY_BUFFER, m.vb);
      gl.bufferData(gl.ARRAY_BUFFER, src.v, gl.DYNAMIC_DRAW);
      m.ver = src.ver;
      return m;
    }
    if (m) dropMesh(id);
    const vao = gl.createVertexArray(), vb = gl.createBuffer(), ib = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, src.v, gl.STATIC_DRAW);
    for (const [at, size, offset] of [[0, 3, 0], [1, 3, 12], [2, 2, 24], [3, 4, 32]]) {
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, 48, offset);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, src.i, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    m = { vao, vb, ib, ver: src.ver, indexVer: src.indexVer };
    meshes.set(id, m);
    return m;
  }
  function dropMesh(id) {
    const m = meshes.get(id);
    if (m) { gl.deleteVertexArray(m.vao); gl.deleteBuffer(m.vb); gl.deleteBuffer(m.ib); meshes.delete(id); }
  }
  function textureOf(id, fallback) {
    if (!(id > 0)) return fallback;
    const src = store.textures.get(id);
    if (!src) return fallback;
    let t = textures.get(id);
    if (t && t.ver === src.ver) return src.video ? videoPicture(t, src) : t.tex;
    if (t) gl.deleteTexture(t.tex);
    t = { tex: texture(src.w, src.h, src.argb, src.smooth, src.repeat), ver: src.ver, frames: -1, canvas: null };
    textures.set(id, t);
    return src.video ? videoPicture(t, src) : t.tex;
  }
  /** A 3D board's video texture (VR-SPEC-ja.md §9.6) with the page video's newest picture: its half drawn into a canvas of its
   *  size and that taken (WebGL's uploads of part of a video differ from browser to browser) */
  function videoPicture(t, src) {
    const c = store.videoOf && store.videoOf(src.video.clip);
    if (!c || c.closed || !c.video || c.video.readyState < 2 || c.frames === t.frames) return t.tex;
    t.frames = c.frames;
    try {
      if (!t.canvas) { t.canvas = document.createElement("canvas"); t.canvas.width = src.w; t.canvas.height = src.h; }
      const video = c.video, x = src.video.half === 2 ? Math.max(0, video.videoWidth - src.w) : 0;
      t.canvas.getContext("2d").drawImage(video, x, 0, src.w, src.h, 0, 0, src.w, src.h);
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, t.canvas);
    } catch (e) { console.warn("3D (WebGL): a video's picture not taken: " + e); }
    return t.tex;
  }
  /** What the store let go of (scene3d.js's dropMesh / dropTexture) */
  function forget() {
    for (const id of [...meshes.keys()]) if (!store.meshes.has(id)) dropMesh(id);
    for (const [id, t] of [...textures]) if (!store.textures.has(id)) { gl.deleteTexture(t.tex); textures.delete(id); }
  }

  function ensureShadow(size) {
    if (shadowTex && shadowSize === size) return;
    if (shadowTex) { gl.deleteTexture(shadowTex); gl.deleteFramebuffer(shadowFb); }
    shadowSize = size;
    shadowTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, shadowTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT32F, size, size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    shadowFb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadowTex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
  }

  /** the casters' depths seen from each shadow view, into their tiles of the atlas (none: a 1x1 map nothing reads) */
  function shadowPass(f, count) {
    const views = f.frameU[SHADOW_PARAMS] | 0;
    const tiles = views > 0 ? f.frameU[SHADOW_PARAMS + 4] | 0 : 1, size = views > 0 ? Math.round(1 / f.frameU[SHADOW_PARAMS + 1]) : 1;
    ensureShadow(views > 0 ? size * tiles : 1);
    if (views <= 0) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFb);
    gl.viewport(0, 0, shadowSize, shadowSize);
    gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true);
    gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(shadowProgram);
    gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, f.frameU);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, ubo);
    for (let s = 0; s < views; s++) {
      gl.viewport((s % tiles) * size, Math.floor(s / tiles) * size, size, size);
      gl.uniform1i(loc.sView, s);
      for (let i = 0; i < count; i++) {
        const d = i * DRAW_INTS;
        if (f.draws[d + 10] === 0) continue;
        const m = mesh(f.draws[d]);
        if (!m) continue;
        gl.uniform4fv(loc.sD, f.drawU, i * DRAW_FLOATS, DRAW_VEC4S * 4);
        gl.bindVertexArray(m.vao);
        gl.drawElements(gl.TRIANGLES, f.draws[d + 2], gl.UNSIGNED_INT, f.draws[d + 1] * 4);
      }
    }
  }

  // ---------------------------------------------------------------- the particles (PARTICLE-3D-SPEC-ja.md §6.2, §7)
  // The frame's instances (WebScene3d.particles: PARTICLE_WORDS words each, the colour's word an unsigned int) and per emitter
  // first, count, added, the draw it goes before (-1: after all), its picture, its uniform's place - drawn as WebGPU draws
  // them (scene3d.js encode), 6 vertices an instance. A headset (a view with an eye of its own) draws at most `limit` of
  // them, the card's together (?xrparticles=, 12,000): over that each emitter's are thinned evenly, as the software drawing
  // thins (the steps still move them all), and each is moved on along its velocity by the time since its frame came (§7.2).
  const PARTICLE_WORDS = 12, PD = 6, LOOK_AHEAD = 1 / 30;
  const xrLimit = (() => {
    try { const v = parseInt(new URLSearchParams(self.location.search).get("xrparticles"), 10); return v >= 0 ? v : 12000; }
    catch (e) { return 12000; }
  })();
  let partVao = null, partVb = null, partSize = 0, partOf = null, partSets = null;
  /** The frame's particles on the graphics card (once a frame, thinned to limit): its sets as [first, count, add, before, texture, uniform …] */
  function particlesOf(f, limit) {
    const pd = f.partDraws, parts = f.parts;
    if (!partProgram || !pd || !parts || !parts.length || !pd.length) return null;
    if (partOf === f && partSets && partSets.limit === limit) return partSets;
    let total = 0;
    for (let o = 0; o < pd.length; o += PD) total += pd[o + 1];
    let data = parts, sets = Array.from(pd);
    if (total > limit) { // (each emitter's evenly: every step-th of its own)
      const keep = limit / total, out = new Int32Array(Math.max(1, Math.ceil(limit) + pd.length / PD) * PARTICLE_WORDS);
      let n = 0;
      for (let o = 0; o < pd.length; o += PD) {
        const first = pd[o], count = pd[o + 1], want = Math.min(count, Math.floor(count * keep)), at = n;
        for (let k = 0; k < want; k++) {
          const src = (first + Math.floor(k * count / want)) * PARTICLE_WORDS;
          out.set(parts.subarray(src, src + PARTICLE_WORDS), n * PARTICLE_WORDS);
          n++;
        }
        sets[o] = at; sets[o + 1] = want;
      }
      data = out.subarray(0, n * PARTICLE_WORDS);
    }
    if (!partVao) { partVao = gl.createVertexArray(); partVb = gl.createBuffer(); }
    gl.bindBuffer(gl.ARRAY_BUFFER, partVb);
    if (partSize < data.byteLength) { partSize = Math.max(1024 * PARTICLE_WORDS * 4, 2 ** Math.ceil(Math.log2(data.byteLength))); gl.bufferData(gl.ARRAY_BUFFER, partSize, gl.DYNAMIC_DRAW); }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    partOf = f; partSets = { sets, limit };
    return partSets;
  }
  /** a set's instances: the attributes pointed at its first (WebGL 2 has no first instance) */
  function pointParticles(first) {
    gl.bindVertexArray(partVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, partVb);
    const base = first * PARTICLE_WORDS * 4, stride = PARTICLE_WORDS * 4;
    for (const [at, size, offset] of [[0, 3, 0], [1, 3, 12], [2, 2, 24], [4, 3, 36]]) {
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride, base + offset);
      gl.vertexAttribDivisor(at, 1);
    }
    gl.enableVertexAttribArray(3);
    gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_INT, stride, base + 32);
    gl.vertexAttribDivisor(3, 1);
  }
  /** The sets from index `from` while they are normal and go before draw `before` (added: all that are left) */
  function drawParticles(f, sets, from, before, added, ctx) {
    const s = sets.sets;
    let i = from;
    if (!added && (i * PD >= s.length || s[i * PD + 2] !== 0 || s[i * PD + 3] > before)) return i;
    gl.useProgram(partProgram);
    const L = loc.part;
    gl.uniform1i(L.zFix, ctx.zFix);
    gl.uniform4fv(L.eye, ctx.eye);
    gl.uniform1f(L.ahead, ctx.ahead);
    gl.uniform1i(L.base, 0);
    if (ctx.dither) { gl.uniform4fv(L.dither, ctx.dither); gl.uniform3fv(L.ink, ctx.ink); gl.uniform3fv(L.paper, ctx.paper); }
    else gl.uniform4f(L.dither, 0, 0, 0, 0);
    gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.depthMask(false);
    // (normal: over what is there; added: the colour added, and in AR its alpha too - ONE, ONE - so the room shows it: §7.4)
    if (added) gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE);
    else gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    for (; i * PD < s.length && (added || (s[i * PD + 2] === 0 && s[i * PD + 3] <= before)); i++) {
      const o = i * PD;
      if (s[o + 1] <= 0) continue;
      gl.bindTexture(gl.TEXTURE_2D, textureOf(s[o + 4], white));
      gl.uniform4fv(L.D, f.drawU, s[o + 5] * DRAW_FLOATS, 12);
      pointParticles(s[o]);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, s[o + 1]);
    }
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(program);
    return i;
  }

  /**
   * One frame of a scene into a framebuffer (null: the canvas's, or what is bound for WebXR), the same scene seen from each
   * view: {x, y, w, h} in it, and for a view of its own (an eye) viewProj (16 floats, GL's depth: zFix 0), eye and forward
   * (world) and right (true: the right eye, which draws a draw's right-eye texture where it has one). target: {fb, views, clear (r,g,b,a; null: not cleared), zFix}. A view's dot (its pixels a card pixel) dithers
   * it by the stack's dither3D (the frame's bg after the colour: mode, dot size, ink rgb, paper rgb; WebScene3d.describe) -
   * only where nothing else does: a VR eye (the card's pictures are dithered in Java).
   */
  function ditherOf(f, v) {
    const b = f.bg;
    return b && b.length >= 12 && b[4] > 0 && v.dot > 0 ? [1, Math.max(1, Math.round(b[5] * v.dot)), v.x, v.y] : null;
  }
  function draw(f, target) {
    relink();
    forget();
    const count = f.draws.length / DRAW_INTS;
    if (shadowOf !== f || !shadowTex) { shadowPass(f, count); shadowOf = f; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
    gl.useProgram(program);
    gl.uniform1i(loc.zFix, target.zFix);
    for (let k = 0; k < 5; k++) gl.uniform1i(loc.tex[k], k);
    gl.uniform1i(loc.shadow, 5);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, shadowTex);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, ubo);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    // the particles: a headset's (views with eyes of their own) face the eyes' middle, moved on, at most xrLimit; else as on
    // the screen, or facing target.eye (a capture's centre)
    const eyes = target.views.filter((v) => v.viewProj && v.eye), headset = eyes.length > 0;
    let partEye = target.eye ? [target.eye[0], target.eye[1], target.eye[2], 1] : [0, 0, 0, 0];
    if (headset) {
      partEye = [0, 0, 0, 1];
      for (const v of eyes) for (let k = 0; k < 3; k++) partEye[k] += v.eye[k] / eyes.length;
    }
    const ahead = headset && f.at > 0 ? Math.min(LOOK_AHEAD, Math.max(0, (performance.now() - f.at) / 1000)) : 0;
    const sets = particlesOf(f, headset ? xrLimit : Infinity);
    for (const v of target.views) {
      gl.viewport(v.x, v.y, v.w, v.h);
      gl.enable(gl.SCISSOR_TEST); gl.scissor(v.x, v.y, v.w, v.h);
      gl.depthMask(true); gl.clearDepth(1);
      if (target.clear) { const c = target.clear; gl.clearColor(c[0], c[1], c[2], c[3]); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); }
      else gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.disable(gl.SCISSOR_TEST);
      const dither = ditherOf(f, v), b = f.bg;
      if (dither && target.clear && target.clear[3] >= 0.5 && loc.bg) { // (the background dithered as Java dithers it: one fill)
        gl.useProgram(bgProgram);
        const c = target.clear; gl.uniform4f(loc.bg.color, c[0], c[1], c[2], c[3]);
        gl.uniform4fv(loc.bg.dither, dither); gl.uniform3f(loc.bg.ink, b[6], b[7], b[8]); gl.uniform3f(loc.bg.paper, b[9], b[10], b[11]);
        gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
        gl.bindVertexArray(null);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.enable(gl.DEPTH_TEST);
        gl.useProgram(program);
      }
      if (dither) { gl.uniform4fv(loc.dither, dither); gl.uniform3f(loc.ink, b[6], b[7], b[8]); gl.uniform3f(loc.paper, b[9], b[10], b[11]); }
      else gl.uniform4f(loc.dither, 0, 0, 0, 0);
      frameData.set(f.frameU);
      if (v.viewProj) { // an eye of its own: where it is and looks (perspective)
        frameData.set(v.viewProj, 0);
        frameData[16] = v.eye[0]; frameData[17] = v.eye[1]; frameData[18] = v.eye[2]; frameData[19] = 0;
        frameData[20] = v.fwd[0]; frameData[21] = v.fwd[1]; frameData[22] = v.fwd[2];
        frameData[LOOK + 11] = 0; frameData[LOOK + 15] = 0; // (no vignette in an eye: Shading3D.grade)
      }
      gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, frameData);
      let lastMesh = -1, lastState = -1, nextP = 0;
      const ctx = { zFix: target.zFix, eye: partEye, ahead, dither, ink: dither && [b[6], b[7], b[8]], paper: dither && [b[9], b[10], b[11]] };
      for (let i = 0; i < count; i++) {
        const d = i * DRAW_INTS;
        if (sets) { const was = nextP; nextP = drawParticles(f, sets, nextP, i, false, ctx); if (nextP !== was) { lastMesh = -1; lastState = -1; } }
        const m = mesh(f.draws[d]);
        if (!m) continue;
        const state = (f.draws[d + 3] !== 0 ? 1 : 0) | (f.draws[d + 4] !== 0 ? 2 : 0) | (f.draws[d + 11] !== 0 ? 4 : 0) | (f.draws[d + 11] === 2 ? 8 : 0);
        if (state !== lastState) {
          if (state & 1) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE);
          gl.cullFace(gl.BACK);
          gl.frontFace(state & 2 ? gl.CW : gl.CCW);
          if (state & 4) { gl.enable(gl.BLEND); gl.depthMask(false); } else { gl.disable(gl.BLEND); gl.depthMask(true); }
          if (state & 8) gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE); // (a shader's lighting add)
          else gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          lastState = state;
        }
        // (a right eye's view takes the draw's right-eye picture where it has one: a spatial photo's or video's other eye)
        const right = v.right && f.draws[d + 12] > 0 ? f.draws[d + 12] : 0;
        for (let k = 0; k < 5; k++) {
          gl.activeTexture(gl.TEXTURE0 + k);
          gl.bindTexture(gl.TEXTURE_2D, textureOf(k === 0 && right ? right : f.draws[d + 5 + k], k === 2 ? flatNormal : white));
        }
        gl.uniform4fv(loc.D, f.drawU, i * DRAW_FLOATS, DRAW_VEC4S * 4);
        if (f.draws[d] !== lastMesh) { gl.bindVertexArray(m.vao); lastMesh = f.draws[d]; }
        gl.drawElements(gl.TRIANGLES, f.draws[d + 2], gl.UNSIGNED_INT, f.draws[d + 1] * 4);
      }
      if (sets) { nextP = drawParticles(f, sets, nextP, count, false, ctx); drawParticles(f, sets, nextP, count, true, ctx); }
    }
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND); gl.depthMask(true);
  }

  /** A frame as the card's picture: w x h ARGB ints, the top row first (into out, an Int32Array) */
  function pictureOf(f, w, h, samples, out) {
    if (!picture || picture.w !== w || picture.h !== h || picture.samples !== samples) {
      if (picture) {
        for (const r of picture.rbs) gl.deleteRenderbuffer(r);
        for (const b of picture.fbs) gl.deleteFramebuffer(b);
      }
      const color = gl.createRenderbuffer(), depth = gl.createRenderbuffer(), fb = gl.createFramebuffer();
      const rbs = [color, depth], fbs = [fb];
      gl.bindRenderbuffer(gl.RENDERBUFFER, color);
      if (samples > 1) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, 4, gl.RGBA8, w, h); else gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      if (samples > 1) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, 4, gl.DEPTH_COMPONENT24, w, h); else gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      let resolve = fb;
      if (samples > 1) { // (the multisampled picture resolved into a plain one, which is read)
        const plain = gl.createRenderbuffer();
        resolve = gl.createFramebuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, plain);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, resolve);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, plain);
        rbs.push(plain); fbs.push(resolve);
      }
      picture = { w, h, samples, fb, resolve, rbs, fbs, bytes: new Uint8Array(w * h * 4) };
    }
    draw(f, { fb: picture.fb, views: [{ x: 0, y: 0, w, h }], clear: f.bg, zFix: 1 });
    if (picture.resolve !== picture.fb) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, picture.fb);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, picture.resolve);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, picture.resolve);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, picture.bytes);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const b = picture.bytes;
    for (let y = 0; y < h; y++) { // (GL's rows from the bottom)
      let o = (h - 1 - y) * w * 4;
      for (let x = 0; x < w; x++, o += 4) out[y * w + x] = (b[o + 3] << 24) | (b[o] << 16) | (b[o + 1] << 8) | b[o + 2];
    }
  }

  return { draw, pictureOf, gl, xrLimit: () => xrLimit, particlesDrawn: () => partSets ? partSets.sets.filter((_, i) => i % PD === 1).reduce((a, n) => a + n, 0) : 0 };
};
