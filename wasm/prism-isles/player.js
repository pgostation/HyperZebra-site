// P2: the page side of the HyperZebra web player. It makes the shared memory (the same layout as WebMain.java), hands
// the canvas and the stack to the worker (worker.js, which runs the Java player and never returns), and turns the
// page's input into words and events in the shared memory, waking the worker with Atomics.notify. Requests from the
// worker (dialogs, the message box, menus, beep) come as messages.
(function () {
  "use strict";
  /** The stack's space styles ("allowed\nfirst\nw,h,d\nset", SpaceStyle3D.poll) with the export's choice in their place: the
   *  styles an Apple app offers (data-styles) and the one it starts in (data-firststyle, Export for Apple Devices) */
  function exportedStyles(text) {
    const d = document.documentElement.dataset;
    if (d.styles === undefined) return text;
    const l = (text || "").split("\n");
    while (l.length < 4) l.push("");
    const allowed = d.styles.split(",").filter((x) => x);
    l[0] = allowed.join(",");
    l[1] = d.firststyle && allowed.includes(d.firststyle) ? d.firststyle : allowed[0] || "window";
    l[3] = "set";
    return l.join("\n");
  }

  const WAKE = 0, MOUSE_X = 1, MOUSE_Y = 2, BUTTONS = 3, MODS = 4, ABORT = 5, RING_WRITE = 6, RING_READ = 7,
    REPLY_READY = 8, REPLY_LENGTH = 9, REPLY_BUTTON = 10, FRAMES_SHOWN = 12, SCALE = 13, REDRAW = 14, SCREEN_TL = 11, SCREEN_BR = 15, RING = 16, RING_SIZE = 256, EVENT_WORDS = 8;
  const EV = { DOWN: 1, UP: 2, KEY_DOWN: 3, KEY_UP: 4, MOVE: 5, MSG: 6, MENU: 7, FLUSH: 8, WHEEL: 9, PART_INFO: 10, POPUP: 11, NET: 12, RAY: 13, ACTIONS: 14, SAVE_IMPORT: 15, SAVE_DELETE: 16, NO_SHAKE: 17, INSTANT_TEXT: 18, CALM_EFFECTS: 19, SPACE_STYLE: 20 };
  /** start task "fetchURL" (PlayerHost.NET_…): what an event says, how the fetch ended */
  const NET_DONE = 1, NET_PIECE = 2, NET_COMPUTED = 3, NET_OK = 0, NET_HTTP = 1, NET_NETWORK = 2, NET_TIMEOUT = 3, NET_TOO_LARGE = 4;
  /** the largest piece of a body the net buffer holds (the worker asks for one at a time) */
  const NET_PIECE_SIZE = 256 * 1024;

  /** The games' save data (SaveData, SAVE-INSPECT-SPEC-ja.md §3.2): a database of its own, key "<saveId>/<slot>", value the
   *  slot's JSON. Not under the page's folder and not cleared by ?reset or a new export: a game's saves outlive both. */
  const saveSlots = {
    open() {
      return new Promise((resolve, reject) => {
        const r = indexedDB.open("hyperzebra-saves", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("slots");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    },
    async all() {
      const db = await saveSlots.open(), out = [];
      await new Promise((resolve, reject) => {
        const c = db.transaction("slots").objectStore("slots").openCursor();
        c.onsuccess = () => { const cur = c.result; if (!cur) { resolve(); return; } out.push({ key: String(cur.key), json: cur.value }); cur.continue(); };
        c.onerror = () => reject(c.error);
      });
      db.close();
      return out;
    },
    async put(key, json) {
      const db = await saveSlots.open();
      await new Promise((resolve, reject) => {
        const t = db.transaction("slots", "readwrite"), s = t.objectStore("slots");
        if (json == null) s.delete(key); else s.put(json, key);
        t.oncomplete = resolve; t.onerror = () => reject(t.error); t.onabort = () => reject(t.error);
      });
      db.close();
    },
  };
  /** What the player keeps of its stacks (PlayerSaving): each stack's _stack.xml in IndexedDB, under this page's folder and
   *  the stack's name, with the fingerprint of the _stack.xml it was exported with (the player uses it only for that one). */
  const kept = {
    page: location.pathname.replace(/[^/]*$/, ""),
    open() {
      return new Promise((resolve, reject) => {
        const r = indexedDB.open("hyperzebra-player", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("stacks");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    },
    async all() {
      const db = await kept.open(), out = [];
      await new Promise((resolve, reject) => {
        const c = db.transaction("stacks").objectStore("stacks").openCursor();
        c.onsuccess = () => {
          const cur = c.result;
          if (!cur) { resolve(); return; }
          if (cur.value && cur.value.page === kept.page) out.push(cur.value);
          cur.continue();
        };
        c.onerror = () => reject(c.error);
      });
      db.close();
      return out;
    },
    // files: the stack's other files the player wrote (painted pictures), [{path, bytes}], kept in the same record
    async put(name, fingerprint, bytes, files) {
      const db = await kept.open();
      await new Promise((resolve, reject) => {
        const t = db.transaction("stacks", "readwrite");
        t.objectStore("stacks").put({ page: kept.page, name, fingerprint, bytes, files: files || [], savedAt: Date.now() }, kept.page + "\n" + name);
        t.oncomplete = resolve; t.onerror = () => reject(t.error); t.onabort = () => reject(t.error);
      });
      db.close();
    },
    /** the files in a database of their own (a players' older pages open "hyperzebra-player" at version 1: a new store in it
     *  would need version 2, which those could no longer open) */
    openDocs() {
      return new Promise((resolve, reject) => {
        const r = indexedDB.open("hyperzebra-player-docs", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("docs");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    },
    /** the files the stack wrote (close file) or the user brought in (answer file's Upload…): [{path, bytes}] of this page */
    async docs(page) {
      page = page || kept.page;
      const db = await kept.openDocs(), out = [];
      await new Promise((resolve, reject) => {
        const c = db.transaction("docs").objectStore("docs").openCursor();
        c.onsuccess = () => {
          const cur = c.result;
          if (!cur) { resolve(); return; }
          if (cur.value && cur.value.page === page) out.push(cur.value);
          cur.continue();
        };
        c.onerror = () => reject(c.error);
      });
      db.close();
      return out;
    },
    async putDoc(path, bytes, page) {
      page = page || kept.page;
      const db = await kept.openDocs();
      await new Promise((resolve, reject) => {
        const t = db.transaction("docs", "readwrite");
        t.objectStore("docs").put({ page, path, bytes, savedAt: Date.now() }, page + "\n" + path);
        t.oncomplete = resolve; t.onerror = () => reject(t.error); t.onabort = () => reject(t.error);
      });
      db.close();
    },
    /** forgets what this page kept (?reset): its stacks' changes and its files */
    async clear() {
      const docs = await kept.docs();
      for (const r of await kept.all()) {
        const db = await kept.open();
        await new Promise((resolve) => { const t = db.transaction("stacks", "readwrite"); t.objectStore("stacks").delete(kept.page + "\n" + r.name); t.oncomplete = resolve; t.onerror = resolve; });
        db.close();
      }
      for (const d of docs) {
        const db = await kept.openDocs();
        await new Promise((resolve) => { const t = db.transaction("docs", "readwrite"); t.objectStore("docs").delete(kept.page + "\n" + d.path); t.oncomplete = resolve; t.onerror = resolve; });
        db.close();
      }
    },
  };

  /** Cross-origin isolation (SharedArrayBuffer needs it): from the server's headers, else from sw.js after one reload.
   *  False where it cannot be had: an app's built-in browser (LINE, Instagram, X, Facebook…: an iOS WKWebView has no Service
   *  Workers, an Android WebView has no cross-origin isolation), or a browser too old for it; isolationHelp() says what to do */
  async function isolate() {
    // (the one reload is this page's: a site may have several exports, and sessionStorage is the whole site's in the tab; a
    // mark left by one stack that could not start stopped the next stack opened in the tab from reloading, 2026-12-12)
    const RELOAD_KEY = "hz-isolation-reload:" + location.pathname;
    const mark = (set) => { try { if (set) sessionStorage.setItem(RELOAD_KEY, "1"); else sessionStorage.removeItem(RELOAD_KEY); } catch (e) {} };
    if (self.crossOriginIsolated) { mark(false); return true; }
    if (!("serviceWorker" in navigator)) return false;
    try {
      await navigator.serviceWorker.register("sw.js");
      // (a WebView may never get its worker ready: give up after a while rather than load forever; the worker downloads
      // nothing before it is ready, sw.js)
      const ok = await Promise.race([navigator.serviceWorker.ready.then(() => true), new Promise((r) => setTimeout(() => r(false), 8000))]);
      if (!ok) return false;
    } catch (err) { console.warn("sw.js could not be registered: " + err); return false; }
    let reloaded = true;
    try { reloaded = !!sessionStorage.getItem(RELOAD_KEY); } catch (e) {}
    if (!reloaded) {
      mark(true);
      location.reload();
      return new Promise(() => {});
    }
    // reloaded and still not isolated: given up, and the mark goes (opened again, the page tries its reload again)
    mark(false);
    return false;
  }

  /**
   * What to tell the viewer when isolate() fails: { ios, android, inApp, title, text, open (a URL that opens this page in
   * Chrome/Safari, or null) }, in Japanese for a Japanese browser, else English
   */
  function isolationHelp() {
    const ua = navigator.userAgent || "";
    const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    const android = /Android/.test(ua);
    const inApp = /\bLine\/|FBAN|FBAV|FB_IAB|Instagram|Twitter|MicroMessenger|KAKAOTALK|Snapchat|TikTok|musical_ly|BytedanceWebview|GSA\/|DuckDuckGo\/|; wv\)/.test(ua)
      || (ios && !/Safari\//.test(ua));
    const ja = /^ja\b/i.test(navigator.language || "");
    const browser = ios ? "Safari" : android ? "Chrome" : ja ? "Chrome・Safari・Edge・Firefox などのブラウザ" : "Chrome, Safari, Edge or Firefox";
    const url = location.href.replace(/#.*$/, "");
    let open = null;
    // (LINE opens a link with openExternalBrowser=1 in the phone's own browser, on iOS and Android)
    if (/\bLine\//.test(ua)) open = url + (url.includes("?") ? "&" : "?") + "openExternalBrowser=1";
    else if (android) open = "intent://" + url.replace(/^https?:\/\//, "") + "#Intent;scheme=" + location.protocol.replace(":", "") + ";package=com.android.chrome;S.browser_fallback_url=" + encodeURIComponent(url) + ";end";
    else if (ios && inApp && location.protocol === "https:") open = "x-safari-" + url; // (iOS 17 and later)
    const title = ja ? "このブラウザでは再生できません" : "This browser cannot play the stack";
    const text = ja
      ? (inApp ? "アプリ内のブラウザでは、このページに必要な機能（SharedArrayBuffer）が使えません。" + browser + " で開いてください。"
               : "このブラウザでは、このページに必要な機能（SharedArrayBuffer）が使えません。最新の " + browser + " で開いてください。")
        + (ios && inApp ? "\n（右上か右下のメニューから「Safariで開く」「ブラウザで開く」を選べます）" : android && inApp ? "\n（右上のメニューから「ブラウザで開く」を選べます）" : "")
      : (inApp ? "An app's built-in browser cannot give this page what it needs (SharedArrayBuffer). Please open it in " + browser + "."
               : "This browser cannot give this page what it needs (SharedArrayBuffer). Please open it in an up-to-date " + browser + ".")
        + (inApp ? "\n(The app's menu usually has \u201cOpen in browser\u201d.)" : "");
    return { ios, android, inApp, ja, browser, title, text, open, url };
  }

  function mods(e) {
    return (e.shiftKey ? 1 : 0) | (e.altKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.ctrlKey ? 8 : 0) |
      (e.getModifierState && e.getModifierState("CapsLock") ? 16 : 0);
  }

  // Audio and video share a media clock. Only video allocates a shared RGBA surface.
  function buttonVideos(wake) {
    const clips = new Map();
    let resumeButton;
    function resumeUI() {
      const blocked = [...clips.values()].some(c => c.head[5] === 4);
      if (blocked && !resumeButton) {
        resumeButton = document.createElement("button"); resumeButton.textContent = "▶ Start media";
        Object.assign(resumeButton.style, { position: "fixed", bottom: "16px", left: "16px", zIndex: 10000 });
        resumeButton.addEventListener("click", retry); document.body.appendChild(resumeButton);
      } else if (!blocked && resumeButton) { resumeButton.remove(); resumeButton = null; }
    }
    function state(c, value, error = 0) { if (c.closed) return; Atomics.store(c.head, 7, error); Atomics.store(c.head, 5, value); wake(); resumeUI(); }
    function publish(c, frame = false) {
      if (c.closed) return;
      const v = c.video;
      if (c.target === null && !v.seeking && c.head[5] !== 5) Atomics.store(c.head, 4, Math.round(v.currentTime * 1000));
      // (a 3D board's whose pictures the worker asks for after all - it draws the 3D in Java, no WebGPU: head[12])
      if (!c.ctx && c.texture && Atomics.load(c.head, 12) === 1) {
        c.canvas = document.createElement("canvas"); c.canvas.width = c.width; c.canvas.height = c.height;
        c.ctx = c.canvas.getContext("2d", { willReadFrequently: true });
      }
      if (!c.ctx && c.texture && frame && v.readyState >= 2 && !v.seeking) { Atomics.add(c.head, 6, 1); wake(); } // (a 3D board's: a picture there for the page's 3D)
      if (c.ctx && frame && v.readyState >= 2 && !v.seeking) {
        try {
          c.ctx.drawImage(v, 0, 0, c.width, c.height);
          const data = c.ctx.getImageData(0, 0, c.width, c.height).data;
          Atomics.add(c.head, 0, 1); c.pixels.set(data); Atomics.add(c.head, 6, 1); Atomics.add(c.head, 0, 1);
          wake();
        } catch (e) { state(c, -1, 2); }
      }
    }
    function play(c) {
      if (!c.want || c.closed || c.target !== null || c.video.readyState < 2 || document.hidden) return;
      c.video.play().then(() => { if (!c.want || c.closed) c.video.pause(); else if (c.target === null && !c.video.seeking) state(c, 2); }, e => {
        if (!c.want || c.closed || e.name === "AbortError") return;
        if (e.name === "NotAllowedError") state(c, 4); else state(c, -1, 1);
      });
    }
    function retry() { for (const c of clips.values()) if (c.head[5] === 4) play(c); }
    document.addEventListener("pointerdown", retry, { capture: true });
    document.addEventListener("keydown", retry, { capture: true });
    document.addEventListener("visibilitychange", () => {
      for (const c of clips.values()) {
        if (document.hidden) { publish(c); c.video.pause(); state(c, 1); } else play(c);
      }
    });
    function seek(c) {
      if (c.target === null || c.video.readyState < 1) return;
      const t = Math.min(c.target, Math.max(c.from, c.end - 1));
      if (Math.abs(c.video.currentTime * 1000 - t) < .5 && c.video.readyState >= 2) settled(c);
      else c.video.currentTime = t / 1000;
    }
    function settled(c) {
      if (c.closed || c.video.seeking || c.video.readyState < 2) return;
      if (c.target !== null) {
        const target = Math.min(c.target, Math.max(c.from, c.end - 1));
        if (Math.abs(c.video.currentTime * 1000 - target) > 100) { seek(c); return; }
        Atomics.store(c.head, 4, Math.round(c.target)); c.target = null;
      }
      c.frames++; publish(c, true); state(c, c.want ? 3 : 1); play(c);
    }
    function close(c) {
      c.closed = true; c.want = false; c.video.pause(); c.video.removeAttribute("src"); c.video.load();
      URL.revokeObjectURL(c.url); clearTimeout(c.timeout); clips.delete(c.id); resumeUI();
    }
    function open(m) {
      const head = new Int32Array(m.shared, 0, 32);
      if (clips.size >= 16 || m.width * m.height > 1920 * 1080 || m.bytes.byteLength > 256 * 1024 * 1024) { Atomics.store(head, 7, 3); Atomics.store(head, 5, -1); wake(); return; }
      const video = document.createElement(m.audio ? "audio" : "video"); video.preload = "auto"; video.playsInline = true;
      // (a 3D board's video, m.board: the page's 3D draws from the video itself - scene3d.js videoOf - and frames counts the
      // pictures it showed, for the 3D's uploads; pixels false: nothing copied to the worker, until it asks - VR-SPEC-ja.md §9.6)
      const canvas = m.audio || m.pixels === false ? null : document.createElement("canvas");
      if (canvas) { canvas.width = m.width; canvas.height = m.height; }
      const url = URL.createObjectURL(new Blob([m.bytes], { type: m.audio ? "audio/wav" : "video/mp4" }));
      const c = { id: m.id, video, canvas, ctx: canvas?.getContext("2d", { willReadFrequently: true }), head,
        pixels: new Uint8Array(m.shared, 128), width: m.width, height: m.height, from: m.from, end: m.end,
        target: m.from, want: false, closed: false, url, lastTime: -1, frames: 0, texture: !!m.board };
      clips.set(m.id, c);
      c.timeout = setTimeout(() => { if (!c.closed && c.video.readyState < 2 && c.head[5] >= 0) state(c, -1, 5); }, 30000);
      video.addEventListener("loadedmetadata", () => {
        if ((!m.audio && (video.videoWidth !== m.width || video.videoHeight !== m.height)) || !Number.isFinite(video.duration)) { state(c, -1, 3); return; }
        c.end = Math.min(c.end, video.duration * 1000); seek(c);
      });
      video.addEventListener("loadeddata", () => { if (c.target !== null) seek(c); else settled(c); });
      video.addEventListener("seeked", () => settled(c));
      video.addEventListener("canplay", () => { if (c.target === null) play(c); });
      video.addEventListener("waiting", () => { if (c.want) state(c, 3); });
      video.addEventListener("playing", () => { if (c.want && c.target === null && !video.seeking) state(c, 2); });
      video.addEventListener("error", () => { if (!c.closed) state(c, -1, 2); });
      video.addEventListener("ended", () => { if (!c.closed) { c.want = false; Atomics.store(head, 4, Math.round(c.end)); state(c, 5); } });
      if (video.requestVideoFrameCallback) {
        const next = () => { if (c.closed) return; c.frames++; publish(c, true); video.requestVideoFrameCallback(next); }; video.requestVideoFrameCallback(next);
      }
      const tick = () => {
        if (c.closed) return;
        if (c.want && c.target === null && video.currentTime * 1000 >= c.end) {
          publish(c, true); video.pause(); c.want = false; Atomics.store(head, 4, Math.round(c.end)); state(c, 5);
        } else {
          const changed = video.currentTime !== c.lastTime; c.lastTime = video.currentTime;
          if (changed && !video.requestVideoFrameCallback) c.frames++;
          publish(c, !video.requestVideoFrameCallback && changed);
        }
        requestAnimationFrame(tick);
      }; requestAnimationFrame(tick); video.src = url; video.load();
    }
    function control(m) {
      const c = clips.get(m.id); if (!c) return;
      if (m.action === "close") { close(c); return; }
      if (m.action === "volume") { c.video.volume = Math.max(0, Math.min(1, m.volume / 100)); c.video.muted = m.muted; return; }
      if (m.request !== Atomics.load(c.head, 8)) return;
      c.want = m.play;
      if (!c.want) { publish(c); c.video.pause(); }
      if (m.seek >= 0) { c.target = Math.max(c.from, Math.min(c.end, m.seek)); Atomics.store(c.head, 4, Math.round(c.target)); c.video.pause(); state(c, c.want ? 3 : 0); seek(c); }
      else if (c.target === null) { if (c.want) { state(c, 3); play(c); } else state(c, 1); }
      Atomics.store(c.head, 9, m.request);
    }
    window.addEventListener("pagehide", () => { for (const c of [...clips.values()]) close(c); }, { once: true });
    return { open, control, retry, clips };
  }

  async function start(opts) {
    const status = opts.status || (() => {});
    if (!(await isolate())) { const h = isolationHelp(); status(h.title + "\n" + h.text); return null; }
    // what the player kept of its stacks when the page was open before (opts.keep false: nothing kept, nothing read)
    let saved = [], docs = [], saves = [];
    // the games' save data (always: a stack that keeps no changes of itself keeps its saves)
    try { if (typeof indexedDB !== "undefined") saves = await saveSlots.all(); }
    catch (err) { console.warn("The save data could not be read: " + err); }
    const keeping = opts.keep !== false && typeof indexedDB !== "undefined";
    // a page keeping under a name of its own (the classic player: one record set per distribution, opts.keepAs) instead of
    // under its folder
    if (opts.keepAs) kept.page = opts.keepAs;
    // one tab at a time keeps (opts.oneWriter: the classic player's disks; two tabs saving the same files would mix them):
    // the first tab holds a lock until it closes or its program ends; another runs from what was kept, keeps nothing and is
    // told (opts.otherTab)
    let writing = keeping, unlock = null;
    if (keeping && opts.oneWriter && navigator.locks) {
      writing = await new Promise((resolve) => {
        navigator.locks.request("hyperzebra-keep " + kept.page, { ifAvailable: true }, (lock) => {
          if (!lock) { resolve(false); return; }
          resolve(true);
          return new Promise((release) => { unlock = release; });
        }).catch(() => resolve(true));
      });
      if (!writing && opts.otherTab) opts.otherTab();
    }
    if (keeping) {
      try { if (opts.reset) await kept.clear(); saved = await kept.all(); docs = await kept.docs(); }
      catch (err) { console.warn("The stacks' kept changes could not be read: " + err); }
    }
    const sharedBuf = new SharedArrayBuffer(4 * (RING + RING_SIZE * EVENT_WORDS + 46)); // (+ REFRESH, the word after the ring, + the pads: PAD, + the fingers and the touch controls: TOUCH)
    const textBuf = new SharedArrayBuffer(2 * 65536);
    // the microphone (a 68K external records: SPBRecord, SndRecord): opened only when the worker asks, the browser asking the
    // user; mono 16-bit samples go round a ring of MIC_SAMPLES (~43 s at 48 kHz) the worker reads as it records
    const MIC_SAMPLES = 1 << 21, micBuf = new SharedArrayBuffer(16 + 2 * MIC_SAMPLES);
    const micHeader = new Int32Array(micBuf, 0, 4), micData = new Int16Array(micBuf, 16);
    Atomics.store(micHeader, 3, navigator.mediaDevices && navigator.mediaDevices.getUserMedia ? 1 : 0);
    let mic = null;
    async function micOn(on) {
      if (!on) {
        if (mic) { try { mic.stream.getTracks().forEach((t) => t.stop()); mic.ctx.close(); } catch (e) {} mic = null; }
        Atomics.store(micHeader, 2, 0); return;
      }
      if (mic) return;
      Atomics.store(micHeader, 2, 0); // asking (the user may take a while to answer the browser)
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const ctx = new AudioContext(), src = ctx.createMediaStreamSource(stream), proc = ctx.createScriptProcessor(4096, 1, 1);
        proc.onaudioprocess = (e) => {
          const input = e.inputBuffer.getChannelData(0); let w = Atomics.load(micHeader, 0);
          for (let i = 0; i < input.length; i++, w++) micData[w % MIC_SAMPLES] = Math.max(-32768, Math.min(32767, Math.round(input[i] * 32767)));
          Atomics.store(micHeader, 0, w);
          e.outputBuffer.getChannelData(0).fill(0);
        };
        src.connect(proc); proc.connect(ctx.destination);
        if (ctx.state === "suspended") ctx.resume().catch(() => {});
        mic = { stream, ctx, src, proc };
        Atomics.store(micHeader, 1, ctx.sampleRate); Atomics.store(micHeader, 2, 1);
      } catch (err) { Atomics.store(micHeader, 2, -1); }
    }
    // start task "fetchURL": the Content-Type (256 UTF-16 units) and a piece of the body, for the worker to take (worker.js hz.net)
    const netBuf = new SharedArrayBuffer(512 + NET_PIECE_SIZE);
    const netType = new Uint16Array(netBuf, 0, 256), netData = new Uint8Array(netBuf, 512);
    const shared = new Int32Array(sharedBuf), text = new Uint16Array(textBuf);
    const canvas = opts.canvas;
    const worker = new Worker("worker.js");
    const wake = () => { Atomics.add(shared, WAKE, 1); Atomics.notify(shared, WAKE); };
    // 3D scene parts (WebScene3d in the worker): drawn with WebGPU here, on the page, where its promises settle (the worker
    // never returns to its event loop). scene3d.js is loaded at the first message; the ones before it is there wait for it.
    let scene3d = null, scene3dWaiting = null;
    // inside the Apple app (REALITYKIT-SPEC-ja.md): native3d.js hands the 3D to Swift; what comes before it is loaded waits
    const nativeHost = !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.hz3d);
    let native3d = null, native3dWaiting = nativeHost ? [] : null;
    // (xr: whether a VR headset can be used here, undefined until the browser says; webgl3d=1 in the address: the check mode,
    // the card's 3D drawn with WebGL as a headset draws it, to compare with WebGPU's on a computer)
    // (the Apple app: no xr.js, so what the worker sends is never kept here for WebGL - the app's Swift has its own copy.
    // On visionOS the app draws the scene it shows itself, but the card's other 3D views - Hozuki Night's face beside the
    // talk - are the page's to draw with WebGPU: the page opened no device there to save memory (2026-12-04), and the face
    // was never seen (2026-12-06). Where WebGPU is missing, the visionOS simulator, the frames are still kept as for VR)
    const scene3dOptions = { xr: undefined, webgl: /[?&]webgl3d=1/.test(location.search), noStore: nativeHost, noGpu: false,
      // WebGPU gave up here (lost, failing, not answering: Safari with its graphics process in trouble, 2026-12-13): the 3D is
      // drawn in Java from then on, a big scene a frame in seconds - the line under the card says why it went slow
      problem: () => status(/^ja\b/i.test(navigator.language || "")
        ? "3Dをグラフィックス機能で描けなくなったため、ゆっくり描いています。ブラウザを再起動すると直ることがあります。"
        : "The 3D can no longer be drawn with the graphics hardware, so it is drawn slowly. Restarting the browser may help.") };
    function scene3dMessage(m) {
      if (scene3d) { scene3d.message(m); return; }
      if (scene3dWaiting) { scene3dWaiting.push(m); return; }
      scene3dWaiting = [m];
      const s = document.createElement("script");
      s.src = "scene3d.js";
      s.onload = () => { scene3d = self.hzScene3d(wake, scene3dOptions); for (const w of scene3dWaiting) scene3d.message(w); scene3dWaiting = null; };
      s.onerror = () => { // (no scene3d.js beside the page: the scenes are drawn in Java)
        console.warn("3D drawn without the graphics card: scene3d.js is missing");
        for (const w of scene3dWaiting) if (w.op === "init") { Atomics.store(new Int32Array(w.state), 0, -1); wake(); }
        scene3dWaiting = null; scene3d = { message: (w) => { if (w.op === "frame") Atomics.store(new Int32Array(w.result, 0, 4), 3, 0); } };
      };
      document.head.appendChild(s);
    }
    // the screen's refresh rate (60, 120, 144 Hz…) for the worker's frame pace (WebHost.framePeriodNanos): the median of the
    // page's animation frame intervals over about half a second, snapped to a usual rate; gaps of a hidden or busy page left out
    (() => {
      const REFRESH = RING + RING_SIZE * EVENT_WORDS, gaps = [], usual = [48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 180, 240];
      let last = 0;
      const frame = (t) => {
        if (last && t - last > 2 && t - last < 50) gaps.push(t - last);
        last = t;
        if (gaps.length >= 30) {
          gaps.sort((a, b) => a - b);
          const hz = 1000 / gaps[gaps.length >> 1], near = usual.reduce((a, b) => Math.abs(b - hz) < Math.abs(a - hz) ? b : a);
          const v = Math.round((Math.abs(near - hz) / near < 0.04 ? near : hz) * 100);
          if (v !== Atomics.load(shared, REFRESH)) Atomics.store(shared, REFRESH, v);
          gaps.length = 0;
        }
        pads();
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    })();
    // the game controllers (the Gamepad API) for the game loop's padHeld / padAxis (WebHost.padButtons, SPRITE-GAMELOOP-SPEC-ja.md
    // §5.4), at each animation frame: the buttons of all pads together (bit i: button i+1), the standard d-pad as the hat
    // (bits 0-3 of the next word: up, right, down, left), then the axes x, y, z, rx, ry, rz, lt, rt (x 10000; triggers from -1)
    let handWas = false;
    function pads() {
      const PAD = RING + RING_SIZE * EVENT_WORDS + 1;
      const hand = api.handPad; // (the app's hand pad when no controls on the page take it: player.html hzHandPad)
      if (!navigator.getGamepads && !hand && !handWas) return;
      handWas = !!hand;
      let lo = 0, hi = 0;
      const axes = [0, 0, 0, 0, 0, 0, -1, -1];
      if (hand) {
        lo |= hand.bits & 7; axes[0] = hand.x; axes[1] = hand.y;
        if (hand.y < -0.5) hi |= 1; if (hand.x > 0.5) hi |= 2; if (hand.y > 0.5) hi |= 4; if (hand.x < -0.5) hi |= 8;
      }
      for (const p of navigator.getGamepads ? navigator.getGamepads() : []) {
        if (!p || !p.connected) continue;
        p.buttons.forEach((b, i) => { if (i < 32 && (b.pressed || b.value > 0.5)) lo |= 1 << i; });
        const held = (i) => p.buttons[i] && p.buttons[i].pressed;
        if (p.mapping === 'standard') { if (held(12)) hi |= 1; if (held(15)) hi |= 2; if (held(13)) hi |= 4; if (held(14)) hi |= 8; }
        const a = p.axes, take = (k, v) => { if (v !== undefined && (k > 5 ? v > axes[k] : Math.abs(v) > Math.abs(axes[k]))) axes[k] = v; };
        take(0, a[0]); take(1, a[1]); take(2, a[2]); take(5, a[3]);
        if (p.buttons[6]) take(6, p.buttons[6].value * 2 - 1);
        if (p.buttons[7]) take(7, p.buttons[7].value * 2 - 1);
      }
      Atomics.store(shared, PAD, lo); Atomics.store(shared, PAD + 1, hi);
      for (let k = 0; k < 8; k++) Atomics.store(shared, PAD + 2 + k, Math.round(axes[k] * 10000));
    }
    function event(type, x, y, keyCode, ch, extra) {
      const w = Atomics.load(shared, RING_WRITE), r = Atomics.load(shared, RING_READ);
      if (w - r >= RING_SIZE) return; // the player is far behind: drop it
      const b = RING + (w % RING_SIZE) * EVENT_WORDS;
      shared[b] = type; shared[b + 1] = x | 0; shared[b + 2] = y | 0; shared[b + 3] = Atomics.load(shared, MODS);
      shared[b + 4] = keyCode | 0; shared[b + 5] = ch | 0; shared[b + 6] = extra | 0; shared[b + 7] = (performance.now() | 0);
      Atomics.store(shared, RING_WRITE, w + 1);
      wake();
    }
    // start task "fetchURL" (PlayerNet): the page fetches with the browser's rules (CORS, mixed content: networkError), reads
    // the body up to the size the worker allows, and tells the end as an event; the body then goes over a piece at a time,
    // each when the worker asks for it. An event the ring has no room for is tried again a moment later (never lost)
    const fetches = new Map();
    function netEvent(id, what, a, b, c) {
      const w = Atomics.load(shared, RING_WRITE), r = Atomics.load(shared, RING_READ);
      if (w - r >= RING_SIZE - 8) { setTimeout(() => netEvent(id, what, a, b, c), 20); return; }
      event(EV.NET, id, what, a, b, c);
    }
    async function netFetch(m) {
      const f = { controller: new AbortController(), bytes: null, type: "", timedOut: false, cancelled: false };
      fetches.set(m.id, f);
      const timer = setTimeout(() => { f.timedOut = true; f.controller.abort(); }, Math.max(1, m.timeout));
      const end = (outcome, status, length) => { clearTimeout(timer); if (!f.cancelled) netEvent(m.id, NET_DONE, outcome, status, length); };
      try {
        const response = await fetch(m.url, { signal: f.controller.signal, redirect: "follow", credentials: "omit", cache: "no-store",
          headers: { Accept: "text/plain, application/json, */*" } });
        if (!response.ok) { fetches.delete(m.id); end(NET_HTTP, response.status, 0); f.controller.abort(); return; }
        const declared = Number(response.headers.get("Content-Length"));
        if (declared > m.max) { fetches.delete(m.id); end(NET_TOO_LARGE, response.status, 0); f.controller.abort(); return; }
        f.type = (response.headers.get("Content-Type") || "").slice(0, 256);
        const parts = [], reader = response.body ? response.body.getReader() : null;
        let size = 0;
        while (reader) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > m.max) { fetches.delete(m.id); end(NET_TOO_LARGE, response.status, 0); f.controller.abort(); return; }
          parts.push(value);
        }
        const bytes = new Uint8Array(size);
        let at = 0;
        for (const p of parts) { bytes.set(p, at); at += p.length; }
        f.bytes = bytes;
        end(NET_OK, response.status, size);
        if (size === 0) fetches.delete(m.id);
      } catch (err) {
        if (f.cancelled) return;
        fetches.delete(m.id);
        end(f.timedOut ? NET_TIMEOUT : NET_NETWORK, 0, 0);
      }
    }
    function netPiece(m) {
      const f = fetches.get(m.id);
      if (!f || !f.bytes) { netEvent(m.id, NET_PIECE, m.at, 0, 0); return; }
      const n = Math.max(0, Math.min(m.n, NET_PIECE_SIZE, f.bytes.length - m.at));
      netData.set(f.bytes.subarray(m.at, m.at + n), 0);
      for (let i = 0; i < f.type.length; i++) netType[i] = f.type.charCodeAt(i);
      netEvent(m.id, NET_PIECE, m.at, n, f.type.length);
    }
    // start task function (PlayerNet): the function's module runs in a Worker of its own, away from the player's; its memory
    // starts as the numbers the player sent. The end comes back as a NET event: the failure and its line, the f64 (the result or
    // the failure's value) as two words. A cancel ends the Worker. Idle Workers are kept (a few) with the modules they compiled
    const COMPUTE_SOURCE = "self.onmessage = (e) => { const m = e.data; self.mods = self.mods || new Map(); try {" +
      " let mod = self.mods.get(m.key); if (!mod) { mod = new WebAssembly.Module(m.module); if (self.mods.size > 16) self.mods.clear(); self.mods.set(m.key, mod); }" +
      " const t0 = performance.now(), inst = new WebAssembly.Instance(mod, {}), mem = new Float64Array(inst.exports.mem.buffer); mem.set(m.io);" +
      " const t1 = performance.now(), r = inst.exports.run(), t2 = performance.now();" +
      " postMessage({ id: m.id, result: r, code: mem[2], line: mem[3], value: mem[4], prepare: t1 - t0, compute: t2 - t1 }); }" +
      " catch (err) { postMessage({ id: m.id, error: String(err) }); } };";
    let computeUrl = null;
    const computeIdle = [], computeBusy = new Map();
    const computeStats = (window.hzComputeStats = window.hzComputeStats || []);
    function computeStart(m) {
      if (!computeUrl) computeUrl = URL.createObjectURL(new Blob([COMPUTE_SOURCE], { type: "text/javascript" }));
      const w = computeIdle.pop() || new Worker(computeUrl);
      const started = performance.now();
      computeBusy.set(m.id, w);
      w.onmessage = (e) => {
        const r = e.data;
        if (computeBusy.get(r.id) !== w) return;
        computeBusy.delete(r.id);
        if (computeIdle.length < 4) computeIdle.push(w); else w.terminate();
        const code = r.error ? 15 : (r.code | 0), bits = new DataView(new ArrayBuffer(8));
        bits.setFloat64(0, r.error ? 0 : code ? r.value : r.result);
        computeStats.push({ prepare: r.prepare, compute: r.compute, total: performance.now() - started, error: r.error || null });
        if (computeStats.length > 100) computeStats.shift();
        netEvent(r.id, NET_COMPUTED, code | ((r.line | 0) << 4), bits.getInt32(0), bits.getInt32(4));
      };
      w.onerror = () => { if (computeBusy.get(m.id) !== w) return; computeBusy.delete(m.id); w.terminate(); netEvent(m.id, NET_COMPUTED, 15, 0, 0); };
      w.postMessage({ id: m.id, module: m.module, io: m.io, key: m.key });
    }
    function computeCancel(m) {
      const w = computeBusy.get(m.id);
      if (!w) return;
      computeBusy.delete(m.id);
      w.terminate();
    }
    function netCancel(m) {
      const f = fetches.get(m.id);
      if (!f) return;
      fetches.delete(m.id);
      f.cancelled = true;
      try { f.controller.abort(); } catch (e) {}
    }
    function putText(s) {
      const n = Math.min(s.length, text.length);
      for (let i = 0; i < n; i++) text[i] = s.charCodeAt(i);
      return n;
    }
    // an event's text (a message box line, a menu choice) each in its own place after the first 4096 (a dialog's reply is at 0):
    // two sent close together each keep theirs (the second one, written at 0 too, replaced the first before the worker read it)
    const EVENT_TEXT = 4096;
    let textAt = EVENT_TEXT;
    function putEventText(s) {
      const n = Math.min(s.length, text.length - EVENT_TEXT);
      if (textAt + n > text.length) textAt = EVENT_TEXT;
      const at = textAt;
      for (let i = 0; i < n; i++) text[at + i] = s.charCodeAt(i);
      textAt += n;
      return [at, n];
    }
    // the card's pixels: the canvas shows the card at any size (the worker draws it at the screen's pixels: hz.scale), inside
    // its border
    let cardW = canvas.width, cardH = canvas.height;
    function at(e) {
      const r = canvas.getBoundingClientRect(), w = canvas.clientWidth || r.width, h = canvas.clientHeight || r.height;
      return [Math.floor((e.clientX - r.left - canvas.clientLeft) * cardW / w), Math.floor((e.clientY - r.top - canvas.clientTop) * cardH / h)];
    }
    // the pointer on the card, and on the palettes floating over the page (their places in the card's coordinates too, also
    // outside it): held, it stays theirs until it is let go (a drag goes on outside them)
    // (the press's moves and release are also taken from the whole window: a palette moved in the page while it is dragged,
    // or a pointer let go off the card, would lose them)
    let pressing = false, pressPointer = null;
    // the fingers on the card (INPUT-TOUCH-PWA-SPEC-ja.md §4.1, WebHost.touches): after the pads, a count and up to 10 of
    // id, x, y (card pixels); then the touch controls' state (CONTROLS: the list's version, the buttons, the stick x, y x 10000).
    // The first finger is the mouse as well, as before
    const TOUCH = RING + RING_SIZE * EVENT_WORDS + 11, CONTROLS = TOUCH + 31, fingers = new Map();
    function writeFingers() {
      const list = [...fingers.values()].slice(0, 10);
      list.forEach((f, i) => { Atomics.store(shared, TOUCH + 1 + i * 3, f.id); Atomics.store(shared, TOUCH + 2 + i * 3, f.x); Atomics.store(shared, TOUCH + 3 + i * 3, f.y); });
      Atomics.store(shared, TOUCH, list.length);
      wake();
    }
    function fingerDown(e) {
      if (e.pointerType !== "touch") return;
      const used = new Set([...fingers.values()].map((f) => f.id));
      let id = 1; while (used.has(id)) id++;
      const [x, y] = at(e);
      fingers.set(e.pointerId, { id, x, y });
      writeFingers();
    }
    window.addEventListener("pointermove", (e) => {
      const f = fingers.get(e.pointerId);
      if (!f) return;
      const [x, y] = at(e);
      if (x !== f.x || y !== f.y) { f.x = x; f.y = y; writeFingers(); }
    });
    for (const k of ["pointerup", "pointercancel"]) window.addEventListener(k, (e) => { if (fingers.delete(e.pointerId)) writeFingers(); });
    // (in the Apple app the window's focus comes and goes with each pinch on visionOS - a blur at every tap, the press cancelled
    // and the game paused (pauseWhenInactive) while the fingers were together: the 3D stood still at each tap, 2026-12-03
    // device check - so there a window blur is not the page in the back; the page hidden still is: player.html inBack)
    const blurMeansBack = !self.hzNativeImmersive;
    if (blurMeansBack) window.addEventListener("blur", () => { if (fingers.size) { fingers.clear(); writeFingers(); } });
    const release = (e) => {
      if (!pressing || (pressPointer !== null && e.pointerId !== undefined && e.pointerId !== pressPointer)) return;
      pressing = false; pressPointer = null;
      const [x, y] = at(e);
      Atomics.store(shared, MOUSE_X, x); Atomics.store(shared, MOUSE_Y, y);
      Atomics.store(shared, MODS, mods(e)); Atomics.store(shared, BUTTONS, 0);
      event(EV.UP, x, y, 0, 0, e.detail);
    };
    // a press the page lost (the browser cancelled the pointer, the window lost the focus while it was held, or the pointer
    // came back with the button already up: let go where the page did not see it) ends as a cancelled release, -1: where the
    // pointer was last, no mouseUp and no drop (Drag and Drop 1.1: Command-Tab while dragging a line left the mouse down, its
    // mouseStillDown running, until the next click)
    const cancelPress = (e) => {
      if (!pressing || (e && e.pointerId !== undefined && pressPointer !== null && e.pointerId !== pressPointer)) return;
      pressing = false; pressPointer = null;
      Atomics.store(shared, BUTTONS, 0);
      event(EV.UP, Atomics.load(shared, MOUSE_X), Atomics.load(shared, MOUSE_Y), 0, 0, -1);
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", cancelPress);
    if (blurMeansBack) window.addEventListener("blur", cancelPress);
    window.addEventListener("pointermove", (e) => {
      if (!pressing || (pressPointer !== null && e.pointerId !== pressPointer)) return;
      if (e.buttons === 0 && e.pointerType === "mouse") { cancelPress(); return; }
      const [x, y] = at(e);
      Atomics.store(shared, MOUSE_X, x); Atomics.store(shared, MOUSE_Y, y);
      wake();
    });
    function pointerTarget(el, own) {
      el.addEventListener("pointerdown", (e) => {
        if (own && e.target !== el) return;
        if (!own) fingerDown(e);
        // a second finger is a finger only: the mouse stays the first one's. In the Apple app on Vision Pro (one pinch at a
        // time) a new pinch while the last is still held means the last one's release was lost: it is let go and this one is
        // the mouse (after card 07 of 3D Feature Lab no pinch reached the card's buttons any more, 2026-12-03 device check)
        if (pressing && e.pointerType === "touch") {
          if (!window.hzNativeImmersive) { e.preventDefault(); return; }
          console.warn("press #" + pressPointer + " never let go: released for #" + e.pointerId);
          if (fingers.delete(pressPointer)) writeFingers();
          cancelPress();
        }
        try { el.setPointerCapture(e.pointerId); } catch (err) {}
        pressing = true; pressPointer = e.pointerId;
        const [x, y] = at(e);
        Atomics.store(shared, MOUSE_X, x); Atomics.store(shared, MOUSE_Y, y);
        Atomics.store(shared, MODS, mods(e)); Atomics.store(shared, BUTTONS, 1);
        event(EV.DOWN, x, y, 0, 0, e.detail);
        e.preventDefault();
        focusKeys(typingAt(x, y));
      });
      el.addEventListener("pointerup", release);
      // leaving the card: the pointer's place outside it (the part it was over gets mouseLeave)
      el.addEventListener("pointerleave", (e) => {
        const [x, y] = at(e);
        Atomics.store(shared, MOUSE_X, x); Atomics.store(shared, MOUSE_Y, y);
        wake();
      });
      el.addEventListener("pointermove", (e) => {
        const [x, y] = at(e);
        Atomics.store(shared, MOUSE_X, x); Atomics.store(shared, MOUSE_Y, y);
        Atomics.store(shared, MODS, mods(e));
        wake();
      });
    }
    pointerTarget(canvas);
    // the page round the card (opts.desktop: the elements whose own presses are the screen outside the card window): a press
    // there reaches the player at its place off the card, as a click on HyperCard's desktop does: the mouseClick of a running
    // handler (HyperPiece 2's card wobble ends on a click though the card has gone off the page)
    for (const el of [].concat(opts.desktop || [])) pointerTarget(el, true);
    // HyperCard's palettes as windows of their own over the page (the player sends them: PlayerHost.floatingWindows), where
    // they may leave the card as palettes beside the card window do on the desktop; at the card's scale, front last
    const layer = document.createElement("div");
    layer.className = "hz-palettes";
    Object.assign(layer.style, { position: "fixed", left: "0", top: "0", width: "0", height: "0", zIndex: "5" });
    document.body.appendChild(layer);
    const floats = new Map();
    function placeFloats() {
      const r = canvas.getBoundingClientRect(), cw = canvas.clientWidth || r.width;
      if (!cw || !cardW) return;
      const s = cw / cardW, ox = r.left + canvas.clientLeft, oy = r.top + canvas.clientTop;
      // the page's window in card coordinates (shared words 11, 15: two 16-bit halves each): where a palette may go
      const clamp = (v) => Math.max(-32768, Math.min(32767, v));
      const pack = (a, b) => ((clamp(a) & 0xFFFF) << 16) | (clamp(b) & 0xFFFF);
      const vw = document.documentElement.clientWidth || innerWidth, vh = document.documentElement.clientHeight || innerHeight;
      Atomics.store(shared, SCREEN_TL, pack(Math.ceil(-ox / s), Math.ceil(-oy / s)));
      Atomics.store(shared, SCREEN_BR, pack(Math.floor((vw - ox) / s), Math.floor((vh - oy) / s)));
      for (const f of floats.values()) {
        Object.assign(f.el.style, { left: (ox + f.x * s) + "px", top: (oy + f.y * s) + "px", width: (f.w * s) + "px", height: (f.h * s) + "px" });
      }
    }
    window.addEventListener("resize", () => placeFloats());
    // the browser may throw canvases' pixels away while the page is hidden (graphics memory): shown again, the card is asked
    // for again (shared word 14) and the palettes are put back from their pictures (HyperPiece 2: the card and its palette
    // were white after the pane had been hidden, until something on the card changed)
    const redrawAll = () => {
      Atomics.add(shared, REDRAW, 1); wake();
      for (const f of floats.values()) if (f.image) { try { f.el.getContext("2d").putImageData(f.image, 0, 0); } catch (e) {} }
    };
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") redrawAll(); });
    window.addEventListener("pageshow", redrawAll);
    canvas.addEventListener("contextrestored", redrawAll);
    // the wheel: card pixels down (a scrolling field under the pointer scrolls), what is left of a pixel kept for the next
    let wheelRest = 0;
    canvas.addEventListener("wheel", (e) => {
      const r = canvas.getBoundingClientRect(), h = canvas.clientHeight || r.height;
      const px = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * cardH : e.deltaY * cardH / h;
      wheelRest += px;
      const n = Math.trunc(wheelRest);
      e.preventDefault();
      if (n === 0) return;
      wheelRest -= n;
      const [x, y] = at(e);
      event(EV.WHEEL, x, y, 0, 0, n);
    }, { passive: false });
    // Keys go to an invisible text area over the card: plain keys arrive as keydown (sent at once, the text area never
    // changes), text from an input method (Japanese), dictation or pasting arrives as input/compositionend and is sent
    // one character at a time, as if typed
    let keyTarget = opts.keyTarget;
    if (!keyTarget) {
      keyTarget = document.createElement("textarea");
      keyTarget.setAttribute("aria-label", "Keyboard input for the stack");
      keyTarget.autocapitalize = "off"; keyTarget.spellcheck = false; keyTarget.autocomplete = "off";
      Object.assign(keyTarget.style, { position: "absolute", opacity: "0", width: "1px", height: "1em", padding: "0", border: "0",
        resize: "none", overflow: "hidden", pointerEvents: "none", left: "0", top: "0" });
      (canvas.parentNode || document.body).insertBefore(keyTarget, canvas.nextSibling);
      if (getComputedStyle(canvas.parentNode).position === "static") canvas.parentNode.style.position = "relative";
    }
    // A touch screen (Apple Vision Pro, an iPad, a phone) shows its keyboard for the key area only for a tap on a field that
    // takes typing: a tap anywhere else focuses it for a hardware keyboard with the screen's keyboard kept away
    // (inputmode none). Vision Pro's keyboard came and went with every pinch on the card, and was up when VR began
    // (the Apple app's WKWebView on Vision Pro showed its keyboard for every pinch all the same, inputmode none or not: the
    // window lost the focus with it and the press was cancelled - no click, 2026-12-03 device check. A read-only key area
    // brings no keyboard and still has a hardware keyboard's keys)
    const touchKeys = navigator.maxTouchPoints > 0 && "inputMode" in keyTarget;
    if (touchKeys) { keyTarget.inputMode = "none"; keyTarget.readOnly = true; }
    const focusKeys = (typing) => {
      try {
        if (touchKeys && typing !== undefined && keyTarget.inputMode !== (typing ? "text" : "none")) {
          if (document.activeElement === keyTarget) keyTarget.blur();
          keyTarget.inputMode = typing ? "text" : "none";
          keyTarget.readOnly = !typing;
        }
        keyTarget.focus({ preventScroll: true });
      } catch (e) {}
    };
    /** a card point (card pixels) on a field that takes typing (the page's ARIA layer: its textboxes) */
    function typingAt(x, y) {
      if (!touchKeys || !accessCard.w) return false;
      const ax = x * accessCard.w / cardW, ay = y * accessCard.h / cardH;
      return accessParts.some((p) => p.kind === "textbox" && !p.in3d && ax >= p.left && ay >= p.top && ax < p.left + p.width && ay < p.top + p.height);
    }
    function typed() {
      const s = keyTarget.value || "";
      if (keyTarget.value !== undefined) keyTarget.value = "";
      for (const c of s) {
        const cp = c.codePointAt(0);
        if (cp === 10 || cp === 13) event(EV.KEY_DOWN, 0, 0, 13, 13, 0);
        else event(EV.KEY_DOWN, 0, 0, 0, cp, 0);
      }
    }
    // with a key: 1 on the keypad, 2 the left one, 4 the right one (shift, option, control, command), 8 off the Mac
    // (control is command too there, as on the desktop)
    const offMac = !/Mac|iPhone|iPad/.test(navigator.platform);
    function keyExtra(e) { return (e.location === 3 ? 1 : 0) | (e.location === 1 ? 2 : 0) | (e.location === 2 ? 4 : 0) | (offMac ? 8 : 0); }
    // a key's browser key code by its place on the keyboard (KeyboardEvent.code), for a key the input method took (229)
    const PLACE_CODES = { Space: 32, Enter: 13, NumpadEnter: 13, Tab: 9, Backspace: 8, Delete: 46, Escape: 27, ArrowLeft: 37,
      ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Minus: 189, Equal: 187, BracketLeft: 219, BracketRight: 221, Backslash: 220,
      IntlYen: 220, Semicolon: 186, Quote: 222, Comma: 188, Period: 190, Slash: 191, IntlRo: 191, Backquote: 192,
      NumpadAdd: 107, NumpadSubtract: 109, NumpadMultiply: 106, NumpadDivide: 111, NumpadDecimal: 110 };
    function codeOfPlace(place) {
      if (!place) return 0;
      let m = /^Key([A-Z])$/.exec(place); if (m) return m[1].charCodeAt(0);
      m = /^Digit([0-9])$/.exec(place); if (m) return 48 + +m[1];
      m = /^Numpad([0-9])$/.exec(place); if (m) return 96 + +m[1];
      return PLACE_CODES[place] || 0;
    }
    let composing = false;
    keyTarget.addEventListener("compositionstart", () => { composing = true; });
    keyTarget.addEventListener("compositionend", () => { composing = false; typed(); });
    keyTarget.addEventListener("input", (e) => { if (!composing && !e.isComposing) typed(); });
    // A Mac browser tells no keyup for a key let go while Command is down (the key-polling externals, KStealKeyX, would see
    // it held on): such a key counts as held while its auto-repeat keeps coming, and up when Command is let go. The waits
    // are learnt from the repeats seen (the user's Keyboard settings); macOS repeats only the last key pressed, so a key
    // pressed before it stays held until Command is let go
    const cmdKeys = new Map(); // keyCode -> {extra, timer, at, repeats}
    let cmdFirstWait = 600, cmdRepeatWait = 150;
    const isModifier = (e) => ["Meta", "OS", "Shift", "Alt", "Control", "CapsLock", "Fn", "AltGraph"].includes(e.key);
    function cmdUntrack(code) { const k = cmdKeys.get(code); if (k) { clearTimeout(k.timer); cmdKeys.delete(code); } return k; }
    function cmdRelease(code) { const k = cmdUntrack(code); if (k) event(EV.KEY_UP, 0, 0, code, 0, k.extra); }
    function cmdReleaseAll() { for (const code of [...cmdKeys.keys()]) cmdRelease(code); }
    function cmdTrack(e) {
      const code = e.keyCode, now = performance.now();
      let k = cmdKeys.get(code);
      if (k && e.repeat) {
        const gap = now - k.at;
        if (k.repeats === 0) cmdFirstWait = Math.max(300, Math.min(2500, gap * 1.3 + 60));
        else cmdRepeatWait = Math.max(100, Math.min(1000, gap * 2.5 + 40));
        k.repeats++;
        clearTimeout(k.timer);
      } else {
        cmdUntrack(code);
        for (const o of cmdKeys.values()) { clearTimeout(o.timer); o.timer = 0; } // their repeat stops now
        k = { extra: keyExtra(e), repeats: 0 };
        cmdKeys.set(code, k);
      }
      k.at = now;
      k.timer = setTimeout(() => cmdRelease(code), k.repeats ? cmdRepeatWait : cmdFirstWait);
    }
    keyTarget.addEventListener("keydown", (e) => {
      Atomics.store(shared, MODS, mods(e));
      // the input method has it (Japanese input on: every letter comes as 229 "Process"); the key is still held, as GetKeys
      // sees it on a Mac whatever the input method, so the key-polling externals get it by its place (LUTIA's KStealKeyX
      // Z and X did nothing with Japanese input on, the arrows worked): extra 16 = held only, no keyDown
      if (composing || e.isComposing || e.key === "Process" || e.keyCode === 229) {
        const code = e.keyCode && e.keyCode !== 229 ? e.keyCode : codeOfPlace(e.code);
        if (code) event(EV.KEY_DOWN, 0, 0, code, 0, keyExtra(e) | 16);
        return;
      }
      if (!offMac && !isModifier(e)) { if (e.metaKey) cmdTrack(e); else cmdUntrack(e.keyCode); }
      // Command-period stops a running handler, as in HyperCard
      if ((e.metaKey || e.ctrlKey) && e.key === ".") { Atomics.store(shared, ABORT, 1); wake(); e.preventDefault(); return; }
      const ch = e.key.length === 1 || [...e.key].length === 1 ? e.key.codePointAt(0) : 0;
      event(EV.KEY_DOWN, 0, 0, e.keyCode, ch, keyExtra(e));
      if (ch || ["Enter", "Tab", "Backspace", "Delete", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Escape"].includes(e.key)) e.preventDefault();
    });
    keyTarget.addEventListener("keyup", (e) => {
      Atomics.store(shared, MODS, mods(e));
      if (e.key === "Meta" || e.key === "OS") cmdReleaseAll();
      const code = e.keyCode && e.keyCode !== 229 ? e.keyCode : codeOfPlace(e.code);
      if (e.key !== "Meta" && e.key !== "OS") cmdUntrack(code);
      if (code) event(EV.KEY_UP, 0, 0, code, 0, keyExtra(e)); // (also while composing: the key held for the externals is let go)
    });
    // the keys held (the key-polling externals): released all at once when the page loses the keyboard
    // (the modifiers too: one let go in another window or program never tells this page, and the shiftKey stayed down
    // until the next key or pointer event here - the Keyboard stack check, Nov 13)
    // (in a VR session, xr.js's api.inXr, the page is still in front: the keys let go, the game going on - VR-SPEC-ja.md §9.6)
    const releaseAll = () => {
      for (const code of [...cmdKeys.keys()]) cmdUntrack(code); Atomics.store(shared, MODS, 0); event(EV.KEY_UP, 0, 0, -1, 0, 0);
      if (api.inXr) event(EV.KEY_DOWN, 0, 0, -1, 0, 0);
    };
    if (blurMeansBack) { keyTarget.addEventListener("blur", releaseAll); window.addEventListener("blur", releaseAll); }

    const handlers = opts.handlers || {};
    // set the cursor (PlayerUiHost.showCursor): HyperCard's cursor over the card while the handlers run, a CSS cursor (the
    // stack's own as an image at its hot spot); empty: the page's own again
    handlers.cursor = handlers.cursor || ((m) => { canvas.style.cursor = m.text || ""; });
    // Screen readers (VoiceOver, NVDA): the card's buttons and fields as elements of their own over the canvas, at their places,
    // with HyperCard's names (PartAccess.cardText: name, else tooltip, else contents, else "Card button 3"). They are seen and
    // not hit: the pointer still reaches the canvas through them. A reader's activation (VO-Space, Enter) clicks the part's
    // middle as a click would; then the keys are the stack's again (a field clicked into is typed in). opts.access === false
    // leaves them out
    const accessLayer = document.createElement("div");
    accessLayer.className = "hz-access";
    accessLayer.setAttribute("role", "group");
    accessLayer.setAttribute("aria-roledescription", "card");
    Object.assign(accessLayer.style, { position: "absolute", left: "0", top: "0", width: "0", height: "0", overflow: "visible",
      pointerEvents: "none", color: "transparent", background: "transparent", zIndex: "1" });
    const accessLive = document.createElement("div"); // the card gone to, said when it changes
    accessLive.setAttribute("aria-live", "polite");
    Object.assign(accessLive.style, { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" });
    if (opts.access !== false) {
      (canvas.parentNode || document.body).insertBefore(accessLayer, canvas.nextSibling);
      accessLayer.parentNode.insertBefore(accessLive, accessLayer.nextSibling);
      if (accessLayer.parentNode !== document.body && getComputedStyle(accessLayer.parentNode).position === "static") accessLayer.parentNode.style.position = "relative";
    }
    let accessCard = { w: 0, h: 0, number: "" }, accessParts = [];
    function placeAccess() {
      if (!accessCard.w) return;
      const s = (canvas.clientWidth || canvas.getBoundingClientRect().width) / accessCard.w;
      accessLayer.style.left = (canvas.offsetLeft + canvas.clientLeft) + "px";
      accessLayer.style.top = (canvas.offsetTop + canvas.clientTop) + "px";
      accessLayer.style.width = accessCard.w * s + "px"; accessLayer.style.height = accessCard.h * s + "px";
      for (const p of accessParts) Object.assign(p.el.style, { left: p.left * s + "px", top: p.top * s + "px", width: Math.max(1, p.width * s) + "px", height: Math.max(1, p.height * s) + "px" });
    }
    // a click at a place on the card (card points), as the pointer would make it
    function accessClick(x, y) {
      if (!accessCard.w) return;
      const k = cardW / accessCard.w, cx = Math.round(x * k), cy = Math.round(y * cardH / accessCard.h);
      Atomics.store(shared, MOUSE_X, cx); Atomics.store(shared, MOUSE_Y, cy); Atomics.store(shared, MODS, 0);
      Atomics.store(shared, BUTTONS, 1); event(EV.DOWN, cx, cy, 0, 0, 1);
      setTimeout(() => { Atomics.store(shared, BUTTONS, 0); event(EV.UP, cx, cy, 0, 0, 1); focusKeys(typingAt(cx, cy)); }, 80);
    }
    function accessElement(role) {
      const el = document.createElement("div");
      Object.assign(el.style, { position: "absolute", overflow: "hidden", margin: "0", padding: "0", border: "0", font: "1px/1 sans-serif",
        color: "transparent", background: "transparent", pointerEvents: "none", whiteSpace: "pre-wrap" });
      el.addEventListener("click", (e) => {
        const p = el.hzPart; if (!p) return;
        e.preventDefault(); e.stopPropagation();
        accessClick(p.left + p.width / 2, p.top + p.height / 2);
      });
      el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); el.click(); } });
      return el;
    }
    const ACCESS_ROLES = { button: "button", popup: "button", checkbox: "checkbox", radio: "radio", textbox: "textbox", list: "listbox", text: "" };
    function accessShow(text) {
      const lines = (text || "").split("\n").filter((l) => l.length);
      const head = lines.length && lines[0].startsWith("C\t") ? lines.shift().split("\t") : null;
      if (!head) { accessLayer.replaceChildren(); accessParts = []; accessCard.w = 0; return; }
      accessLayer.setAttribute("aria-label", head[1] + " (" + head[2] + " / " + head[3] + ")");
      if (accessCard.number && accessCard.number !== head[2] + "/" + head[1]) accessLive.textContent = head[1];
      accessCard = { w: +head[4] || cardW, h: +head[5] || cardH, number: head[2] + "/" + head[1] };
      const next = [];
      lines.forEach((line, i) => {
        const [kind, left, top, width, height, name, desc, state, value, lineH, scroll] = line.split("\t");
        if (!(kind in ACCESS_ROLES)) return; // (scroll bars: nothing a reader can do with them here)
        const old = accessParts[next.length];
        const el = old && old.kind === kind ? old.el : accessElement(kind);
        const p = { kind, el, left: +left, top: +top, width: +width, height: +height, name, lineH: +lineH || 16, scroll: +scroll || 0,
          in3d: !!state && state.includes("3") };
        el.hzPart = p;
        const role = ACCESS_ROLES[kind];
        if (role) el.setAttribute("role", role); else el.removeAttribute("role");
        if (kind !== "text") el.setAttribute("aria-label", kind === "popup" && value ? name + ": " + value : name); else el.removeAttribute("aria-label");
        if (desc) el.setAttribute("aria-description", desc); else el.removeAttribute("aria-description");
        el.tabIndex = -1;
        if (kind === "popup") el.setAttribute("aria-haspopup", "menu");
        if (kind === "checkbox" || kind === "radio") el.setAttribute("aria-checked", state && state[0] === "1" ? "true" : "false");
        else if (kind === "button" && state && (state[0] === "1" || state[0] === "0")) el.setAttribute("aria-pressed", state[0] === "1" ? "true" : "false");
        else el.removeAttribute("aria-pressed");
        if (state && state.includes("d")) el.setAttribute("aria-disabled", "true"); else el.removeAttribute("aria-disabled");
        const fieldText = (value || "").split("\u001f");
        if (kind === "textbox") {
          el.setAttribute("aria-multiline", "true");
          if (el.textContent !== fieldText.join("\n")) el.textContent = fieldText.join("\n");
        } else if (kind === "text") {
          if (el.textContent !== fieldText.join("\n")) el.textContent = fieldText.join("\n");
        } else if (kind === "list") {
          // a list field: a line each, a click on the line chooses it (as HyperCard's list field takes a click on it)
          const items = fieldText.filter((t, n) => t.length || n < fieldText.length - 1);
          const have = [...el.children];
          items.forEach((t, n) => {
            let o = have[n];
            if (!o) {
              o = document.createElement("div"); o.setAttribute("role", "option");
              o.addEventListener("click", (e) => {
                e.preventDefault(); e.stopPropagation();
                const q = el.hzPart, row = +o.dataset.line;
                accessClick(q.left + q.width / 2, Math.min(q.top + q.height - 1, q.top + 4 + (row + 0.5) * q.lineH - q.scroll));
              });
              el.appendChild(o);
            }
            o.dataset.line = n;
            if (o.textContent !== t) o.textContent = t;
          });
          for (let n = items.length; n < have.length; n++) have[n].remove();
        } else if (el.textContent) el.textContent = "";
        if (el.parentNode !== accessLayer || accessLayer.children[next.length] !== el) accessLayer.insertBefore(el, accessLayer.children[next.length] || null);
        next.push(p);
      });
      while (accessLayer.children.length > next.length) accessLayer.lastChild.remove();
      accessParts = next;
      placeAccess();
    }
    handlers.access = handlers.access || ((m) => accessShow(m.text));
    handlers.windows = handlers.windows || ((m) => {
      const seen = new Set(), order = [];
      for (const w of m.list) {
        seen.add(w.id);
        let f = floats.get(w.id);
        if (!f) {
          const el = document.createElement("canvas");
          el.setAttribute("aria-label", "Palette");
          Object.assign(el.style, { position: "absolute", imageRendering: "pixelated", touchAction: "none", boxShadow: "0 2px 8px rgba(0,0,0,.25)" });
          pointerTarget(el);
          f = { el };
          const ff = f;
          el.addEventListener("contextrestored", () => { if (ff.image) ff.el.getContext("2d").putImageData(ff.image, 0, 0); });
          floats.set(w.id, f);
        }
        f.x = w.x; f.y = w.y; f.w = w.w; f.h = w.h;
        if (w.data) {
          f.el.width = w.w; f.el.height = w.h;
          const c = f.el.getContext("2d"), img = c.createImageData(w.w, w.h), d = img.data, a = w.data;
          for (let i = 0, j = 0; i < a.length; i++, j += 4) { const v = a[i]; d[j] = (v >> 16) & 255; d[j + 1] = (v >> 8) & 255; d[j + 2] = v & 255; d[j + 3] = (v >>> 24) & 255; }
          c.putImageData(img, 0, 0);
          f.image = img; // (kept: put back when the browser threw the canvas's pixels away)
        }
        order.push(f.el);
      }
      for (const [id, f] of floats) if (!seen.has(id)) { f.el.remove(); floats.delete(id); }
      // in the list's order, the front one last; the elements stay put when it is the same (moving one in the page ends a
      // drag's pointer capture)
      const now = [...layer.children];
      if (now.length !== order.length || order.some((el, i) => now[i] !== el)) for (const el of order) layer.appendChild(el);
      placeFloats();
    });
    // the player's own bindings, kept in this browser for this page and stack (INPUT-TOUCH-PWA-SPEC-ja.md §3.5)
    const actionsKey = "hz-actions:" + location.pathname + ":" + (opts.name || "");
    function playerActionsKept() { try { return localStorage.getItem(actionsKey) || ""; } catch (e) { return ""; } }
    function keepPlayerActions(text) { try { if (text) localStorage.setItem(actionsKey, text); else localStorage.removeItem(actionsKey); } catch (e) {} }
    // the player's "don't shake the screen", kept in this browser for this page and stack (TILE-PARTICLE-CAMERA-RUBY-SPEC-ja.md §5.2)
    const shakeKey = "hz-noshake:" + location.pathname + ":" + (opts.name || "");
    function noShakeKept() { try { return localStorage.getItem(shakeKey) === "1"; } catch (e) { return false; } }
    // the player's "show text at once" (the typewriter, TILE-PARTICLE-CAMERA-RUBY-SPEC-ja.md §6.4), kept the same way
    const instantKey = "hz-instanttext:" + location.pathname + ":" + (opts.name || "");
    // the player's "tone down flashy effects" (PARTICLE-3D-SPEC-ja.md §7.3), kept the same way
    const calmKey = "hz-calmeffects:" + location.pathname + ":" + (opts.name || "");
    function calmKept() { try { return localStorage.getItem(calmKey) === "1"; } catch (e) { return false; } }
    function instantTextKept() { try { return localStorage.getItem(instantKey) === "1"; } catch (e) { return false; } }
    const api = {
      shared, text, worker, event, wake,
      /** the stack shook the screen (hzshakes): the Controls panel offers "don't shake" */
      shakes: false,
      noShake: noShakeKept(),
      setNoShake(on) {
        api.noShake = !!on;
        try { if (on) localStorage.setItem(shakeKey, "1"); else localStorage.removeItem(shakeKey); } catch (e) {}
        event(EV.NO_SHAKE, on ? 1 : 0, 0, 0, 0, 0);
      },
      /** the card showed 3D particles (hzparticles): the Controls panel offers "tone down flashy effects" */
      particles: false,
      calmEffects: calmKept(),
      setCalmEffects(on) {
        api.calmEffects = !!on;
        try { if (on) localStorage.setItem(calmKey, "1"); else localStorage.removeItem(calmKey); } catch (e) {}
        event(EV.CALM_EFFECTS, on ? 1 : 0, 0, 0, 0, 0);
      },
      /** the stack revealed text (hzreveals): the Controls panel offers "show text at once" */
      reveals: false,
      instantText: instantTextKept(),
      setInstantText(on) {
        api.instantText = !!on;
        try { if (on) localStorage.setItem(instantKey, "1"); else localStorage.removeItem(instantKey); } catch (e) {}
        event(EV.INSTANT_TEXT, on ? 1 : 0, 0, 0, 0, 0);
      },
      /** a key of the page's virtual game pad pressed or let go, as the keyboard's would be (the browser's key code, the
       *  character, the modifier bit it holds (1 shift, 2 option, 4 command, 8 control), 1 for the keypad): the stack's
       *  key-polling externals (KStealKeyX, GetKeys) see it held, keyDown and arrowKey come as for a key */
      /** VR (xr.js): what the page keeps of the 3D for it (scene3d.js's xr), null before the first scene */
      scene3dXr: () => (scene3d && scene3d.xr) || null,
      /** a VR pointer's ray (PlayerHost.RAY): the phase (1 press, 2 release, 3 move, 4 gone), origin and direction in the scene */
      xrRay(phase, o, d) {
        const w = Atomics.load(shared, RING_WRITE), r = Atomics.load(shared, RING_READ);
        if (w - r >= RING_SIZE) return;
        const b = RING + (w % RING_SIZE) * EVENT_WORDS, f = new Float32Array(6), bits = new Int32Array(f.buffer);
        f.set([o[0], o[1], o[2], d[0], d[1], d[2]]);
        shared[b] = EV.RAY; shared[b + 1] = phase;
        for (let i = 0; i < 6; i++) shared[b + 2 + i] = bits[i];
        Atomics.store(shared, RING_WRITE, w + 1);
        wake();
      },
      /** a VR pointer held down or let go (what the mouse button reads while it is the pointer) */
      xrPress(down) { Atomics.store(shared, BUTTONS, down ? 1 : 0); },
      /** a VR pointer on the card's panel (xr.js), as the mouse on the card: phase (1 press, 2 release, 3 move), the place
       *  as a fraction of the card's width and height */
      xrMouse(phase, u, v) {
        const x = Math.max(0, Math.min(cardW - 1, Math.floor(u * cardW))), y = Math.max(0, Math.min(cardH - 1, Math.floor(v * cardH)));
        Atomics.store(shared, MOUSE_X, x); Atomics.store(shared, MOUSE_Y, y);
        if (phase === 1) { Atomics.store(shared, BUTTONS, 1); event(EV.DOWN, x, y, 0, 0, 1); }
        else if (phase === 2) { Atomics.store(shared, BUTTONS, 0); event(EV.UP, x, y, 0, 0, 1); }
        else wake();
      },
      /** the card's buttons and fields as the ARIA layer has them, in the pixels of a w x h picture of the card (xr.js: the
       *  panel's layers, drawn at the page's scale x devicePixelRatio - not the card's own pixels; a pinch near one is on it) */
      xrParts(w, h) {
        if (!accessCard.w) return [];
        const kx = (w || cardW) / accessCard.w, ky = (h || cardH) / accessCard.h;
        return accessParts.filter((p) => !p.in3d).map((p) => ({ kind: p.kind, x: p.left * kx, y: p.top * ky, w: p.width * kx, h: p.height * ky }));
      },
      /** the card drawn again whole (xr.js: its layers for the panel at a session's start) */
      redraw() { Atomics.add(shared, REDRAW, 1); wake(); },
      /** a VR session's hook: each frame of the card (its layers before the page's canvases take them), and the canvas size */
      xrLayers: null,
      /** the touch controls the page shows for the list of this version: the buttons held (bits in the list's order) and the
       *  stick (-1 to 1 each way) (INPUT-TOUCH-PWA-SPEC-ja.md §4.2) */
      /** the app's hand pad as a game controller: {x, y, bits} or null (player.html hzHandPad; read by pads() each frame) */
      handPad: null,
      touchControl(version, buttons, sx, sy) {
        Atomics.store(shared, CONTROLS, version); Atomics.store(shared, CONTROLS + 1, buttons);
        Atomics.store(shared, CONTROLS + 2, Math.round(Math.max(-1, Math.min(1, sx)) * 10000)); Atomics.store(shared, CONTROLS + 3, Math.round(Math.max(-1, Math.min(1, sy)) * 10000));
        wake();
      },
      /** the page in the back or in front again (hidden, held the wrong way round: INPUT-TOUCH-PWA-SPEC-ja.md §5.3): the
       *  game stands still while the stack's pauseWhenInactive says so, as when the window is in the back on the desktop */
      setInBack(back) { event(back ? EV.KEY_UP : EV.KEY_DOWN, 0, 0, -1, 0, 0); },
      /** the games' save data the page holds (key "<saveId>/<slot>" → JSON), the stack's save id once it uses them, and the
       *  Save panel's import and delete (sent to the player: it writes, the page keeps) (SAVE-INSPECT-SPEC-ja.md §3.3) */
      saves: new Map(saves.map((s) => [s.key, s.json])),
      saveId: null,
      importSave(slot, json) { api.sendText(EV.SAVE_IMPORT, slot + "\n" + json); },
      deleteSave(slot) { api.sendText(EV.SAVE_DELETE, slot); },
      /** the stack's actions for the Controls panel: {author, player, read} (lines; hzactions) */
      actions: null,
      /** the player's own bindings changed (the Controls panel): kept in this browser and given to the player at once */
      setPlayerActions(text) {
        keepPlayerActions(text);
        api.sendText(EV.ACTIONS, text || ""); // (the worker reads only the shared memory while it runs: PlayerHost.PLAYER_ACTIONS)
        if (api.actions) { api.actions.player = text; window.dispatchEvent(new CustomEvent("hzactions", { detail: api.actions })); }
      },
      /** the touch controls the stack asks for now: {version, text} (the page's touch controls take them: hztouchcontrols) */
      touchControls: null,
      padKey(down, code, ch, mod, keypad) {
        if (mod) Atomics.store(shared, MODS, down ? Atomics.load(shared, MODS) | mod : Atomics.load(shared, MODS) & ~mod);
        event(down ? EV.KEY_DOWN : EV.KEY_UP, 0, 0, code, down ? ch : 0, (keypad ? 1 : 0) | (mod ? 2 : 0));
      },
      /** the file the user picked in an answer file dialog (Upload…), read a piece at a time as the worker asks */
      uploading: null,
      /** a reply to a dialog the worker asked for: the button's number (1-based), the text (ask) */
      reply(button, s) {
        Atomics.store(shared, REPLY_LENGTH, putText(s || ""));
        Atomics.store(shared, REPLY_BUTTON, button);
        Atomics.store(shared, REPLY_READY, 1);
        wake();
      },
      /** a line typed into the message box (Return) or a menu item chosen: the text goes in the text area */
      // (the text's place goes as the event's keyCode, its length as extra: PlayerHost.eventText)
      sendText(type, s) { const [at, n] = putEventText(s); event(type, 0, 0, at, 0, n); },
      /** the modifier keys held as an event of the page's own (a menu item clicked) has them: the optionKey a menuMsg asks for
       *  (Window Tools: Option-choosing an open stack closes it), though the keyboard was the open menu's then */
      modifiers(e) { Atomics.store(shared, MODS, mods(e)); },
      /** the keyboard to the stack (after a dialog or the message box) */
      focus: focusKeys,
      /** the card's size in its own pixels (from the frames) */
      cardSize: () => [cardW, cardH],
      /** the card shown at that many screen pixels a card pixel: the worker draws it again at that size */
      setScale(s) {
        const v = Math.max(100, Math.min(16000, Math.round(s * 1000)));
        if (Atomics.load(shared, SCALE) === v) return;
        Atomics.store(shared, SCALE, v); wake();
      },
      EV,
    };
    // a frame with nothing in it: the worker's card canvas (on the graphics card when the card is shown larger) can lose its
    // graphics with its context not lost and no event, as the worker never yields (Royal Game of Ur: after some minutes with
    // the page out of sight every frame came empty, the card fully transparent while the game went on). A card frame is
    // never transparent all over (the card is opaque), so the page looks, once a second at most (a read of the frame
    // made small), and tells the worker (shared word 14 by CANVAS_LOST: worker.js canvasLost), which makes its canvases
    // again and draws the card
    const CANVAS_LOST = 1 << 20;
    let blankChecked = 0, blankCanvas = null, blankWarned = false, blankLater = 0;
    function isBlank(image) {
      if (!blankCanvas) blankCanvas = new OffscreenCanvas(8, 8);
      const c = blankCanvas.getContext("2d", { willReadFrequently: true });
      c.clearRect(0, 0, 8, 8); c.imageSmoothingEnabled = true; c.drawImage(image, 0, 0, 8, 8);
      const d = c.getImageData(0, 0, 8, 8).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] !== 0) return false;
      return true;
    }
    function blankFrame(bitmap) {
      const now = performance.now();
      // a frame inside the second after a look: the card as shown is looked at once that second is over. The frame drawn on
      // the canvas made again came empty too and was the last one (Earth 〜魔法の水晶〜: after a battle with the pane hidden
      // the card stayed white on the map, nothing on it changing, until the next card)
      if (now - blankChecked < 1000) {
        if (!blankLater) blankLater = setTimeout(() => {
          blankLater = 0; blankChecked = performance.now();
          try { if (framed && canvas.width > 0 && isBlank(canvas)) { Atomics.add(shared, REDRAW, CANVAS_LOST); wake(); } } catch (e) {}
        }, 1000 - (now - blankChecked) + 50);
        return false;
      }
      blankChecked = now;
      try {
        if (!isBlank(bitmap)) return false;
        if (!blankWarned) console.warn("A frame of the card came empty: the player's canvas is made again");
        blankWarned = true;
        return true;
      } catch (e) { return false; }
    }
    const videos = buttonVideos(wake);
    // (a 3D board's video: the page's 3D - scene3d.js, scene3d-gl.js, the Apple app's native3d.js - takes its pictures from the
    // clip's video element: {video, frames, url}, VR-SPEC-ja.md §9.6)
    scene3dOptions.videoOf = (id) => videos.clips.get(id) || null;
    api.videoOf = scene3dOptions.videoOf;
    // (checks: the page's videos as they stand - xr-eyes.sh video)
    window.hzVideoClips = () => [...videos.clips.values()].map((c) => ({ id: c.id, ready: c.video.readyState, time: c.video.currentTime,
      frames: c.frames, state: c.head[5], error: c.head[7], pictures: c.head[6], board: c.texture, pixels: !!c.ctx, want: c.want }));
    window.hzVideoTextures = () => !scene3d || !scene3d.xr ? null : [...scene3d.xr.store.textures.entries()].filter(([, t]) => t.video)
      .map(([id, t]) => ({ id, clip: t.video.clip, half: t.video.half, w: t.w, h: t.h, ver: t.ver }));
    let frameFailed = false, lastCardBox = "";
    worker.onmessage = (e) => {
      const m = e.data, h = handlers[m.kind];
      if (m.kind === "button-video-open") { videos.open(m); return; }
      if (m.kind === "button-video-control") { videos.control(m); return; }
      if (m.kind === "mic") { micOn(m.on); return; }
      if (m.kind === "net") { netFetch(m); return; }
      if (m.kind === "netPiece") { netPiece(m); return; }
      if (m.kind === "netCancel") { netCancel(m); return; }
      if (m.kind === "scene3d") { // a 3D scene part's frame for WebGPU (scene3d.js), and for the Apple app's RealityKit (native3d.js)
        if (m.op !== "log") scene3dMessage(m); // (a "log" - the worker's timings, WebHost.sleep, WebScene3d - is the app's only)
        if (native3d) native3d.forward(m); else if (native3dWaiting) native3dWaiting.push(m);
        return;
      }
      if (m.kind === "space") { // the stack's space styles (REALITYKIT-SPEC-ja.md §3): the Apple app's, and the browser's VR / AR buttons
        if (m.op === "spaceStyles") { m.text = exportedStyles(m.text); api.spaceStyles = m.text; window.dispatchEvent(new CustomEvent("hzspacestyles", { detail: m.text })); }
        if (native3d) native3d.forward(m); else if (native3dWaiting) native3dWaiting.push(m);
        return;
      }
      if (m.kind === "compute") { computeStart(m); return; }
      if (m.kind === "saveSlot") { // (SaveData: kept in IndexedDB; the page's own copy for its Save panel)
        if (m.json == null) api.saves.delete(m.key); else api.saves.set(m.key, m.json);
        saveSlots.put(m.key, m.json).catch((err) => console.warn("A save slot could not be kept: " + err));
        window.dispatchEvent(new CustomEvent("hzsaves", { detail: { id: api.saveId } }));
        return;
      }
      // (File > Game Controls…, a stack's own button for it: the page's Controls panel, player.html)
      if (m.kind === "controlsPanel") { window.dispatchEvent(new CustomEvent("hzcontrolspanel")); return; }
      if (m.kind === "saveData" || m.kind === "savePanel") { api.saveId = m.id; window.dispatchEvent(new CustomEvent(m.kind === "savePanel" ? "hzsavepanel" : "hzsaves", { detail: { id: m.id } })); return; }
      if (m.kind === "stats") { api.stats = m.text; window.dispatchEvent(new CustomEvent("hzstats", { detail: m.text })); return; } // (the line over the card: showStats)
      if (m.kind === "actions") { api.actions = { author: m.author, player: m.player, read: m.read }; window.dispatchEvent(new CustomEvent("hzactions", { detail: api.actions })); return; }
      if (m.kind === "playerActions") { keepPlayerActions(m.text); if (api.actions) { api.actions.player = m.text; window.dispatchEvent(new CustomEvent("hzactions", { detail: api.actions })); } return; } // (the playerActions set by a script)
      if (m.kind === "shakes") { api.shakes = true; window.dispatchEvent(new CustomEvent("hzshakes")); return; }
      if (m.kind === "particles") { api.particles = true; window.dispatchEvent(new CustomEvent("hzparticles")); return; }
      if (m.kind === "reveals") { api.reveals = true; window.dispatchEvent(new CustomEvent("hzreveals")); return; }
      if (m.kind === "touchControls") { api.touchControls = { version: m.version, text: m.text }; window.dispatchEvent(new CustomEvent("hztouchcontrols", { detail: api.touchControls })); return; }
      if (m.kind === "computeCancel") { computeCancel(m); return; }
      if (m.kind === "save") { // a stack's _stack.xml to keep (PlayerSaving)
        if (keeping) kept.put(m.name, m.fingerprint, m.bytes.buffer, (m.files || []).map((f) => ({ path: f.path, bytes: f.bytes.buffer }))).catch((err) => { console.warn("Could not keep the changes of " + m.name + ": " + err); status("The changes could not be kept in this browser: " + err); });
        return;
      }
      if (m.kind === "keepFile" || m.kind === "dropFile") { // a file the stack or program wrote or the user brought in
        // (PlayerHost.keepFile); one that went (dropFile: kept as gone, null bytes, so a file the page gives stays away)
        const bytes = m.kind === "keepFile" ? m.bytes.buffer : null;
        if (writing) kept.putDoc(m.path, bytes).then(() => { if (opts.kept) opts.kept(m.path, bytes); }, (err) => {
          console.warn("Could not keep " + m.path + ": " + err);
          if (opts.keepFailed) opts.keepFailed(m.path, err); else status("The file could not be kept in this browser: " + err);
        });
        return;
      }
      if (m.kind === "ended" && unlock) { unlock(); unlock = null; } // (the program ended: another tab may keep now)
      if (m.kind === "uploadPiece") { // answer file's Upload…: a piece of the picked file (api.uploading) as a reply, a byte a word
        const f = api.uploading;
        if (!f) { api.reply(0, ""); return; }
        f.slice(m.at, m.at + m.n).arrayBuffer().then((b) => {
          const u = new Uint8Array(b);
          for (let i = 0; i < u.length; i++) text[i] = u[i];
          Atomics.store(shared, REPLY_LENGTH, u.length); Atomics.store(shared, REPLY_BUTTON, 1); Atomics.store(shared, REPLY_READY, 1); wake();
          if (m.at + m.n >= f.size) api.uploading = null;
        }, () => { api.uploading = null; api.reply(0, ""); });
        return;
      }
      if (m.kind === "download") { // File > Save a Copy…: the stack as an .hzb
        const url = URL.createObjectURL(new Blob([m.bytes], { type: "application/zip" }));
        const a = document.createElement("a"); a.href = url; a.download = m.name; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        return;
      }
      if (m.kind === "frame") {
        // a frame shown: the worker sends the next (worker.js present: it holds frames back while the page is behind). Counted
        // also when it could not be shown (the browser threw away the canvas's graphics while the page sat hidden): uncounted,
        // two of them held every later frame back and the card stayed blank or frozen while the stack went on. The card is
        // then asked for again (shared word 14), a moment later
        // (not in a headset: the page is not seen then, and the read of a frame stalls the headset's next one)
        if (m.bitmap && !api.xrLayers && blankFrame(m.bitmap)) { Atomics.add(shared, REDRAW, CANVAS_LOST); wake(); }
        try { if (h) h(m, api); }
        catch (err) {
          if (!frameFailed) console.warn("A frame of the card could not be shown: " + err);
          frameFailed = true;
          try { m.bitmap.close(); } catch (e) {}
          setTimeout(() => { Atomics.add(shared, REDRAW, 1); wake(); }, 250);
        }
        finally { Atomics.add(shared, FRAMES_SHOWN, 1); Atomics.notify(shared, FRAMES_SHOWN); }
        // the card may show at another size or place now: the palettes go with it (and the page's window, in card pixels)
        const r = canvas.getBoundingClientRect();
        if ([r.left, r.top, r.width, cardW].join(",") !== lastCardBox) { lastCardBox = [r.left, r.top, r.width, cardW].join(","); placeFloats(); placeAccess(); }
        return;
      }
      if (h) h(m, api); else if (m.kind === "error") status("ERROR " + m.text);
      if (m.kind === "scripterror") console.warn(m.text); // (the player shows it in a dialog too)
      else if (m.kind === "log") console.log(m.text); // the player's own output (?log)
    };
    // frames come from the worker as ImageBitmaps; the card's size from the stack (hz.resize in the worker)
    const screen = canvas.getContext("bitmaprenderer");
    let framed = false, sizedW = 0, sizedH = 0;
    // The card's 3D space composed here (3D-BASIC-SPEC-ja.md §9): a frame with views is two layers - the card's canvas under
    // the 3D, a second canvas over it - and the 3D drawn by scene3d.js on a WebGPU canvas between them, all three the card's
    // size and place (the pointer still goes to the card's canvas). A frame without views is the card in one picture again.
    let layers = null;
    function composedLayers() {
      if (layers) return layers;
      const make = () => {
        const c = document.createElement("canvas");
        c.setAttribute("aria-hidden", "true");
        c.style.cssText = "position:absolute;pointer-events:none;image-rendering:pixelated;display:none";
        canvas.parentNode.insertBefore(c, canvas.nextSibling);
        return c;
      };
      const over = make(), d3 = make(); // (inserted after the card in this order: the 3D under the layer over it)
      layers = { d3, over, overScreen: over.getContext("bitmaprenderer"), place: "" };
      return layers;
    }
    function placeLayers(L) {
      const place = canvas.offsetLeft + "," + canvas.offsetTop + "," + canvas.clientWidth + "," + canvas.clientHeight;
      if (place === L.place) return;
      L.place = place;
      for (const c of [L.d3, L.over]) {
        c.style.left = canvas.offsetLeft + "px"; c.style.top = canvas.offsetTop + "px";
        c.style.width = canvas.clientWidth + "px"; c.style.height = canvas.clientHeight + "px";
      }
    }
    handlers.frame = handlers.frame || ((m) => {
      if (api.xrLayers) { // (a VR session: the panel's textures made from the layers first; the canvases then take them)
        const w = m.bitmap ? m.bitmap.width : canvas.width, h = m.bitmap ? m.bitmap.height : canvas.height;
        try { api.xrLayers(m, w, h); } catch (err) { console.warn("VR: " + err); }
      }
      if (m.bitmap) {
        if (canvas.width !== m.bitmap.width || canvas.height !== m.bitmap.height) { canvas.width = m.bitmap.width; canvas.height = m.bitmap.height; }
        screen.transferFromImageBitmap(m.bitmap);
      }
      if (m.cardW) { cardW = m.cardW; cardH = m.cardH; }
      if (m.views) {
        const L = composedLayers();
        placeLayers(L);
        if (m.over) {
          if (L.over.width !== m.over.width || L.over.height !== m.over.height) { L.over.width = m.over.width; L.over.height = m.over.height; }
          L.overScreen.transferFromImageBitmap(m.over);
        }
        const drawn = !!(scene3d && scene3d.compose && scene3d.compose(m.views, L.d3, canvas.width, canvas.height,
          native3d ? native3d.cutKey(m.views) : 0));
        L.d3.style.display = drawn ? "block" : "none";
        L.over.style.display = "block";
        if (native3d) native3d.views(m.views, canvas, L, !!m.bitmap); // (the Apple app's portal: the view cut out, its place told)
      } else {
        if (layers) { layers.d3.style.display = "none"; layers.over.style.display = "none"; }
        // (no 3D on this card: the app's portal closed. A 3D space drawn into the card's picture - a transition, the frames of
        // a wait shadow - keeps it open where it was: the card went white a moment at each card change, 2026-12-06)
        if (native3d) native3d.views(m.world ? "keep" : null, canvas, layers);
      }
      if (!framed) { framed = true; if (opts.firstFrame) opts.firstFrame(); }
      // the card's size known, or another (a stack of another size): the page fits it to the window
      if (opts.cardSized && (cardW !== sizedW || cardH !== sizedH)) { sizedW = cardW; sizedH = cardH; opts.cardSized(cardW, cardH); }
    });
    // the player's code: the bytes the page downloaded (wasmBytes: its progress bar counted them), else its URL
    worker.postMessage({ kind: "start", shared: sharedBuf, text: textBuf, mic: micBuf, net: netBuf, width: canvas.width, height: canvas.height,
      stack: opts.stack || null, name: opts.name || "", args: opts.args || [], wasm: opts.wasm || "player.wasm", wasmBytes: opts.wasmBytes || null,
      catalog: opts.catalog || null, others: opts.others || [], extensions: opts.extensions || [], saved, saves,
      // the player's own bindings for the stack's actions (INPUT-TOUCH-PWA-SPEC-ja.md §3.5), kept in this browser
      playerActions: playerActionsKept(), docs: (opts.keptLast ? (opts.files || []).concat(docs) : docs.concat(opts.files || [])).map((d) => ({ path: d.path, bytes: d.bytes })),
      // Java stack traces (patch-runtime.py leaves them out: a throw costs ~10 us with them): ?javastacks=1
      javaStacks: /[?&]javastacks=1/.test(location.search),
      // the card's 3D composed here with the graphics card (?compose3d=0: drawn into the card's picture, to compare)
      compose3d: !/[?&]compose3d=0/.test(location.search) && !scene3dOptions.webgl,
      // the frame rate and time over the card (SAVE-INSPECT-SPEC-ja.md §4.3), as the stack's showStats does: ?stats=1
      stats: /[?&]stats=1/.test(location.search) },
      (opts.stack ? [opts.stack] : []).concat(opts.wasmBytes ? [opts.wasmBytes] : [], opts.catalog ? [opts.catalog.bytes] : [], (opts.others || []).map((o) => o.bytes)));
    // hidden or closing: the player keeps its stacks' changes now (it would wait for the next second's look otherwise)
    if (keeping) {
      const flush = () => event(EV.FLUSH, 0, 0, 0, 0, 0);
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
      window.addEventListener("pagehide", flush);
    }
    api.keeping = writing; api.keptDocs = docs.length;
    // VR headsets (xr.js): where the browser can have a VR or AR session, VR / AR buttons for the card's 3D. scene3d.js keeps
    // what the worker sends for it only while that may be so (not on a computer without a headset)
    const xrKnown = (yes) => { scene3dOptions.xr = yes; if (scene3d && scene3d.xr) scene3d.xr.possible(yes); };
    if (nativeHost) { // (the Apple app: no WebXR buttons; on visionOS it draws the 3D itself, the 3D kept as for a headset)
      xrKnown(!!window.hzNativeImmersive);
      const s = document.createElement("script");
      s.src = "native3d.js";
      s.onload = () => { native3d = self.hzNative3d(api, wake); for (const w of native3dWaiting) native3d.forward(w); native3dWaiting = null; };
      s.onerror = () => console.warn("native 3D: native3d.js is missing");
      document.head.appendChild(s);
    } else if (navigator.xr && navigator.xr.isSessionSupported) {
      const can = (mode) => navigator.xr.isSessionSupported(mode).catch(() => false);
      // (an export's choice, data-xr on the page: "vr", "ar", "vr,ar" or "none" - Export for Web's VR setting; none chosen:
      // both the browser can have)
      const chosen = document.documentElement.dataset.xr;
      const wants = (k) => chosen === undefined || chosen.split(",").includes(k);
      Promise.all([wants("vr") ? can("immersive-vr") : false, wants("ar") ? can("immersive-ar") : false]).then(([vr, ar]) => {
        xrKnown(vr || ar);
        if (!vr && !ar) return;
        const s = document.createElement("script");
        s.src = "xr.js";
        s.onload = () => self.hzXr.attach(api, { vr, ar });
        s.onerror = () => console.warn("VR: xr.js is missing");
        document.head.appendChild(s);
      });
    } else xrKnown(false);
    if (api.noShake) event(EV.NO_SHAKE, 1, 0, 0, 0, 0); // (kept from before: the player starts not shaking)
    if (api.instantText) event(EV.INSTANT_TEXT, 1, 0, 0, 0, 0); // (kept from before: text shows at once)
    if (api.calmEffects) event(EV.CALM_EFFECTS, 1, 0, 0, 0, 0); // (kept from before: flashy effects toned down)
    return api;
  }
  /** The files a page keeps under a name of its own (opts.keepAs: the classic player's), [{path, bytes (null: gone), savedAt}],
   *  and one more put among them (a file the visitor brings in: given to the player at its next start) */
  const keptFiles = (keepAs) => kept.docs(keepAs);
  const keepFile = (keepAs, path, bytes) => kept.putDoc(path, bytes, keepAs);
  self.HyperZebraPlayer = { start, isolate, isolationHelp, buttonVideos, keptFiles, keepFile };
})();
