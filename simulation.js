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

  const rnd = (a, b) => a + Math.random() * (b - a);
  const hueDist = (a, b) => { let d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

  /* ---------- graph: Watts–Strogatz (#17) ---------- */
  function init(w, h, n) {
    W = w; H = h;
    nodes = []; edges = []; motes = []; dormant = [];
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
    const targets = [...nd.neighbors].sort(() => Math.random() - 0.5).slice(0, Math.max(1, Math.round(nd.neighbors.length * virulence)));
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
    // complex contagion (#19): single exposure fades
    nd.pending[m.hue] = (nd.pending[m.hue] || 0) + 1;
    if (nd.pending[m.hue] >= 2 || m.strength > 1.5) {
      convert(nd, m.hue, m);
      delete nd.pending[m.hue];
    } else {
      setTimeout(() => { if (nd.pending[m.hue]) nd.pending[m.hue]--; }, 6000);
      if (Math.random() < 0.25) Ledger.log(19, {});
    }
    // three degrees of influence (#20): relay with decay, stop at 3 hops
    if (m.hops < 3 && Math.random() < 0.5 * m.strength) {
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
    // cultural evolution (#27): mutation on reproduction
    if (Math.random() < 0.06) {
      const mutated = (hue + rnd(-30, 30) + 360) % 360;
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

  /* ---------- whisper: word → hue, fragments distributed (#29, #34, #35) ---------- */
  function whisper(word) {
    if (!lexicon[word]) lexicon[word] = Math.floor(rnd(0, 360));
    lexiconDrift[word] = (lexiconDrift[word] || lexicon[word]) + rnd(-2, 2); // lexical drift (#35)
    const hue = lexiconDrift[word];
    emitPulse(0, hue, 1.6, word);
    // transactive memory (#29): distribute fragments
    const holders = nodes.filter(n => !n.user && !n.extinguished).sort(() => Math.random() - 0.5).slice(0, 6);
    holders.forEach((h, i) => h.memory.push({ word: word.split(" ")[i % word.split(" ").length] || word.slice(i, i + 3), hue }));
    userFragments.push({ word, hue, holders: holders.map(h => h.id) });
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
    const hues = nodes.map(n => n.hue);
    const mean = hues.reduce((a, b) => a + b, 0) / hues.length;
    return hues.reduce((a, h) => a + Math.pow(hueDist(h, mean), 2), 0) / hues.length;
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
    const central = nodes.reduce((best, n) => n.neighbors.length > best.neighbors.length ? n : best, nodes[1]);
    Ledger.log(43, { a: central.id, b: a[0].id }, null, [central.id, a[0].id]);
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
      // emotional contagion (#13): brightness follows neighbors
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
      // spontaneous emission
      if (!n.user && Math.random() < 0.0035 * speed * (0.5 + virulence)) emitPulse(n.id, n.hue, 1);
      // movement
      n.x += n.vx * dt * 12 * speed; n.y += n.vy * dt * 12 * speed;
      if (n.x < 0 || n.x > W) { n.vx *= -1; n.x = Math.max(0, Math.min(W, n.x)); }
      if (n.y < 0 || n.y > H) { n.vy *= -1; n.y = Math.max(0, Math.min(H, n.y)); }
      n.phase += dt * (0.8 + n.bright) * speed;
      n.preGlow = Math.max(0, n.preGlow - dt);
      n.bright += (0.5 - n.bright) * 0.001; // slow regression to mean
    });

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
  function setVirulence(v) { virulence = v; if (!Ledger.hasFired(24)) Ledger.log(24, {}); }
  function setRandomMode(v) { randomMode = v; }
  function setDeepTime(v) { deepTime = v; if (v) Ledger.log(51, {}); }
  function getUserNode() { return nodes[0]; }
  function getNodes() { return nodes; }
  function getEdges() { return edges; }
  function getMotes() { return motes; }
  function getField() { return { bright: fieldBright, breath: fieldBreath }; }
  function getUserFragments() { return userFragments; }
  function getStats() { return stats; }

  return { init, resize, tick, emitPulse, whisper, effervescence, comet, nearestNode, nodesNear,
           setPointer, setVirulence, setRandomMode, setDeepTime, getUserNode, getNodes, getEdges,
           getMotes, getField, getUserFragments, getStats, variance };
})();
