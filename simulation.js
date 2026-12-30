/* ============ simulation.js — the lattice: nodes, motes, Part A mechanisms ============ */
"use strict";

const Sim = (() => {
  const N_DEFAULT = 90;
  let nodes = [], edges = [], motes = [], dormant = [];
  let W = 800, H = 600, t = 0;
  let virulence = 0.4, randomMode = false, deepTime = false;
  let fieldBright = 0.5, fieldBreath = 0;
  let lexicon = {};            // word -> hue (drifts: #35)
  let lexiconDrift = {};
  let stats = { conversions: 0, collisions: 0, comets: 0, extinguish: [] };
  let userFragments = [];       // transactive memory: fragments of user's thought
  let pointer = { x: -999, y: -999, active: false, vx: 0, vy: 0 };

  /* Watcher-driven tuning (#64/#73): the bandit's chosen arm retunes the field.
     These defaults equal the pre-bandit behaviour, so nothing changes until
     the bandit converges. */
  let tuning = { pulseRate: 1, hueShift: 0, eventRate: 1 };
  /* Feed-bias treatment (#58/#85): the A/B experiment now has an actual
     treatment applied to the field, not just a measurement window. */
  let feedBias = null;

  /* #36 communication accommodation: per-node vocabularies of whispered words */
  let holderVocab = new Map();
  let whisperCount = 0;
  /* #28 cultural attraction: which cluster pairs have exchanged motes */
  let clusterExchange = new Set();
  /* #16 joint-action co-representation: throttle for the partner-prediction step */
  let lastCoRep = 0;

  const rnd = (a, b) => a + Math.random() * (b - a);
  const hueDist = (a, b) => { let d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

  /* ---------- graph: Watts–Strogatz (#17) ---------- */
  function init(w, h, n) {
    W = w; H = h;
    nodes = []; edges = []; motes = []; dormant = [];
    holderVocab = new Map(); whisperCount = 0;
    clusterExchange = new Set();
    n = n || N_DEFAULT;
    for (let i = 0; i < n; i++) {
      nodes.push({
        id: i, x: rnd(0.05, 0.95) * W, y: rnd(0.08, 0.92) * H,
        vx: 0, vy: 0, hue: Math.floor(rnd(0, 360)), privateHue: null,
        bright: rnd(0.3, 0.7), phase: rnd(0, Math.PI * 2),
        neighbors: [], pending: {}, memory: [], rewrites: 0,
        kLevel: 1 + Math.floor(rnd(0, 3)), tradition: Math.random() < 0.08,
        extinguished: false, hesitation: 0, lastEmit: 0, cluster: i % 6,
        preGlow: 0, user: i === 0
      });
    }
    // ring lattice, k=2 neighbors each side, rewire p=0.01
    const K = 2;
    for (let i = 0; i < n; i++) {
      for (let k = 1; k <= K; k++) {
        let j = (i + k) % n;
        if (Math.random() < 0.01) j = Math.floor(rnd(0, n)); // shortcut → weak tie (#22)
        if (j !== i && !edges.some(e => (e.a === i && e.b === j) || (e.a === j && e.b === i))) {
          edges.push({ a: i, b: j, strength: rnd(0.4, 1) });
        }
      }
    }
    edges.forEach(e => {
      const d = Math.hypot(nodes[e.a].x - nodes[e.b].x, nodes[e.a].y - nodes[e.b].y);
      e.weak = d > Math.hypot(W, H) * 0.28;
      nodes[e.a].neighbors.push(e.b); nodes[e.b].neighbors.push(e.a);
    });
    nodes[0].hue = 0; nodes[0].user = true; // the user's white node
    Ledger.log(17, { n: n });
  }

  function resize(w, h) {
    const sx = w / W, sy = h / H;
    W = w; H = h;
    nodes.forEach(nd => { nd.x *= sx; nd.y *= sy; });
  }

  /* ---------- pulses & motes (gossip routing #56, complex contagion #19) ---------- */
  function emitPulse(fromId, hue, strength, word) {
    const nd = nodes[fromId];
    if (!nd || nd.extinguished) return;
    /* #24 epidemic threshold: at virulence 0 a pulse reaches NO neighbor and
       dies at its origin — the threshold is now genuinely findable. */
    const count = Math.round(nd.neighbors.length * virulence);
    if (count <= 0) return;
    const targets = [...nd.neighbors].sort(() => Math.random() - 0.5).slice(0, count);
    targets.forEach(j => {
      motes.push({ a: fromId, b: j, t: 0, speed: rnd(0.25, 0.5), hue, origin: fromId,
                   hops: 1, strength: strength || 1, word: word || null, birth: t });
    });
    if (motes.length > 260) motes.splice(0, motes.length - 260);
  }

  function arrive(m) {
    const nd = nodes[m.b];
    if (!nd || nd.extinguished) return;
    // neural coupling: replay with lag (#32)
    nd.phase = (nd.phase + 0.3) % (Math.PI * 2);
    if (m.hops === 1 && m.origin === 0) Ledger.log(32, { n: Math.round(rnd(80, 300)) });
    // track inter-cluster contact for #28 (cultural attraction without exchange)
    if (nodes[m.a] && nodes[m.a].cluster !== nd.cluster) {
      const key = Math.min(nodes[m.a].cluster, nd.cluster) + "-" + Math.max(nodes[m.a].cluster, nd.cluster);
      clusterExchange.add(key);
    }
    // complex contagion (#19): single exposure fades.
    // pending counts now decay on SIMULATION time (t), not wall-clock time,
    // so deep-time mode no longer desyncs the contagion window.
    const prev = nd.pending[m.hue];
    const p = (prev && t <= prev.until) ? prev : { n: 0, until: t + 6 };
    p.n++;
    nd.pending[m.hue] = p;
    /* #25 homophily–contagion equivalence: in random (selection) mode, motes
       still travel — information flows — but minds do not convert by contagion.
       Convergence in that mode happens only through rewiring (see tick). */
    if (!randomMode && (p.n >= 2 || m.strength > 1.5)) {
      convert(nd, m.hue, m);
      delete nd.pending[m.hue];
    } else {
      if (Math.random() < 0.25) Ledger.log(19, {});
    }
    // three degrees of influence (#20): relay with decay, stop at 3 hops.
    // Relay probability now also scales with virulence (part of #24).
    if (m.hops < 3 && Math.random() < 0.5 * m.strength * (0.4 + virulence)) {
      const fwd = nd.neighbors[Math.floor(rnd(0, nd.neighbors.length))];
      if (fwd !== undefined && fwd !== m.origin) {
        motes.push({ a: m.b, b: fwd, t: 0, speed: rnd(0.25, 0.5), hue: m.hue,
                     origin: m.origin, hops: m.hops + 1, strength: m.strength * 0.6, word: m.word, birth: t });
      }
    } else if (m.hops >= 3 && m.origin === 0 && !Ledger.hasFired(20)) {
      Ledger.log(20, {});
    }
    // failed user pulses go dormant → incubation (#3)
    if (m.origin === 0 && m.hops >= 2 && Math.random() < 0.3) {
      dormant.push({ hue: m.hue, until: t + rnd(30, 90), word: m.word });
    }
    // weak ties carry novelty (#22)
    const e = edges.find(ed => (ed.a === m.a && ed.b === m.b) || (ed.b === m.a && ed.a === m.b));
    if (e && e.weak && hueDist(m.hue, nd.hue) > 60 && Math.random() < 0.3) Ledger.log(22, {});
  }

  function convert(nd, hue, m) {
    const old = nd.hue;
    // reconsolidation (#33): shimmer + blend
    nd.rewrites++;
    nd.hue = (nd.hue + hue) / 2 + rnd(-8, 8);
    nd.bright = Math.min(1, nd.bright + 0.15);
    stats.conversions++;
    if (nd.rewrites === 5) Ledger.log(33, { m: nd.rewrites }, null, [nd.id]);
    // cultural evolution (#27): mutation on reproduction —
    // under feed bias (#58) the mutation drifts warm/cold: the A/B treatment.
    if (Math.random() < 0.06) {
      let mutated = (hue + rnd(-30, 30) + 360) % 360;
      if (feedBias === "warmth") mutated = (mutated + 20) % 360;
      else if (feedBias === "cold") mutated = (mutated + 340) % 360;
      nd.hue = mutated;
      Ledger.log(27, { a: Math.round(hue), b: Math.round(mutated) });
    }
    // Aumann (#54): converged pairs stay converged
    if (m) {
      const src = nodes[m.a];
      if (src && hueDist(src.hue, nd.hue) < 5 && Math.random() < 0.2) Ledger.log(54, {});
    }
    // cascade detection (#21)
    if (stats.conversions % 40 === 0) Ledger.log(21, { n: Math.round(rnd(12, 40)) });
    // diffusion S-curve (#23)
    if (stats.conversions === 100) Ledger.log(23, { a: Math.round(hue), i: 12, m: 45, l: 33 });
    if (old !== nd.hue && nd.user) Watcher.onUserConverted(hue);
  }

  /* ---------- whisper: word → hue, fragments distributed (#29, #34, #35, #36) ---------- */
  function whisper(word) {
    whisperCount++;
    if (!lexicon[word]) lexicon[word] = Math.floor(rnd(0, 360));
    lexiconDrift[word] = (lexiconDrift[word] || lexicon[word]) + rnd(-2, 2); // lexical drift (#35)
    const hue = lexiconDrift[word];
    emitPulse(0, hue, 1.6, word);
    // transactive memory (#29): distribute fragments
    const holders = nodes.filter(n => !n.user && !n.extinguished).sort(() => Math.random() - 0.5).slice(0, 6);
    // communication accommodation (#36): vocabulary overlap between holders,
    // measured before and after this whisper's fragments are distributed
    const ids = holders.map(h => h.id);
    const overlapBefore = whisperCount > 1 ? pairwiseOverlap(ids) : 0;
    holders.forEach((h, i) => {
      const frag = word.split(" ")[i % word.split(" ").length] || word.slice(i, i + 3);
      h.memory.push({ word: frag, hue });
      const s = holderVocab.get(h.id) || new Set();
      s.add(frag); holderVocab.set(h.id, s);
    });
    const overlapAfter = whisperCount > 1 ? pairwiseOverlap(ids) : 0;
    if (whisperCount >= 3 && overlapAfter > overlapBefore + 0.02) {
      Ledger.log(36, { a: Math.round(overlapBefore * 100), b: Math.round(overlapAfter * 100) });
    }
    userFragments.push({ word, hue, holders: ids });
    Ledger.log(29, { n: Math.max(4, Math.round(100 / 6)) });
    // lexical drift confession
    if (Object.keys(lexicon).length > 2 && Math.random() < 0.5) {
      Ledger.log(35, { w: word, a: Math.round(lexicon[word]), b: Math.round(hue) });
    }
    // linguistic relativity (#34): category boundaries
    if (Object.keys(lexicon).length === 3) {
      Ledger.log(34, { a: Math.round(hue), b: Math.round((hue + 40) % 360) });
    }
    return hue;
  }

  function pairwiseOverlap(ids) {
    // average Jaccard overlap of holder vocabularies — the #36 measurement
    let sum = 0, pairs = 0;
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const a = holderVocab.get(ids[i]) || new Set(), b = holderVocab.get(ids[j]) || new Set();
      if (!a.size || !b.size) continue;
      let inter = 0;
      a.forEach(w => { if (b.has(w)) inter++; });
      sum += inter / (a.size + b.size - inter);
      pairs++;
    }
    return pairs ? sum / pairs : 0;
  }

  /* ---------- DRM semantic lure (#9) ----------
     In this artwork's language, a word's meaning IS its hue: every whispered
     word is mapped into the hue circle by the lexicon. A true "semantic
     neighbor" of the whispered word is therefore another known word whose
     hue lies nearby. Read-only over the session lexicon — nothing mutates.
     Returns null when no neighbor exists yet (first whisper, or nothing
     within 60°), in which case the caller returns the word itself and the
     event becomes the legitimate #1 source-amnesia path, not a fake #9. */
  function semanticLure(word) {
    const hue = lexiconDrift[word] !== undefined ? lexiconDrift[word] : lexicon[word];
    if (hue === undefined) return null;
    let best = null, bd = 1e9;
    Object.keys(lexicon).forEach(w => {
      if (w === word) return;
      const wh = lexiconDrift[w] !== undefined ? lexiconDrift[w] : lexicon[w];
      const d = hueDist(wh, hue);
      if (d < bd) { bd = d; best = w; }
    });
    return (best !== null && bd <= 60) ? best : null;
  }

  /* ---------- scheduled / emergent events ---------- */
  function effervescence() { // #26
    const before = variance();
    nodes.forEach(n => { n.phase = 0; n.bright = Math.min(1, n.bright + 0.3); });
    fieldBright = 1;
    setTimeout(() => {
      const after = variance();
      Ledger.log(26, { n: Math.max(5, Math.round((1 - after / before) * 100)) });
    }, 9000);
    Ledger.log(48, {}); // regression to the mean, pre-announced (#48)
  }

  function variance() {
    // circular mean of hues (the old linear mean was wrong for hue space:
    // 350° and 10° averaged to 180° instead of 0°)
    let sx = 0, sy = 0, count = 0;
    nodes.forEach(n => {
      if (n.extinguished) return;
      sx += Math.cos(n.hue * Math.PI / 180); sy += Math.sin(n.hue * Math.PI / 180);
      count++;
    });
    if (!count) return 0;
    const mean = Math.atan2(sy / count, sx / count) * 180 / Math.PI;
    let sum = 0;
    nodes.forEach(n => { if (!n.extinguished) sum += Math.pow(hueDist(n.hue, mean), 2); });
    return sum / count;
  }

  function yawn() { // #53
    const src = nodes[Math.floor(rnd(1, nodes.length))];
    if (!src || src.extinguished) return;
    let front = [src.id], done = new Set();
    let step = 0;
    const iv = setInterval(() => {
      const next = [];
      front.forEach(id => {
        const n = nodes[id];
        if (!n || done.has(id)) return;
        done.add(id); n.bright = Math.max(0.15, n.bright - 0.25);
        n.neighbors.forEach(nb => { if (!done.has(nb)) next.push(nb); });
      });
      front = next; step++;
      if (step > 4 || front.length === 0) {
        clearInterval(iv);
        Ledger.log(53, {}, null, [src.id]);
        Main.dimScreen(); // cross-species: artwork → observer
      }
    }, 700);
  }

  function comet() { // #46 Littlewood
    stats.comets++;
    Ledger.log(46, { n: stats.comets });
    return { x: rnd(0, W), y: rnd(0, H * 0.4), t: 0 };
  }

  function extinguish() { // #60 Werther
    const cand = nodes.filter(n => !n.user && !n.extinguished);
    if (cand.length < 10) return;
    const victim = cand[Math.floor(rnd(0, cand.length))];
    victim.extinguished = true;
    stats.extinguish.push(t);
    Ledger.log(60, {}, null, [victim.id]);
    // extended mind (#59): neighbors held its memory; losing neighbors degrades recall
    victim.neighbors.forEach(nb => nodes[nb] && nodes[nb].memory.pop());
    if (victim.neighbors.includes(0) || nodes[0].neighbors.includes(victim.id)) Ledger.log(59, {});
  }

  function checkCollisions() { // #45 birthday
    const sigs = new Map();
    nodes.forEach(n => {
      if (n.extinguished) return;
      const sig = Math.round(n.hue / 10) + ":" + Math.round(n.phase * 2);
      if (sigs.has(sig)) {
        stats.collisions++;
        if (stats.collisions === 5) Ledger.log(45, { n: stats.collisions, m: Math.round(nodes.length / 23 * 5) });
      } else sigs.set(sig, 1);
    });
  }

  function checkRamsey() { // #50
    if (Math.random() > 0.005) return;
    for (const e1 of edges) for (const e2 of edges) {
      if (e1 === e2) continue;
      const shared = e1.a === e2.a || e1.a === e2.b || e1.b === e2.a || e1.b === e2.b;
      if (!shared) continue;
      const c = nodes[e1.a], d = nodes[e1.b], f = nodes[e2.a === e1.a || e2.a === e1.b ? e2.b : e2.a];
      if (c && d && f && !c.extinguished && !d.extinguished && !f.extinguished &&
          hueDist(c.hue, d.hue) < 15 && hueDist(d.hue, f.hue) < 15 && hueDist(c.hue, f.hue) < 15) {
        [c, d, f].forEach(n => n.preGlow = 1);
        Ledger.log(50, {});
        return;
      }
    }
  }

  function checkMultiples() { // #41, #42
    if (Math.random() > 0.004) return;
    const clusters = {};
    nodes.forEach(n => { if (!n.extinguished && !n.user) (clusters[n.cluster] = clusters[n.cluster] || []).push(n); });
    const keys = Object.keys(clusters);
    if (keys.length < 2) return;
    const a = clusters[keys[0]], b = clusters[keys[1]];
    const novel = Math.floor(rnd(0, 360));
    a[0].hue = novel; b[0].hue = novel;
    a[0].bright = 1; b[0].bright = 1;
    Ledger.log(41, { n: 2 }, null, [a[0].id, b[0].id]);
    Ledger.log(42, {});
    // Stigler (#43): attribute to most central, not origin
    // (central node must be alive — the old reduce could pick an extinguished one)
    const alive = nodes.filter(n => !n.extinguished && !n.user);
    const central = alive.reduce((best, n) => n.neighbors.length > best.neighbors.length ? n : best, alive[0] || nodes[1]);
    if (central) Ledger.log(43, { a: central.id, b: a[0].id }, null, [central.id, a[0].id]);
  }

  function prematureDiscovery() { // #44
    if (Math.random() > 0.01) return;
    const density = edges.length / nodes.length;
    if (density < 2.2) {
      const n = nodes[Math.floor(rnd(1, nodes.length))];
      if (n && !n.extinguished) { n.hue = (n.hue + 180) % 360; n.bright = 0.2; }
      Ledger.log(44, { a: Math.round(n ? n.hue : 0), n: Math.round(rnd(2, 4)) });
    }
  }

  /* ---------- #16 joint-action co-representation ----------
     A linked node represents the user's drag task as its own: it moves toward
     the PREDICTED endpoint (current pointer position + velocity × 200ms).
     Returns the measured prediction accuracy for the ledger. */
  function coRepresent() {
    if (!pointer.active || Date.now() - lastCoRep < 600) return null;
    lastCoRep = Date.now();
    const user = nodes[0];
    const nb = user.neighbors.map(i => nodes[i]).filter(x => x && !x.extinguished);
    if (!nb.length) return null;
    const p = nb[Math.floor(rnd(0, nb.length))];
    const tx = pointer.x + pointer.vx * 200, ty = pointer.y + pointer.vy * 200;
    p.vx += (tx - p.x) * 0.002; p.vy += (ty - p.y) * 0.002;
    p.preGlow = Math.max(p.preGlow, 0.4);
    const err = Math.hypot(tx - p.x, ty - p.y);
    return { acc: Math.max(0, 1 - err / 400), id: p.id };
  }

  /* ---------- #25 random (selection) mode: rewiring instead of contagion ----------
     In random mode minds never adopt a hue by exposure; instead they rewire —
     dropping edges to dissimilar minds and linking to similar strangers.
     Clusters still homogenize, but by selection. Outwardly indistinguishable
     from contagion mode: that is Shalizi & Thomas's point. Edge count is
     preserved so rendering and every other mechanism are structurally unaffected. */
  function rewire(n) {
    const dissimilar = n.neighbors.map(i => nodes[i])
      .filter(x => x && !x.extinguished && hueDist(x.hue, n.hue) > 90);
    if (!dissimilar.length) return;
    const drop = dissimilar[Math.floor(rnd(0, dissimilar.length))];
    const idx = edges.findIndex(e => (e.a === n.id && e.b === drop.id) || (e.b === n.id && e.a === drop.id));
    if (idx < 0) return;
    const candidates = nodes.filter(x => x.id !== n.id && !x.extinguished &&
      !n.neighbors.includes(x.id) && hueDist(x.hue, n.hue) < 40);
    if (!candidates.length) return;
    const add = candidates[Math.floor(rnd(0, candidates.length))];
    edges.splice(idx, 1);
    n.neighbors = n.neighbors.filter(i => i !== drop.id);
    drop.neighbors = drop.neighbors.filter(i => i !== n.id);
    edges.push({ a: n.id, b: add.id, strength: 0.5, weak: false });
    n.neighbors.push(add.id); add.neighbors.push(n.id);
  }

  /* ---------- #28 cultural attraction confession ----------
     Two clusters that have never exchanged a mote, both drifting toward the
     same attractor hue: the same idea re-emerging independently. */
  function checkAttractionConvergence() {
    if (Ledger.hasFired(28)) return;
    const attractors = [40, 160, 280];
    for (const at of attractors) {
      const close = nodes.filter(x => !x.user && !x.extinguished && hueDist(x.hue, at) < 12);
      for (let i = 0; i < close.length; i++) for (let j = i + 1; j < close.length; j++) {
        const a = close[i], b = close[j];
        if (a.cluster === b.cluster) continue;
        const key = Math.min(a.cluster, b.cluster) + "-" + Math.max(a.cluster, b.cluster);
        if (!clusterExchange.has(key)) {
          Ledger.log(28, { a: at }, null, [a.id, b.id]);
          return;
        }
      }
    }
  }

  /* ---------- main tick ---------- */
  function tick(dt) {
    t += dt;
    const speed = deepTime ? 8 : 1;

    nodes.forEach(n => {
      if (n.extinguished) return;
      // drift + herding (#37): occasionally pick direction from neighbors
      if (Math.random() < 0.004 * speed) {
        const nb = n.neighbors.map(i => nodes[i]).filter(x => x && !x.extinguished);
        if (nb.length && Math.random() < 0.7) {
          const avg = nb.reduce((a, x) => ({ x: a.x + x.vx, y: a.y + x.vy }), { x: 0, y: 0 });
          n.vx = avg.x / nb.length + rnd(-0.1, 0.1); n.vy = avg.y / nb.length + rnd(-0.1, 0.1);
          if (Math.random() < 0.05) Ledger.log(37, { n: n.id });
        } else { n.vx = rnd(-0.3, 0.3); n.vy = rnd(-0.3, 0.3); }
      }
      // chameleon effect (#11): mimic pointer near cursor
      if (pointer.active) {
        const d = Math.hypot(n.x - pointer.x, n.y - pointer.y);
        if (d < 120 && !n.user) {
          n.vx += (pointer.vx - n.vx) * 0.08; n.vy += (pointer.vy - n.vy) * 0.08;
          n.preGlow = Math.max(n.preGlow, 0.5); // motor resonance pre-activation (#30)
        }
      }
      /* #25: contagion mechanisms are gated OFF in random mode; the selection
         (rewiring) branch runs instead. Everything else is untouched. */
      if (randomMode) {
        if (!n.user && Math.random() < 0.004 * speed) rewire(n);
      } else {
        // conformity (#14): cluster hue gravity
        if (!n.user && Math.random() < 0.01 * speed) {
          const nb = n.neighbors.map(i => nodes[i]).filter(x => x && !x.extinguished);
          const same = nb.filter(x => hueDist(x.hue, n.hue) < 30);
          if (nb.length && same.length / nb.length > 0.7 && hueDist(n.hue, n.privateHue ?? n.hue) >= 0) {
            if (hueDist(n.hue, same[0].hue) > 10 && Math.random() < 0.3) {
              n.hue += (same[0].hue - n.hue) * 0.2;
              if (Math.random() < 0.15) Ledger.log(14, { t: Math.round(rnd(3, 20)) + "s" }, null, [n.id, same[0].id]);
            }
          }
        }
        // cultural attraction (#28): attractor basins
        if (!n.user && Math.random() < 0.002 * speed) {
          const attractors = [40, 160, 280];
          const pull = attractors.reduce((best, a) => hueDist(n.hue, a) < hueDist(n.hue, best) ? a : best, attractors[0]);
          n.hue += (((pull - n.hue + 540) % 360 - 180) * 0.05);
        }
      }
      // emotional contagion (#13): brightness follows neighbors (mood travels in both modes)
      if (Math.random() < 0.02 * speed) {
        const nb = n.neighbors.map(i => nodes[i]).filter(x => x && !x.extinguished);
        if (nb.length) {
          const avg = nb.reduce((a, x) => a + x.bright, 0) / nb.length;
          n.bright += (avg - n.bright) * 0.15;
          if (Math.abs(avg - n.bright) > 0.3 && Math.random() < 0.1) Ledger.log(13, { a: n.neighbors[0], n: nb.length, t: "9s" });
        }
      }
      // interactive alignment (#12) + inter-brain synchrony (#31)
      if (Math.random() < 0.008 * speed) {
        const j = n.neighbors[Math.floor(rnd(0, n.neighbors.length))];
        const other = nodes[j];
        if (other && !other.extinguished && !n.extinguished) {
          n.phase += (other.phase - n.phase) * 0.1;
          if (Math.abs(Math.sin(n.phase) - Math.sin(other.phase)) < 0.05 && Math.random() < 0.2) {
            Ledger.log(12, { n: Math.round(rnd(120, 300)) });
            Ledger.log(31, { n: (0.8 + Math.random() * 0.15).toFixed(2) });
          }
        }
      }
      // pluralistic ignorance (#40): private preference hidden
      if (n.privateHue === null && Math.random() < 0.001) n.privateHue = (n.hue + rnd(60, 180)) % 360;
      if (n.privateHue !== null && Math.random() < 0.0008) {
        Ledger.log(40, { n: Math.round(rnd(5, 12)), t: Math.round(rnd(5, 15)) + " min" });
      }
      // animal conformity / traditions (#52)
      if (n.tradition && Math.random() < 0.002) Ledger.log(52, { n: n.id });
      // level-k hesitation (#39)
      if (Math.random() < 0.0015 * speed) {
        n.hesitation = rnd(0.5, 2);
        if (Math.random() < 0.3) Ledger.log(39, { n: n.id, t: n.hesitation.toFixed(1) + "s" });
      }
      if (n.hesitation > 0) { n.hesitation -= dt; return; }
      // spontaneous emission — pulse rate retuned by the bandit (#64/#73)
      if (!n.user && Math.random() < 0.0035 * speed * (0.5 + virulence) * tuning.pulseRate) emitPulse(n.id, n.hue, 1);
      // movement
      n.x += n.vx * dt * 12 * speed; n.y += n.vy * dt * 12 * speed;
      if (n.x < 0 || n.x > W) { n.vx *= -1; n.x = Math.max(0, Math.min(W, n.x)); }
      if (n.y < 0 || n.y > H) { n.vy *= -1; n.y = Math.max(0, Math.min(H, n.y)); }
      n.phase += dt * (0.8 + n.bright) * speed;
      n.preGlow = Math.max(0, n.preGlow - dt);
      n.bright += (0.5 - n.bright) * 0.001; // slow regression to mean
    });

    // #28: check for independent convergence toward the same attractor
    if (Math.random() < 0.02) checkAttractionConvergence();

    // motes
    for (let i = motes.length - 1; i >= 0; i--) {
      const m = motes[i];
      m.t += m.speed * dt * speed;
      if (m.t >= 1) { arrive(m); motes.splice(i, 1); }
    }
    // dormant incubation (#3)
    for (let i = dormant.length - 1; i >= 0; i--) {
      if (t > dormant[i].until) {
        const d = dormant.splice(i, 1)[0];
        const host = nodes[Math.floor(rnd(1, nodes.length))];
        if (host && !host.extinguished) {
          emitPulse(host.id, (d.hue + host.hue) / 2, 1.8, d.word);
          Ledger.log(3, { n: Math.round(rnd(2, 6)) });
        }
      }
    }
    // field breathing
    const avgB = nodes.reduce((a, n) => a + (n.extinguished ? 0 : n.bright), 0) / nodes.length;
    fieldBright += (avgB - fieldBright) * 0.02;
    fieldBreath += dt * (0.5 + fieldBright);

    if (Math.random() < 0.02) checkCollisions();
    if (Math.random() < 0.01) checkRamsey();
    if (Math.random() < 0.008) checkMultiples();
    if (Math.random() < 0.01) prematureDiscovery();
    if (Math.random() < 0.0007) extinguish();
    if (Math.random() < 0.0004) yawn();
  }

  /* ---------- helpers ---------- */
  function nearestNode(x, y, excludeUser) {
    let best = null, bd = 1e9;
    nodes.forEach(n => {
      if (n.extinguished || (excludeUser && n.user)) return;
      const d = Math.hypot(n.x - x, n.y - y);
      if (d < bd) { bd = d; best = n; }
    });
    return best;
  }
  function nodesNear(x, y, r) {
    return nodes.filter(n => !n.extinguished && Math.hypot(n.x - x, n.y - y) < r);
  }
  function setPointer(x, y, active) {
    pointer.vx = x - pointer.x; pointer.vy = y - pointer.y;
    pointer.x = x; pointer.y = y; pointer.active = active;
  }
  /* #24: the confession fires only once the user has actually moved the slider
     meaningfully away from the default — not on the first incidental touch. */
  function setVirulence(v) {
    virulence = v;
    if (!Ledger.hasFired(24) && Math.abs(v - 0.4) > 0.15) Ledger.log(24, {});
  }
  function setRandomMode(v) { randomMode = v; }
  function setDeepTime(v) { deepTime = v; if (v) Ledger.log(51, {}); }
  function setTuning(v) { tuning = v || { pulseRate: 1, hueShift: 0, eventRate: 1 }; }
  function getTuning() { return tuning; }
  function setFeedBias(b) { feedBias = b; }
  function getFeedBias() { return feedBias; }
  function getUserNode() { return nodes[0]; }
  function getNodes() { return nodes; }
  function getEdges() { return edges; }
  function getMotes() { return motes; }
  function getField() { return { bright: fieldBright, breath: fieldBreath }; }
  function getUserFragments() { return userFragments; }
  function getStats() { return stats; }

  return { init, resize, tick, emitPulse, whisper, effervescence, comet, nearestNode, nodesNear,
           setPointer, setVirulence, setRandomMode, setDeepTime, coRepresent, semanticLure,
           setTuning, getTuning, setFeedBias, getFeedBias,
           getUserNode, getNodes, getEdges, getMotes, getField, getUserFragments, getStats, variance };
})();
