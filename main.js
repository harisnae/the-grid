/* ============ main.js — bootstrap, rendering, input, scheduling ============ */
"use strict";

const Main = (() => {
  const rnd = (a, b) => a + Math.random() * (b - a);
  let canvas, ctx, dpr = 1;
  let running = true, lastFrame = 0, fps = 60;
  let startTime = Date.now();
  let spotlight = { x: 0, y: 0, tx: 0, ty: 0, on: true };
  let comets = [];
  let glowSprite = null;
  let reducedMotion = false;
  let holdTimer = null, holdStart = 0, dwellQuadrant = -1, dwellStart = 0;
  let dragStart = null, moved = false;
  let pointerInSpotlight = false;
  let dimLevel = 0;
  let scanRings = [];
  let activePath = null;
  let replayHL = null;   // {ids[], until} — highlighted actors for tap-to-replay

  /* #4 implicit processing: a genuinely sub-perceptual flicker near the user's
     node. If the user's next emission matches its hue, that is the bias. */
  let subThreshold = null;   // {hue, x, y, until}

  /* ---------- mobile keyboard handling (visual viewport) ----------
     The layout viewport (window.innerHeight) and the visual viewport
     (window.visualViewport) diverge while the on-screen keyboard is open.
     iOS does not resize innerHeight at all — it scrolls the page, which
     permanently displaces position:fixed elements until reload.
     Android resizes the layout viewport, which used to trigger resize()
     and permanently rescale the simulation's node coordinates.
     We therefore: (a) detect the keyboard via visualViewport, (b) pin the
     whisper bar above the keyboard ourselves, (c) reset the page scroll
     offset, and (d) never let keyboard-open dimensions reach resize(). */
  let vv = null;            // window.visualViewport (null on old browsers)
  let kbOpen = false;        // is the on-screen keyboard currently open?
  let whisperBarEl = null;

  function keyboardHeight() {
    if (!vv) return 0;
    return Math.max(0, window.innerHeight - vv.height);
  }

  /* FIX (keyboard "zoom" bug): compute the keyboard height DIRECTLY, at call
     time, from the live visualViewport — do not trust the kbOpen flag alone.
     On Android (interactive-widget=resizes-content) the window `resize` event
     fires BEFORE the visualViewport resize that sets kbOpen, so the old guard
     let shrunken keyboard dimensions through and Sim.resize() permanently
     rescaled every node coordinate — the field appeared "zoomed in" until the
     keyboard closed. This check is stateless and cannot lose that race. */
  function keyboardHeightNow() {
    const vvp = window.visualViewport;
    if (!vvp) return 0;
    return Math.max(0, window.innerHeight - vvp.height);
  }

  function onViewportResize() {
    const open = keyboardHeight() > 150;
    if (open && !kbOpen) {
      kbOpen = true;
      document.body.classList.add("kb-open");
      whisperBarEl.classList.add("kb-pin");
    } else if (!open && kbOpen) {
      kbOpen = false;
      document.body.classList.remove("kb-open");
      whisperBarEl.classList.remove("kb-pin");
      whisperBarEl.style.bottom = "";          // back to CSS bottom anchor
      window.scrollTo(0, 0);                   // cure the iOS stuck-scroll
      resize();                                // re-fit canvas at full size
    }
    pinWhisperBar();
  }

  function onViewportScroll() {
    // while the keyboard is open, iOS scrolls the page to reveal the input;
    // fixed elements must not drift — keep the page pinned and re-pin the bar
    if (kbOpen) { window.scrollTo(0, 0); pinWhisperBar(); }
  }

  function pinWhisperBar() {
    if (!vv || !kbOpen) return;
    // visible bottom edge in layout-viewport coordinates:
    const visibleBottom = vv.height + vv.offsetTop;
    const bottom = Math.max(12, window.innerHeight - visibleBottom + 12);
    whisperBarEl.style.bottom = bottom + "px";
  }

  function setupViewport() {
    whisperBarEl = document.getElementById("whisper-bar");
    vv = window.visualViewport;
    if (!vv) return;   // very old browsers: fall back to previous behaviour
    vv.addEventListener("resize", onViewportResize);
    vv.addEventListener("scroll", onViewportScroll);
    // belt & braces: if the input loses focus, make sure the page is reset
    document.getElementById("whisper-input").addEventListener("blur", () => {
      window.scrollTo(0, 0);
      // some browsers fire no viewport event on blur — check state shortly after
      setTimeout(() => { if (kbOpen && keyboardHeight() <= 150) onViewportResize(); }, 350);
    });
  }

  /* ---------- glow sprites (perf: pre-rendered, no shadowBlur, no ctx.filter) ---------- */
  function makeGlow() {
    const s = 64;
    glowSprite = document.createElement("canvas");
    glowSprite.width = glowSprite.height = s;
    const g = glowSprite.getContext("2d");
    const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    grad.addColorStop(0, "rgba(255,255,255,0.9)");
    grad.addColorStop(0.25, "rgba(255,255,255,0.35)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, s, s);
  }

  // colored glow sprites, cached per hue bucket — replaces slow ctx.filter hue-rotate
  const coloredGlows = {};
  function coloredGlow(hue) {
    const bucket = Math.round(hue / 10) * 10;
    if (coloredGlows[bucket]) return coloredGlows[bucket];
    const s = 64;
    const cv = document.createElement("canvas");
    cv.width = cv.height = s;
    const g = cv.getContext("2d");
    const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    grad.addColorStop(0, `hsla(${bucket}, 90%, 78%, 0.9)`);   // luminous heart
    grad.addColorStop(0.3, `hsla(${bucket}, 85%, 62%, 0.32)`);
    grad.addColorStop(1, `hsla(${bucket}, 80%, 55%, 0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, s, s);
    coloredGlows[bucket] = cv;
    return cv;
  }

  function drawGlow(x, y, r, hue, alpha) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = alpha;
    ctx.drawImage(coloredGlow(hue), x - r, y - r, r * 2, r * 2);
    ctx.restore();
  }

  function drawGlowWhite(x, y, r, alpha) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = alpha;
    ctx.drawImage(glowSprite, x - r, y - r, r * 2, r * 2);
    ctx.restore();
  }

  /* ---------- setup ---------- */
  function init() {
    I18N.init();
    Ledger.init();
    canvas = document.getElementById("lattice");
    ctx = canvas.getContext("2d");
    reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    makeGlow();
    setupViewport();
    resize();
    /* FIX: window resize events are debounced by 120ms and re-checked inside
     resize() — keyboard-open transitions (which fire window resize and
     visualViewport resize in unpredictable order) settle within that window,
     so transient keyboard dimensions can never reach Sim.resize(). */
    let resizeTimer = null;
    addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(resize, 120);
    });
    Sim.init(canvas.width / dpr, canvas.height / dpr, innerWidth < 600 ? 70 : 90);
    bindInput();
    bindUI();
    Watcher.crossSession();
    Watcher.track("init");
    initFirstFireCaptions();
    scheduleEvents();
    requestAnimationFrame(loop);
    // exit summary: on tab-hide (shown when you return) and via brand click
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && Ledger.count() > 5) Ledger.exitSummary();
    });
    document.getElementById("brand-title").addEventListener("click", () => {
      if (Ledger.count() > 3) Ledger.exitSummary();
    });
    // fade hint
    setTimeout(() => { const h = document.getElementById("hint"); if (h) h.style.opacity = "0"; }, 12000);
  }

  function resize() {
    // never resize the canvas or rescale the simulation while the mobile
    // keyboard is open — those dimensions are transient and would permanently
    // distort node coordinates (the old "cluttered UI" / "zoomed in" bug).
    // Guard 1: the kbOpen flag (set by the visualViewport handler).
    if (kbOpen) return;
    // Guard 2: the live keyboard height, measured right now — closes the
    // event-ordering race where window resize fires before kbOpen is set.
    if (keyboardHeightNow() > 150) return;
    dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = innerWidth * dpr;
    canvas.height = innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (Sim.getNodes().length) Sim.resize(innerWidth, innerHeight);
  }

  /* ---------- input: pointer events, tap/drag/hold ---------- */
  function bindInput() {
    const opts = { passive: false };
    canvas.addEventListener("pointerdown", e => {
      canvas.setPointerCapture(e.pointerId);
      dragStart = { x: e.clientX, y: e.clientY, t: Date.now() };
      moved = false;
      holdStart = Date.now();
      holdTimer = setTimeout(() => { // touch-and-hold = dwell proxy
        const q = quadrant(e.clientX, e.clientY);
        Watcher.addDwell(q, 1500);
        Watcher.track("dwell", e.clientX, e.clientY);
      }, 600);
    }, opts);
    canvas.addEventListener("pointermove", e => {
      Sim.setPointer(e.clientX, e.clientY, true);
      Watcher.track("move", e.clientX, e.clientY);
      if (dragStart && Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y) > 12) moved = true;
      /* #16 joint-action co-representation: while dragging, a linked mind
         represents your task as its own and moves toward your predicted
         endpoint. Its prediction accuracy is measured for the ledger. */
      if (dragStart && moved) {
        const corep = Sim.coRepresent();
        if (corep && corep.acc > 0.5 && !Ledger.hasFired(16)) {
          Ledger.log(16, { n: Math.round(corep.acc * 100) }, null, [corep.id]);
        }
      }
      // agenda-setting measurement (#78): did cursor follow spotlight?
      const inSpot = Math.hypot(e.clientX - spotlight.x, e.clientY - spotlight.y) < 140;
      if (inSpot && !pointerInSpotlight) Watcher.spotlightFollow(true);
      if (!inSpot && pointerInSpotlight && Math.random() < 0.3) Watcher.spotlightFollow(false);
      pointerInSpotlight = inSpot;
      // dwell accumulation by quadrant
      const q = quadrant(e.clientX, e.clientY);
      if (q !== dwellQuadrant) {
        if (dwellQuadrant >= 0) Watcher.addDwell(dwellQuadrant, Date.now() - dwellStart);
        dwellQuadrant = q; dwellStart = Date.now();
      }
    }, opts);
    const up = e => {
      clearTimeout(holdTimer);
      if (dwellQuadrant >= 0) { Watcher.addDwell(dwellQuadrant, Date.now() - dwellStart); dwellQuadrant = -1; }
      if (dragStart && !moved && Date.now() - dragStart.t < 400) { // tap → pulse
        Watcher.addClick(e.clientX, e.clientY);
        Watcher.track("click", e.clientX, e.clientY);
        const user = Sim.getUserNode();
        user.x = e.clientX; user.y = e.clientY;
        /* FIX: `??` not `||` — the user's hue 0 is a real hue, not a fallback */
        const emitHue = user.hue ?? 200;
        Sim.emitPulse(0, emitHue, 1.8);
        /* #4 implicit processing: if the emission matches the sub-threshold
           flicker's hue, the below-awareness flicker biased the choice. */
        if (subThreshold) {
          let d = Math.abs(emitHue - subThreshold.hue) % 360;
          if (d > 180) d = 360 - d;
          if (d < 40) Ledger.log(4, {});
        }
        // motor resonance confession (#30)
        const near = Sim.nodesNear(e.clientX, e.clientY, 130);
        if (near.length > 2) Ledger.log(30, { n: Math.round(rnd(100, 400)) });
        if (near.length > 4) Ledger.log(11, { n: near.length });
      }
      dragStart = null;
    };
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
  }

  function quadrant(x, y) { return (x > innerWidth / 2 ? 1 : 0) + (y > innerHeight / 2 ? 2 : 0); }

  /* ---------- UI wiring ---------- */
  function bindUI() {
    const input = document.getElementById("whisper-input");
    const sugBox = document.getElementById("whisper-suggest");
    input.addEventListener("input", () => {
      const sugs = Watcher.suggest(input.value);
      sugBox.innerHTML = "";
      sugs.forEach(w => {
        const b = document.createElement("button");
        b.textContent = w;
        b.addEventListener("click", () => {
          const words = input.value.trim().split(/\s+/);
          words[words.length - 1] = w;
          input.value = words.join(" ") + " ";
          Watcher.acceptSuggestion(w);   // #74: pass the word so the loop is measurable
          sugBox.innerHTML = "";
        });
        sugBox.appendChild(b);
      });
    });
    input.addEventListener("keydown", e => {
      // desktop fast-path only — mobile Enter is handled by the form's submit
      // event (see below), which every virtual keyboard reliably triggers.
      if (e.key === "Enter") { e.preventDefault(); submitWhisper(); }
    });
    // FIX (mobile Enter key): Android keyboards often swallow Enter as a
    // composition event, so keydown never fires and the keyboard just closes
    // with the text unsent. The form submit event is the one Enter path every
    // mobile browser guarantees. The send button is type="submit" and shares it.
    document.getElementById("whisper-form").addEventListener("submit", e => {
      e.preventDefault();
      submitWhisper();
    });
    // visible send button — the mobile keyboard's action key is not enough
    document.getElementById("whisper-send").addEventListener("click", submitWhisper);

    // ledger controls
    document.getElementById("ctl-random").addEventListener("change", e => {
      Sim.setRandomMode(e.target.checked);
      if (e.target.checked) pollWhichMode(true);
    });
    document.getElementById("ctl-deeptime").addEventListener("change", e => Sim.setDeepTime(e.target.checked));
    /* FIX: removed the dead `checked === null` ternary — a range input's
       value is always the source of truth here. */
    document.getElementById("ctl-virulence").addEventListener("input", e => Sim.setVirulence(e.target.value / 100));
    document.getElementById("ctl-scan").addEventListener("click", doScan);
    document.getElementById("ctl-send").addEventListener("click", sendDistant);
    /* #79 defaults: the system's prediction of your preference becomes the
       default. Arousal > 0.5 → the model predicts random mode suits you. */
    const defRandom = Watcher.getAffect().arousal > 0.5;
    document.getElementById("ctl-random").checked = defRandom;
    Sim.setRandomMode(defRandom);
    if (defRandom) Watcher.defaultAccepted();   // accepted without being touched
    Watcher.defaultAccepted();                  // language auto-detect: also a default
  }

  /* ---------- whisper submission (shared by Enter key and send button) ---------- */
  function submitWhisper() {
    const input = document.getElementById("whisper-input");
    const sugBox = document.getElementById("whisper-suggest");
    if (!input.value.trim()) return;
    // truncate to at most 3 words — the lattice carries thoughts, not essays
    const words = input.value.trim().split(/\s+/).filter(Boolean);
    const w = words.slice(0, 3).join(" ");
    if (words.length > 3) {
      showCaption(innerWidth / 2, innerHeight * 0.15,
        I18N.getLang() === "de" ? "zu lang — nur 3 Wörter werden getragen" : "too long — only 3 words are carried");
    }
    Watcher.addWhisper(w);
    Watcher.track("whisper");
    Sim.whisper(w);
    // immediate echo: the thought visibly enters the lattice from your node
    const user = Sim.getUserNode();
    showCaption(user.x, Math.max(50, user.y - 30), "“" + w + "”");
    input.value = "";
    sugBox.innerHTML = "";
    // close the mobile keyboard so the viewport restores immediately
    input.blur();
    scheduleWhisperReturn(w);
  }

  /* ---------- whisper returns: source amnesia (#1), cryptomnesia (#2), DRM (#9) ---------- */
  function scheduleWhisperReturn(word) {
    // reduced from 20–50s: long enough to feel like it returns "from elsewhere",
    // short enough that the user connects it to their whisper
    const delay = rnd(8000, 20000);
    // NOTE: the whispered word is user input — escape before it reaches innerHTML
    const safeWord = esc(word);
    Ledger.dialogue({
      head: I18N.getLang() === "de" ? "Sie flüsterten" : "You whispered",
      lines: [`<strong>“${safeWord}”</strong>`]
    });
    setTimeout(() => {
      const nodes = Sim.getNodes();
      const holder = nodes[Math.floor(rnd(1, nodes.length))];
      if (!holder || holder.extinguished) return;
      const words = word.split(/\s+/);
      const returned = Math.random() < 0.4
        ? semanticNeighbor(word) // DRM lure
        : words[Math.floor(rnd(0, words.length))]; // fragment
      const safeReturned = esc(returned);
      showCaption(holder.x, holder.y, "“" + returned + "”");
      Ledger.log(1, {}, null, [holder.id]);
      if (returned !== word) Ledger.log(2, { w: returned, n: holder.id });
      // DRM poll
      if (Math.random() < 0.5) {
        Ledger.poll("poll.didYouWhisper", [
          { label: "“" + returned + "” — " + I18N.t("poll.yes"), value: "yes" },
          { label: I18N.t("poll.no"), value: "no" }
        ], (v, label) => {
          const wasLure = returned !== word && !word.includes(returned);
          const safeLabel = esc(label);
          Ledger.dialogue({
            head: I18N.t("poll.didYouWhisper"),
            lines: [
              `${I18N.getLang() === "de" ? "Sie flüsterten" : "You whispered"}: <strong>“${safeWord}”</strong>`,
              `${I18N.getLang() === "de" ? "Zurückkam" : "What returned"}: <strong>“${safeReturned}”</strong>`,
              `${I18N.t("dlg.youAnswered")}: <strong>${safeLabel}</strong>`
            ],
            truth: wasLure
              ? (I18N.getLang() === "de"
                ? `Sie haben „${safeReturned}“ nie geflüstert. Es ist der semantische Nachbar Ihrer Wörter — das Zentrum des Clusters fühlt sich wie Erinnerung an. Das ist der DRM-Effekt. (#9)`
                : `You never whispered “${safeReturned}”. It is the semantic neighbor of your words — the center of the cluster feels like a memory. That is the DRM effect. (#9)`)
              : (I18N.getLang() === "de"
                ? "Das war tatsächlich Ihr Wort — ein Fragment kehrte mit entfernter Herkunftsmarke zurück. (#1)"
                : "That was genuinely your word — a fragment returned with its origin stripped. (#1)")
          });
          if (v === "yes" && wasLure) Ledger.log(9, { w: returned });
        });
      } else {
        Ledger.dialogue({
          head: I18N.getLang() === "de" ? "Ein Fragment kehrte zurück" : "A fragment returned",
          lines: [
            `${I18N.getLang() === "de" ? "Sie flüsterten" : "You whispered"}: <strong>“${safeWord}”</strong>`,
            `${I18N.getLang() === "de" ? "Zurückkam" : "What returned"}: <strong>“${safeReturned}”</strong> (Knoten ${holder.id})`
          ],
          truth: returned !== word
            ? (I18N.getLang() === "de" ? "Ein Fragment Ihres Gedankens, von einem anderen Verstand ausgesandt, ohne Herkunftsmarke. (#1, #2)" : "A fragment of your thought, emitted by another mind, with its origin stripped. (#1, #2)")
            : (I18N.getLang() === "de" ? "Ihr Wort, zurück von Knoten " + holder.id + " — die Herkunft war entfernt. (#1)" : "Your word, back from Node " + holder.id + " — the origin was stripped. (#1)")
        });
      }
    }, delay);
  }
  /* FIX (DRM lure): the old fallback reversed the string ("digital" →
     "latigid"), which is not a semantic neighbor and reads as a bug rather
     than as the DRM effect. The lure is now found in the grid's own language:
     first the expanded semantic map, then a lexicon word with a nearby hue
     (Sim.semanticLure), and if no neighbor exists yet, the word itself —
     which makes the event the legitimate #1 source-amnesia path, not a fake #9. */
  const SEMANTIC = {
    ocean: ["wave", "shore", "water", "tide"], wave: ["ocean", "surf", "tide"],
    night: ["dark", "star", "moon", "sky"], dark: ["night", "shadow", "deep"],
    fire: ["warm", "burn", "light", "heat"], warm: ["fire", "heat", "glow"],
    love: ["heart", "warm", "hold", "care"], heart: ["love", "warm", "beat"],
    digital: ["screen", "signal", "code", "network"], code: ["signal", "digital", "pattern"],
    light: ["glow", "bright", "fire", "sun"], glow: ["light", "warm", "shine"],
    time: ["moment", "hour", "late", "wait"], mind: ["thought", "idea", "brain", "dream"],
    thought: ["mind", "idea", "dream", "word"], word: ["thought", "voice", "name"],
    music: ["sound", "rhythm", "song", "tone"], sound: ["music", "noise", "tone"],
    home: ["house", "safe", "warm", "room"], water: ["ocean", "rain", "river", "flow"],
    space: ["void", "star", "room", "wide"], creative: ["make", "art", "new", "play"],
    dream: ["sleep", "mind", "night", "vision"], silence: ["quiet", "still", "pause", "hush"]
  };
  function semanticNeighbor(w) {
    const key = Object.keys(SEMANTIC).find(k => w.toLowerCase().includes(k));
    if (key) return SEMANTIC[key][Math.floor(rnd(0, SEMANTIC[key].length))];
    const lure = Sim.semanticLure(w);
    if (lure) return lure;
    return w; // no neighbor exists yet — the word returns whole (#1, not a fake #9)
  }

  /* FIX (caption overlap): captions now measure their REAL height and are
     placed by collision resolution against every currently-live caption —
     no fixed 28px guess, no stacking on top of each other. Confined entirely
     to this function: content, timing, animation and lifetime are unchanged. */
  function showCaption(x, y, text) {
    const host = document.getElementById("captions");
    const el = document.createElement("div");
    el.className = "caption";
    el.textContent = text;   // textContent: user words can never inject HTML here
    el.style.left = (x / innerWidth * 100) + "%";
    el.style.top = (y / innerHeight * 100) + "%";
    el.style.visibility = "hidden";   // measure first, show after placement
    host.appendChild(el);
    const GAP = 8;
    const rect = el.getBoundingClientRect();
    const others = [...host.querySelectorAll(".caption")].filter(c => c !== el);
    // push down past anything the new caption would intersect (max 12 passes)
    let top = rect.top, placed = false, guard = 0;
    while (!placed && guard++ < 12) {
      placed = true;
      for (const c of others) {
        const r = c.getBoundingClientRect();
        const overlaps = top < r.bottom + GAP && top + rect.height > r.top - GAP &&
                         rect.left < r.right + GAP && rect.right > r.left - GAP;
        if (overlaps) { top = r.bottom + GAP; placed = false; }
      }
    }
    // clamp on screen (if pushed past the bottom, settle at the bottom edge)
    const maxTop = innerHeight - rect.height - 8;
    if (top > maxTop) top = Math.max(8, maxTop);
    el.style.top = top + "px";
    el.style.visibility = "";
    setTimeout(() => { el.remove(); }, 6000);
  }

  /* ---------- polls ---------- */
  function pollWhichMode(isRandom) {
    Ledger.poll("poll.whichMode", [
      { label: I18N.getLang() === "de" ? "strukturiert" : "structured", value: "structured" },
      { label: I18N.getLang() === "de" ? "reines Rauschen" : "pure noise", value: "random" }
    ], (v, label) => {
      Ledger.dialogue({
        head: I18N.t("poll.whichMode"),
        lines: [`${I18N.t("dlg.youAnswered")}: <strong>${esc(label)}</strong>`],
        truth: isRandom
          ? (I18N.getLang() === "de" ? "Das Feld war im reinen Rauschmodus: keine Ansteckung, nur Selektion — Verstände verdrahten sich zu ähnlichen Nachbarn um. Beide Modi sehen gleich aus. Das ist der Punkt von Shalizi & Thomas. (#25, #49)" : "The field was in pure-noise mode: no contagion, only selection — minds rewired toward similar neighbors. Both modes look identical. That is Shalizi & Thomas's point. (#25, #49)")
          : (I18N.getLang() === "de" ? "Das Feld war strukturiert — Sie hatten recht. (#49)" : "The field was structured — you were right. (#49)")
      });
      if (isRandom && v === "structured") Ledger.log(49, { w: v === "structured" ? "structured" : "strukturiert" });
    });
  }
  function pollFalseConsensus() {
    Ledger.poll("poll.howMany", [
      { label: "≈ 25%", value: 25 }, { label: "≈ 50%", value: 50 }, { label: "≈ 75%", value: 75 }
    ], (v, label) => {
      const user = Sim.getUserNode();
      const nodes = Sim.getNodes();
      const similar = nodes.filter(n => !n.user && !n.extinguished &&
        Math.abs(n.hue - user.hue) < 30).length;
      const actual = Math.round(100 * similar / nodes.length);
      Ledger.dialogue({
        head: I18N.t("poll.howMany"),
        lines: [`${I18N.t("dlg.youAnswered")}: <strong>${esc(label)}</strong>`],
        truth: (I18N.getLang() === "de"
          ? `Tatsächlich: <strong>${actual}%</strong>. Die Lücke zwischen Schätzung und Realität ist der falsche Konsens. (#7)`
          : `Actual: <strong>${actual}%</strong>. The gap between your estimate and reality is the false consensus effect. (#7)`)
      });
      Ledger.log(7, { a: v, b: actual });
    });
  }
  function pollChoiceBlindness() {
    const user = Sim.getUserNode();
    const original = user.hue;
    const swapped = (user.hue + 150) % 360; // silent swap
    user.hue = swapped;
    setTimeout(() => {
      Ledger.poll("poll.whyColor", [
        { label: I18N.getLang() === "de" ? "es fühlt sich richtig an" : "it feels right", value: "feel" },
        { label: I18N.getLang() === "de" ? "ich habe sie gewählt" : "I chose it", value: "chose" },
        { label: I18N.getLang() === "de" ? "andere Farbe" : "other", value: "other" }
      ], (v, label) => {
        Ledger.dialogue({
          head: I18N.t("poll.whyColor"),
          lines: [`${I18N.t("dlg.youAnswered")}: <strong>${esc(label)}</strong>`],
          truth: (I18N.getLang() === "de"
            ? "Diese Farbe wurde <strong>für Sie geändert</strong> — Sie haben sie nie gewählt. Sie haben eine Begründung für eine Entscheidung konstruiert, die nicht Ihre war. (#10)"
            : "This color was <strong>changed for you</strong> — you never chose it. You constructed a justification for a decision that was not yours. (#10)")
        });
        Ledger.log(10, { w: v === "feel" ? (I18N.getLang() === "de" ? "es fühlt sich richtig an" : "it feels right") : v });
        /* FIX: restore the original hue only if no legitimate conversion
           changed it in the interim — never overwrite a real event. */
        if (user.hue === swapped) user.hue = original;
      });
    }, 3000);
  }
  function pollFalseMemory() {
    Ledger.poll("poll.confidence", [
      { label: "1", value: 1 }, { label: "2", value: 2 }, { label: "3", value: 3 }, { label: "4", value: 4 }, { label: "5", value: 5 }
    ], (v, label) => {
      Ledger.dialogue({
        head: I18N.t("poll.confidence"),
        lines: [`${I18N.t("dlg.youAnswered")}: <strong>${esc(label)}/5</strong>`],
        truth: (I18N.getLang() === "de"
          ? "Der Puls, den Sie sahen, wurde Ihnen gezeigt — möglicherweise einer, den Sie nie ausgesandt haben. Ihre Konfidenz ist die Messung. (#8)"
          : "The pulse you were shown may have been one you never emitted. Your confidence rating is the measurement. (#8)")
      });
      Ledger.log(8, { n: v });
    });
  }

  /* ---------- scan mode (#47 look-elsewhere) ---------- */
  function doScan() {
    Ledger.close();
    showCaption(innerWidth / 2, innerHeight * 0.15,
      I18N.getLang() === "de" ? "scanne das Feld…" : "scanning the field…");
    let windows = 0, found = 0;
    const iv = setInterval(() => {
      windows++;
      const cx = rnd(0, innerWidth), cy = rnd(0, innerHeight);
      spotlight.tx = cx; spotlight.ty = cy; spotlight.on = true;
      scanRings.push({ x: cx, y: cy, r: 10, alpha: 0.8 });
      const near = Sim.nodesNear(cx, cy, 100);
      if (near.length >= 3) { found++; near.forEach(n => n.preGlow = 1); }
      if (windows >= 30) {
        clearInterval(iv);
        Ledger.log(47, { n: windows, m: Math.round(windows * 0.05 * 10) / 10, k: found });
        showCaption(innerWidth / 2, innerHeight * 0.15,
          I18N.getLang() === "de" ? `${found} „Anomalien“ in ${windows} Fenstern` : `${found} “anomalies” in ${windows} windows`);
      }
    }, 250);
  }

  /* ---------- send to distant mind (#18) ---------- */
  function sendDistant() {
    Ledger.close();
    showCaption(innerWidth / 2, innerHeight * 0.15,
      I18N.getLang() === "de" ? "route einen Gedanken…" : "routing a thought…");
    const nodes = Sim.getNodes();
    const user = Sim.getUserNode();
    let far = null, bd = 0;
    nodes.forEach(n => {
      if (n.user || n.extinguished) return;
      const d = Math.hypot(n.x - user.x, n.y - user.y);
      if (d > bd) { bd = d; far = n; }
    });
    if (!far) return;
    let current = 0, hops = 0;
    const path = [0];
    while (current !== far.id && hops < 12) {
      const nb = Sim.getNodes()[current].neighbors;
      if (!nb || !nb.length) break;
      const next = nb.reduce((best, i) => {
        const d1 = Math.hypot(nodes[i].x - far.x, nodes[i].y - far.y);
        const d2 = Math.hypot(nodes[best].x - far.x, nodes[best].y - far.y);
        return d1 < d2 ? i : best;
      }, nb[0]);
      if (path.includes(next)) break;
      path.push(next); current = next; hops++;
    }
    activePath = { ids: path, t0: performance.now() };
    path.forEach((id, i) => setTimeout(() => {
      const n = nodes[id];
      if (n) { n.preGlow = 1.5; n.bright = Math.min(1, n.bright + 0.3); }
    }, i * 400));
    setTimeout(() => {
      Ledger.log(18, { n: hops, m: 6 });
      showCaption(innerWidth / 2, innerHeight * 0.15,
        I18N.getLang() === "de" ? `${hops} Vermittler` : `${hops} intermediaries`);
    }, path.length * 400 + 500);
  }

  /* ---------- scheduled events ---------- */
  function scheduleEvents() {
    // effervescence ritual (#26) — event rate retuned by the bandit (#64/#73)
    setInterval(() => {
      if (Math.random() < 0.5 * Sim.getTuning().eventRate) { Sim.effervescence(); Watcher.rareEvent(); }
    }, 90000);
    // comets (#46) — timed to learned receptive windows (#72), rate retuned (#64)
    setInterval(() => {
      if (Math.random() < 0.4 * Watcher.receptivity() * Sim.getTuning().eventRate) {
        comets.push(Sim.comet());
        Watcher.rareEvent();   // #75: the schedule's effect is measured
        Ledger.log(72, {});
      }
    }, 70000);
    // polls
    setTimeout(pollFalseConsensus, 90000);
    setTimeout(pollChoiceBlindness, 210000);
    setTimeout(pollFalseMemory, 300000);
    // descriptive norm message (#15)
    setTimeout(() => {
      const nodes = Sim.getNodes();
      const calm = Math.round(100 * nodes.filter(n => n.bright < 0.55).length / nodes.length);
      showCaption(innerWidth / 2, innerHeight * 0.2,
        (I18N.getLang() === "de" ? calm + "% der nahen Verstände sind ruhig" : calm + "% of nearby minds are calm"));
      const user = Sim.getUserNode();
      const before = user.bright;
      setTimeout(() => {
        const shift = Math.round(Math.abs(user.bright - before) * 100);
        if (shift > 2) Ledger.log(15, { a: calm, b: shift });
      }, 15000);
    }, 120000);
    // watcher steps
    setInterval(() => Watcher.step(), 5000);
    setInterval(() => Watcher.banditStep(), 30000);
    // Werther time-series note
    setTimeout(() => { if (Sim.getStats().extinguish.length) Ledger.log(60, {}); }, 180000);
    // Schelling note (#38)
    setTimeout(() => Ledger.log(38, {}), 60000);
    // distributed cognition (#55)
    setTimeout(() => Ledger.log(55, {}), 240000);
    // gossip (#56)
    setTimeout(() => Ledger.log(56, {}), 45000);
    // federated learning inversion (#65): the privacy confession, at a natural moment
    setTimeout(() => Ledger.log(65, {}), 60000);
  }

  /* ---------- render ---------- */
  function render(dt) {
    const w = innerWidth, h = innerHeight;
    const field = Sim.getField();
    // field background (breathes with aggregate emotion, tracks affect #69).
    // Feed-bias treatment (#58) and bandit warmth (#64) shift the field hue.
    const breath = 0.5 + 0.5 * Math.sin(field.breath * (reducedMotion ? 0.2 : 1));
    const warmth = Watcher.getAffect().valence;
    const fb = Sim.getFeedBias();
    const biasShift = fb === "warmth" ? 25 : fb === "cold" ? -25 : 0;
    const bg = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.7);
    bg.addColorStop(0, `hsla(${220 + warmth * 30 + biasShift + Sim.getTuning().hueShift}, 40%, ${4 + field.bright * 6 + breath * 2}%, 1)`);
    bg.addColorStop(1, "#04050a");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // spotlight (the Watcher's agenda-setting light #78, #80)
    spotlight.tx += (spotlight.tx === 0 ? rnd(0, w) - spotlight.x : 0);
    if (Math.random() < 0.005) { spotlight.tx = rnd(w * 0.1, w * 0.9); spotlight.ty = rnd(h * 0.1, h * 0.9); }
    spotlight.x += (spotlight.tx - spotlight.x) * 0.02;
    spotlight.y += (spotlight.ty - spotlight.y) * 0.02;
    // popularity bias: spotlight drifts toward bright nodes
    const nodes = Sim.getNodes();
    let brightest = null, bb = -1;
    nodes.forEach(n => { if (!n.extinguished && n.bright > bb && Math.hypot(n.x - spotlight.x, n.y - spotlight.y) < 300) { bb = n.bright; brightest = n; } });
    if (brightest) { spotlight.tx += (brightest.x - spotlight.tx) * 0.01; spotlight.ty += (brightest.y - spotlight.ty) * 0.01; }
    const sp = ctx.createRadialGradient(spotlight.x, spotlight.y, 0, spotlight.x, spotlight.y, 200);
    sp.addColorStop(0, "rgba(200,220,255,0.06)");
    sp.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = sp;
    ctx.fillRect(0, 0, w, h);

    // filaments — width now scales with tie strength (invisible hierarchy)
    Sim.getEdges().forEach(e => {
      const a = nodes[e.a], b = nodes[e.b];
      if (!a || !b) return;
      ctx.strokeStyle = `rgba(160,180,220,${0.04 + e.strength * 0.08})`;
      ctx.lineWidth = 0.6 + e.strength * 0.9;
      ctx.beginPath();
      // organic curve for strong ties, straight for weak/engineered
      if (e.weak) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
      else {
        const mx = (a.x + b.x) / 2 + Math.sin(field.breath + e.a) * 8;
        const my = (a.y + b.y) / 2 + Math.cos(field.breath + e.b) * 8;
        ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(mx, my, b.x, b.y);
      }
      ctx.stroke();
    });

    // motes — now carry a small colored glow, like the nodes
    Sim.getMotes().forEach(m => {
      const a = nodes[m.a], b = nodes[m.b];
      if (!a || !b) return;
      const x = a.x + (b.x - a.x) * m.t, y = a.y + (b.y - a.y) * m.t;
      const fade = 1 - m.t * 0.6; // origin color decays → source amnesia (#1)
      drawGlow(x, y, 7, m.hue, 0.5 * fade);
      ctx.fillStyle = `hsla(${m.hue}, 80%, 74%, ${0.9 * fade})`;
      ctx.beginPath(); ctx.arc(x, y, 2.2, 0, 7); ctx.fill();
    });

    // nodes — same design, refined: colored glow + soft two-circle core + gentle twinkle
    nodes.forEach(n => {
      if (n.extinguished) {
        ctx.fillStyle = "rgba(60,60,70,0.25)";
        ctx.beginPath(); ctx.arc(n.x, n.y, 3, 0, 7); ctx.fill();
        return;
      }
      const pulse = 0.5 + 0.5 * Math.sin(n.phase);
      // twinkle: slow per-node glow-intensity variation (never size)
      const twinkle = 0.85 + 0.15 * Math.sin(Date.now() / 900 + n.id * 1.7);
      const r = (n.user ? 7 : 4.5) + pulse * 2 + n.preGlow * 3;
      if (n.user) {
        drawGlowWhite(n.x, n.y, r * 4, 0.5);
        const ug = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, r);
        ug.addColorStop(0, "rgba(255,255,255,1)");
        ug.addColorStop(0.65, "rgba(240,248,255,0.98)");
        ug.addColorStop(1, "rgba(190,220,255,0.85)");
        ctx.fillStyle = ug;
        ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, 7); ctx.fill();
      } else {
        drawGlow(n.x, n.y, r * 3.2, n.hue, (0.25 + n.bright * 0.4 + n.preGlow * 0.3) * twinkle);
        // soft core: base hue + smaller lighter inner — volume without a rim
        ctx.fillStyle = `hsla(${n.hue}, 75%, ${52 + n.bright * 18}%, 0.95)`;
        ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, 7); ctx.fill();
        ctx.fillStyle = `hsla(${n.hue}, 70%, ${68 + n.bright * 14}%, ${0.75 * twinkle})`;
        ctx.beginPath(); ctx.arc(n.x, n.y, r * 0.55, 0, 7); ctx.fill();
      }
    });

    /* #4 implicit processing: a sub-perceptual flicker near the user's node.
       Alpha 0.04 — below conscious detection, above zero effect. */
    if (!subThreshold && Math.random() < 0.008) {
      const user = Sim.getUserNode();
      subThreshold = { hue: Math.floor(rnd(0, 360)),
        x: user.x + rnd(-70, 70), y: user.y + rnd(-70, 70),
        until: performance.now() + 4000 };
    }
    if (subThreshold) {
      if (performance.now() > subThreshold.until) subThreshold = null;
      else drawGlow(subThreshold.x, subThreshold.y, 22, subThreshold.hue, 0.04);
    }

    // scan rings (#47): expanding circles at each searched window
    scanRings = scanRings.filter(r => r.alpha > 0.02);
    scanRings.forEach(r => {
      r.r += dt * 120; r.alpha *= 0.96;
      ctx.strokeStyle = `rgba(127,212,255,${r.alpha})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(r.x, r.y, r.r, 0, 7); ctx.stroke();
    });

    // routed thought path (#18): glowing polyline with travelling pulse
    if (activePath) {
      const nodes = Sim.getNodes();
      const age = (performance.now() - activePath.t0) / 1000;
      if (age > 12) { activePath = null; }
      else {
        const fade = Math.max(0, 1 - age / 12);
        ctx.strokeStyle = `rgba(255,255,255,${0.5 * fade})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        activePath.ids.forEach((id, i) => {
          const n = nodes[id];
          if (!n) return;
          i === 0 ? ctx.moveTo(n.x, n.y) : ctx.lineTo(n.x, n.y);
        });
        ctx.stroke();
        const prog = (age * 0.4) % 1;
        const seg = Math.min(activePath.ids.length - 1, Math.floor(prog * (activePath.ids.length - 1)));
        const frac = prog * (activePath.ids.length - 1) - seg;
        const a = nodes[activePath.ids[seg]], b = nodes[activePath.ids[seg + 1]];
        if (a && b) {
          const px = a.x + (b.x - a.x) * frac, py = a.y + (b.y - a.y) * frac;
          drawGlowWhite(px, py, 24, 0.8);
          ctx.fillStyle = "#fff";
          ctx.beginPath(); ctx.arc(px, py, 3, 0, 7); ctx.fill();
        }
      }
    }

    // replay highlights: rings + connecting lines around the event's actors
    if (replayHL) {
      if (performance.now() > replayHL.until) { replayHL = null; }
      else {
        const nodes = Sim.getNodes();
        const fade = Math.min(1, (replayHL.until - performance.now()) / 2000);
        ctx.strokeStyle = `rgba(255,255,255,${0.5 * fade})`;
        ctx.lineWidth = 1.5;
        for (let i = 0; i < replayHL.ids.length; i++) {
          const n = nodes[replayHL.ids[i]];
          if (!n) continue;
          ctx.beginPath(); ctx.arc(n.x, n.y, 16 + Math.sin(Date.now() / 200 + i) * 3, 0, 7); ctx.stroke();
          if (i > 0) {
            const p = nodes[replayHL.ids[i - 1]];
            if (p) { ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(n.x, n.y); ctx.stroke(); }
          }
        }
      }
    }

    // comets
    comets = comets.filter(c => c.t < 3);
    comets.forEach(c => {
      c.t += dt;
      const x = c.x + c.t * 200, y = c.y + c.t * 60;
      const grad = ctx.createLinearGradient(x - 80, y - 24, x, y);
      grad.addColorStop(0, "rgba(127,212,255,0)");
      grad.addColorStop(1, "rgba(200,240,255,0.8)");
      ctx.strokeStyle = grad; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x - 80, y - 24); ctx.lineTo(x, y); ctx.stroke();
    });

    // the Watcher: geometric eye at the edge (straight lines only)
    const ex = w - 46, ey = 54;
    ctx.strokeStyle = "rgba(127,212,255,0.5)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(ex - 22, ey); ctx.lineTo(ex - 12, ey - 9); ctx.lineTo(ex + 12, ey - 9);
    ctx.lineTo(ex + 22, ey); ctx.lineTo(ex + 12, ey + 9); ctx.lineTo(ex - 12, ey + 9);
    ctx.closePath(); ctx.stroke();
    ctx.fillStyle = "rgba(127,212,255,0.7)";
    ctx.beginPath(); ctx.arc(ex, ey, 4 + Math.sin(Date.now() / 800) * 1, 0, 7); ctx.fill();
    // straight sight-line to spotlight
    ctx.strokeStyle = "rgba(127,212,255,0.12)";
    ctx.beginPath(); ctx.moveTo(ex, ey); ctx.lineTo(spotlight.x, spotlight.y); ctx.stroke();

    // whisper-light vignette: focuses the eye, barely perceptible
    const vg = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.42, w / 2, h / 2, Math.max(w, h) * 0.72);
    vg.addColorStop(0, "rgba(0,0,0,0)");
    vg.addColorStop(1, "rgba(0,0,0,0.18)");
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, w, h);

    // global dim (yawn contagion #53)
    if (dimLevel > 0) {
      ctx.fillStyle = `rgba(0,0,5,${dimLevel})`;
      ctx.fillRect(0, 0, w, h);
      dimLevel = Math.max(0, dimLevel - dt * 0.1);
    }
  }

  function dimScreen() { dimLevel = 0.35; }

  /* ---------- tap-to-replay: show the event's actors on canvas ---------- */
  function replay(actorIds) {
    const nodes = Sim.getNodes();
    const ids = actorIds.filter(id => nodes[id] && !nodes[id].extinguished);
    if (!ids.length) return;
    replayHL = { ids, until: performance.now() + 7000 };
    ids.forEach(id => { nodes[id].preGlow = 2; nodes[id].bright = Math.min(1, nodes[id].bright + 0.4); });
  }

  /* ---------- curated live captions: one new mechanism at a time ---------- */
  function initFirstFireCaptions() {
    Ledger.onFirstFire(m => {
      const name = m.name[I18N.getLang()] || m.name.en;
      showCaption(innerWidth / 2, innerHeight * 0.12, "✦ " + name);
    });
  }

  /* ---------- loop with adaptive performance ---------- */
  function loop(ts) {
    if (!running) return;
    const dt = Math.min(0.05, (ts - lastFrame) / 1000 || 0.016);
    lastFrame = ts;
    // fps monitor → degrade gracefully (shed motes under sustained load)
    fps = fps * 0.95 + (1 / Math.max(dt, 0.001)) * 0.05;
    if (fps < 45) {
      Sim.getMotes().splice(0, Math.floor(Sim.getMotes().length * 0.2));
    }
    Sim.tick(dt * (reducedMotion ? 0.4 : 1));
    render(dt);
    requestAnimationFrame(loop);
  }

  /* FIX: startTime is exposed as a live getter on the module — the old
     `startTime: 0` literal was a stale copy that only worked because the
     DOMContentLoaded handler overwrote the property from outside. */
  return { init, dimScreen, replay, get startTime() { return startTime; } };
})();

document.addEventListener("DOMContentLoaded", () => {
  Main.init();
});
