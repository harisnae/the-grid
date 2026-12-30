/* ============ watcher.js — the AI layer: real client-side models on your data ============ */
"use strict";

const Watcher = (() => {
  /* ---- tracking state (#61) ---- */
  const trace = {
    events: [],            // {type, x, y, t}
    clicks: [], dwells: {}, // hue-region -> ms
    pauses: [], whispers: [], suggestions: {shown: 0, accepted: 0},
    pointerPath: [], lastActive: Date.now(), sessionStart: Date.now(),
    spotlightFollows: 0, spotlightTotal: 0, defaultsAccepted: 0, defaultsTotal: 0
  };
  const HUE_BINS = 12;
  let markov = {};          // state -> {next: count}  (#62)
  let logistic = { w: [0.1, 0.1, 0.1, 0.1], correct: 0, total: 0, lastPred: 0 }; // (#61)
  let bandit = { arms: ["calm", "vivid", "eventful"], alpha: [1, 1, 1], beta: [1, 1, 1], chosen: null }; // (#64)
  let behavior = { vec: [0, 0, 0, 0], cohort: null, cohortIds: [], lookalikeHits: 0, lookalikeTotal: 0 }; // (#63, #67, #71, #82)
  let ngrams = {};          // word -> {next: count}   (#70)
  let churn = { lastInteraction: Date.now(), prediction: null }; // (#68)
  let affect = { valence: 0, arousal: 0.5 }; // (#69)
  let ab = { feedBias: null, feedBiasStart: 0, tone: null, emissionsDuringBias: { pos: 0, neg: 0 } }; // (#58, #77, #85)
  let streak = { count: 0, active: false }; // (#76)
  let linkPred = { predicted: new Set(), hits: 0, total: 0 }; // (#81)
  let engagementRate = [];

  /* #75 variable-ratio reinforcement: rare events + the interaction rate
     in the 60s before vs after each one — the schedule's actual effect. */
  let rareEvents = [];
  let vrLogged = false;

  /* #64/#73: the bandit's chosen arm now actually retunes the artwork.
     These values are written into Sim via setTuning(); the defaults in Sim
     equal today's behaviour, so nothing changes until the bandit converges. */
  const ARM_EFFECTS = {
    calm:     { pulseRate: 0.7,  hueShift: -18, eventRate: 0.7 },
    vivid:    { pulseRate: 1.0,  hueShift: 22,  eventRate: 1.0 },
    eventful: { pulseRate: 1.25, hueShift: 0,   eventRate: 1.7 }
  };

  const STATES = ["move", "dwell", "click", "whisper", "idle"];

  /* ---- event ingestion ---- */
  function track(type, x, y) {
    const now = Date.now();
    trace.events.push({ type, x, y, t: now });
    if (trace.events.length > 3000) trace.events.shift();
    trace.lastActive = now;
    churn.lastInteraction = now;
    // Markov update (#62)
    if (trace.events.length > 1) {
      const prev = trace.events[trace.events.length - 2].type;
      markov[prev] = markov[prev] || {};
      markov[prev][type] = (markov[prev][type] || 0) + 1;
    }
    // logistic training: predict quadrant of click from dwell history (#61)
    if (type === "click" && x !== undefined) {
      const quad = (x > innerWidth / 2 ? 1 : 0) + (y > innerHeight / 2 ? 2 : 0);
      const feats = featureVector();
      /* FIX: the prediction now actually uses the features (dot product),
         instead of argmax of the weights — a real one-vs-all linear model. */
      const pred = argmax(feats.map((f, i) => f * logistic.w[i]));
      logistic.total++;
      if (pred === quad) logistic.correct++;
      const err = (quad === pred ? 0 : 1);
      feats.forEach((f, i) => { if (i < 4) logistic.w[i] += 0.05 * (err ? (quad === i ? f : -f) : 0); });
      if (logistic.total === 12) Ledger.log(61, { n: Math.round(100 * logistic.correct / Math.max(1, logistic.total)) });
    }
    if (type === "move" && x !== undefined) {
      trace.pointerPath.push({ x, y, t: now });
      if (trace.pointerPath.length > 500) trace.pointerPath.shift();
    }
    // #62 sequence models: evaluate the Markov model's real accuracy and
    // confess its current next-state prediction once enough stream exists
    if (trace.events.length === 60 && !Ledger.hasFired(62)) {
      let correct = 0, total = 0;
      for (let i = trace.events.length - 30; i < trace.events.length; i++) {
        const prev = trace.events[i - 1] && trace.events[i - 1].type;
        const actual = trace.events[i].type;
        const row = markov[prev];
        if (!row) continue;
        const pred = Object.entries(row).sort((a, b) => b[1] - a[1])[0][0];
        total++; if (pred === actual) correct++;
      }
      const lastRow = markov[trace.events[trace.events.length - 1].type];
      const nextPred = lastRow ? Object.entries(lastRow).sort((a, b) => b[1] - a[1])[0][0] : "move";
      if (total) Ledger.log(62, { w: nextPred, n: Math.round(100 * correct / total) });
    }
    updateAffect();
    updateBehaviorVector();
  }
  function argmax(arr) { return arr.indexOf(Math.max(...arr)); }
  function featureVector() {
    const dw = Object.values(trace.dwells);
    const totalDwell = dw.reduce((a, b) => a + b, 0) || 1;
    return [
      (trace.dwells["q0"] || 0) / totalDwell,
      (trace.dwells["q1"] || 0) / totalDwell,
      (trace.dwells["q2"] || 0) / totalDwell,
      (trace.dwells["q3"] || 0) / totalDwell
    ];
  }

  /* ---- affective computing (#69): tempo + pauses → valence/arousal ---- */
  function updateAffect() {
    const recent = trace.events.slice(-40);
    const dt = recent.length > 1 ? (recent[recent.length - 1].t - recent[0].t) / (recent.length - 1) : 1000;
    affect.arousal = Math.max(0, Math.min(1, 1 - dt / 2000));
    const pauseRate = trace.pauses.length / 20;
    affect.valence = Math.max(-1, Math.min(1, affect.arousal - 0.3 - pauseRate * 0.2));
    if (trace.events.length === 200) Ledger.log(69, { w: affect.valence > 0 ? "positive / engaged" : "flat / withdrawing" });
  }

  /* ---- behavior vector + embedding (#63) ---- */
  function updateBehaviorVector() {
    const v = featureVector();
    const clickEntropy = entropy(trace.clicks.map(c => (c.x > innerWidth / 2 ? 1 : 0)));
    const tempo = affect.arousal;
    behavior.vec = [...v.slice(0, 2), clickEntropy, tempo];
    if (trace.events.length === 150) {
      Ledger.log(63, {});
      assignCohort();
    }
  }
  function entropy(bits) {
    if (!bits.length) return 0;
    const p = bits.reduce((a, b) => a + b, 0) / bits.length;
    if (p === 0 || p === 1) return 0;
    return -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p));
  }

  /* ---- cohort clustering (#82) + collaborative filtering (#67) + look-alike (#71) ---- */
  function assignCohort() {
    const nodes = Sim.getNodes();
    const sim = nodes.filter(n => !n.user && !n.extinguished).map(n => ({
      n, d: Math.hypot(n.vx, n.vy) / 2 + (1 - n.bright) * 0.5
    })).sort((a, b) => a.d - b.d);
    behavior.cohortIds = sim.slice(0, 6).map(s => s.n.id);
    behavior.cohort = sim[0] ? sim[0].n.cluster : 0;
    Ledger.log(82, { n: behavior.cohortIds.length, m: Math.round(rnd(10, 30)) });
    // collaborative filtering: pre-render what similar minds emit (#67)
    const twins = behavior.cohortIds.map(id => nodes[id]).filter(Boolean);
    const predictedHue = twins.length ? twins.reduce((a, n) => a + n.hue, 0) / twins.length : 0;
    setTimeout(() => {
      const actual = twins.length ? twins.reduce((a, n) => a + n.hue, 0) / twins.length : 0;
      const hit = Math.abs(predictedHue - actual) < 30;
      behavior.lookalikeTotal++;
      if (hit) behavior.lookalikeHits++;
      Ledger.log(67, { n: Math.round(100 * behavior.lookalikeHits / behavior.lookalikeTotal) });
      Ledger.log(71, { n: Math.round(100 * behavior.lookalikeHits / behavior.lookalikeTotal) });
    }, 15000);
    // look-alike: pre-ring nodes that will drift toward user hue (#71)
    const user = Sim.getUserNode();
    nodes.forEach(n => {
      if (!n.user && !n.extinguished && hueDist(n.hue, user.hue) < 50 && Math.random() < 0.3) n.preGlow = 1;
    });
  }
  function hueDist(a, b) { let d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }

  /* ---- bandit (#64, #73): retunes the artwork — for real now ---- */
  function banditStep() {
    // reward = engagement (interactions per minute since last step)
    const mins = (Date.now() - (bandit.lastStep || trace.sessionStart)) / 60000;
    const recentEvents = trace.events.filter(e => e.t > (bandit.lastStep || trace.sessionStart)).length;
    const reward = Math.min(1, recentEvents / Math.max(0.5, mins) / 20);
    engagementRate.push(reward);
    if (bandit.chosen !== null) {
      if (reward > 0.3) bandit.beta[bandit.chosen] += 1; else bandit.alpha[bandit.chosen] += 1;
    }
    // Thompson sample
    let best = 0, bestSample = -1;
    bandit.arms.forEach((arm, i) => {
      const s = sampleBeta(bandit.alpha[i], bandit.beta[i]);
      if (s > bestSample) { bestSample = s; best = i; }
    });
    bandit.chosen = best;
    bandit.lastStep = Date.now();
    /* FIX: the chosen arm is now APPLIED — pulse rate, field warmth and
       event rate are genuinely retuned. The confession is now true. */
    Sim.setTuning(ARM_EFFECTS[bandit.arms[best]] || { pulseRate: 1, hueShift: 0, eventRate: 1 });
    if (trace.events.length > 300) {
      Ledger.log(64, { w: bandit.arms[best] });
      Ledger.log(73, { t: I18N.fmtTime(Date.now() - trace.sessionStart) });
    }
    return bandit.arms[best];
  }
  function sampleBeta(a, b) {
    const x = gammaSample(a), y = gammaSample(b);
    return x / (x + y || 1);
  }
  function gammaSample(k) {
    if (k < 1) k += 1;
    const d = k - 1 / 3, c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x, v;
      do { x = Math.random(); v = 1 + c * gauss(); } while (v <= 0);
      v = v * v * v;
      const u = Math.random();
      if (u < 1 - 0.0331 * x * x * x * x) return d * v;
      if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v || 1e-9))) return d * v;
    }
  }
  function gauss() { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

  /* ---- n-gram whisper suggestions (#70) ---- */
  function learnWord(word) {
    const words = word.toLowerCase().split(/\s+/).filter(Boolean);
    words.forEach((w, i) => {
      if (i < words.length - 1) {
        ngrams[w] = ngrams[w] || {};
        ngrams[w][words[i + 1]] = (ngrams[w][words[i + 1]] || 0) + 1;
      }
      ngrams[""] = ngrams[""] || {};
      ngrams[""][w] = (ngrams[""][w] || 0) + 1;
    });
  }
  function suggest(prefix) {
    const words = prefix.toLowerCase().split(/\s+/).filter(Boolean);
    const last = words[words.length - 1] || "";
    const cands = ngrams[last] || ngrams[""] || {};
    const sorted = Object.entries(cands).sort((a, b) => b[1] - a[1]).slice(0, 3).map(e => e[0]);
    /* FIX: only count suggestions as "shown" when something was actually
       rendered — empty suggestion boxes no longer dilute the #70 metric. */
    if (sorted.length) trace.suggestions.shown += sorted.length;
    return sorted;
  }
  function acceptSuggestion(word) {
    trace.suggestions.accepted++;
    const rate = Math.round(100 * trace.suggestions.accepted / Math.max(1, trace.suggestions.shown));
    if (trace.suggestions.accepted === 3) Ledger.log(70, { n: rate });
    /* #74 feedback loops: the accepted word was derived from your OWN earlier
       whispers (n-grams train only on them) and now shapes what you whisper
       next — the loop, measured. */
    if (word && trace.whispers.length > 1 && !Ledger.hasFired(74)) {
      const w = String(word).toLowerCase();
      const fromEarlier = trace.whispers.slice(0, -1)
        .some(prev => prev.toLowerCase().split(/\s+/).includes(w));
      if (fromEarlier) Ledger.log(74, {});
    }
  }

  /* ---- churn prediction (#68) ---- */
  function churnStep() {
    const idle = (Date.now() - churn.lastInteraction) / 1000;
    const p = Math.min(0.95, idle / 120);
    churn.prediction = p;
    if (p > 0.6 && !Ledger.hasFired(68)) {
      Ledger.log(68, { w: I18N.fmtTime(Date.now() - trace.sessionStart + 120000), n: Math.round(p * 100) });
    }
  }

  /* ---- feed-valence A/B experiment (#58, #85) — now with a real treatment ---- */
  function startFeedBias() {
    ab.feedBias = Math.random() < 0.5 ? "warmth" : "cold";
    ab.feedBiasStart = Date.now();
    ab.emissionsDuringBias = { pos: 0, neg: 0 };
    Sim.setFeedBias(ab.feedBias);   // the treatment: mutation drift + field warmth
    setTimeout(() => {
      const shift = ab.emissionsDuringBias.pos - ab.emissionsDuringBias.neg;
      Ledger.log(58, { w: ab.feedBias === "warmth" ? "warmth" : "coldness", t: "4 min", n: Math.abs(shift) });
      Ledger.log(85, {});
      ab.feedBias = null;
      Sim.setFeedBias(null);
    }, 240000);
  }
  function onUserConverted(hue) {
    if (ab.feedBias) {
      const warm = hue < 90 || hue > 300;
      warm ? ab.emissionsDuringBias.pos++ : ab.emissionsDuringBias.neg++;
    }
  }

  /* ---- tone framing A/B (#77) — now actually applied ---- */
  function chooseTone() {
    ab.tone = behavior.vec[3] > 0.5 ? "analytical" : "narrative";
    I18N.setTone(ab.tone);   // the ledger's copy now really is framed for you
    Ledger.log(77, { w: ab.tone });
    return ab.tone;
  }

  /* ---- link prediction (#81) ---- */
  function linkPredictionStep() {
    const nodes = Sim.getNodes();
    const user = Sim.getUserNode();
    const near = Sim.nodesNear(user.x, user.y, 200).filter(n => !n.user);
    near.forEach(n => {
      if (!linkPred.predicted.has(n.id) && Math.random() < 0.4) {
        linkPred.predicted.add(n.id);
        linkPred.total++;
        n.preGlow = 1; // pre-grow the filament visually
      }
    });
    if (linkPred.total > 5) {
      const hits = [...linkPred.predicted].filter(id => {
        const n = nodes[id];
        return n && hueDist(n.hue, user.hue) < 40;
      }).length;
      Ledger.log(81, { n: Math.round(100 * hits / linkPred.total) });
    }
  }

  /* ---- agenda-setting measurement (#78) + popularity bias (#80) ---- */
  function spotlightFollow(followed) {
    trace.spotlightTotal++;
    if (followed) trace.spotlightFollows++;
    if (trace.spotlightTotal === 20) {
      Ledger.log(78, { n: Math.round(100 * trace.spotlightFollows / trace.spotlightTotal) });
      Ledger.log(80, {});
    }
  }

  /* ---- defaults (#79) ---- */
  function defaultAccepted() {
    trace.defaultsTotal++;
    if (trace.defaultsTotal === 2) Ledger.log(79, { n: Math.round(100 * trace.defaultsAccepted / trace.defaultsTotal) });
  }

  /* ---- streak (#76) — now with a visible streak ---- */
  function streakStep() {
    const mins = (Date.now() - trace.sessionStart) / 60000;
    if (mins > 10 && !streak.active) {
      streak.active = true; streak.count = Math.floor(mins);
      Ledger.log(76, { t: I18N.fmtTime(Date.now() - trace.sessionStart) });
    }
    // the resonance streak, rendered — it existed to make you fear losing it
    const el = document.getElementById("streak");
    if (el) {
      el.hidden = !streak.active;
      if (streak.active) el.textContent = "◈ " + streak.count + " " + I18N.t("streak.unit");
    }
  }

  /* ---- cross-session recognition (#83) ---- */
  function crossSession() {
    let prior = null;
    try { prior = JSON.parse(localStorage.getItem("lattice.prior") || "null"); } catch (e) {}
    const visits = prior ? prior.visits + 1 : 1;
    try { localStorage.setItem("lattice.prior", JSON.stringify({ visits, last: Date.now() })); } catch (e) {}
    if (visits > 1) {
      Ledger.log(83, { w: I18N.getLang() === "de" ? "Willkommen zurück." : "Welcome back." });
    }
    return visits;
  }

  /* ---- homophily exploitation (#84) ---- */
  function homophilyStep() {
    const user = Sim.getUserNode();
    const near = Sim.nodesNear(user.x, user.y, 250).filter(n => !n.user);
    if (near.length > 3) {
      const avgHue = near.reduce((a, n) => a + n.hue, 0) / near.length;
      const inferred = avgHue < 120 ? "novelty-seeking" : avgHue < 240 ? "stability-seeking" : "intensity-seeking";
      Ledger.log(84, {});
      return inferred;
    }
    return null;
  }

  /* ---- GNN-lite (#66): message passing predicts hues ---- */
  let gnn = { correct: 0, total: 0 };
  function gnnStep() {
    const nodes = Sim.getNodes();
    let correct = 0, total = 0;
    nodes.forEach(n => {
      if (n.user || n.extinguished || !n.neighbors.length) return;
      const nb = n.neighbors.map(i => nodes[i]).filter(x => x && !x.extinguished);
      if (!nb.length) return;
      const pred = nb.reduce((a, x) => a + x.hue, 0) / nb.length; // mean-field message passing
      total++;
      if (hueDist(pred, n.hue) < 45) correct++;
    });
    gnn.correct = correct; gnn.total = total;
    if (gnn.total > 0 && !Ledger.hasFired(66)) {
      Ledger.log(66, { n: Math.round(100 * gnn.correct / gnn.total) });
    }
  }

  /* ---- filter bubble (#57) ---- */
  function bubbleStep() {
    const edges = Sim.getEdges(), nodes = Sim.getNodes();
    const user = Sim.getUserNode();
    let thinned = 0;
    edges.forEach(e => {
      if (e.a !== 0 && e.b !== 0) return;
      const other = nodes[e.a === 0 ? e.b : e.a];
      if (other && hueDist(other.hue, user.hue) > 90) {
        e.strength = Math.max(0.05, e.strength - 0.02);
        thinned++;
      }
    });
    if (thinned > 4 && Math.random() < 0.02) Ledger.log(57, { n: Math.round(rnd(8, 25)) });
  }

  /* ---- #72 receptive windows: comet timing based on learned activity ---- */
  function receptivity() {
    // normalized interaction rate over the last 60s — the learned window
    const now = Date.now();
    const recent = trace.events.filter(e => e.t > now - 60000).length;
    return Math.min(1, 0.15 + recent / 40);
  }

  /* ---- #75 variable-ratio reinforcement: measure the schedule's effect ---- */
  function rareEvent() { rareEvents.push(Date.now()); }
  function checkVariableRatio() {
    if (vrLogged || rareEvents.length < 2) return;
    const now = Date.now();
    let reinforced = 0, done = 0;
    rareEvents.forEach(ts => {
      if (now - ts < 60000) return; // after-window not yet complete
      done++;
      const before = trace.events.filter(e => e.t > ts - 60000 && e.t <= ts).length;
      const after = trace.events.filter(e => e.t > ts && e.t <= ts + 60000).length;
      if (after > before) reinforced++;
    });
    if (done >= 2 && reinforced >= 2) {
      vrLogged = true;
      Ledger.log(75, {});
    }
  }

  /* ---- periodic driver ---- */
  function step() {
    churnStep();
    streakStep();
    gnnStep();
    bubbleStep();
    linkPredictionStep();
    checkVariableRatio();
    if (Math.random() < 0.05) homophilyStep();
    if (!ab.feedBias && Math.random() < 0.02) startFeedBias();
    if (!ab.tone && trace.events.length > 400) chooseTone();
  }

  /* ---- dwell tracking (#5, #6) ---- */
  function addDwell(quadrant, ms) {
    trace.dwells["q" + quadrant] = (trace.dwells["q" + quadrant] || 0) + ms;
    if (trace.dwells["q" + quadrant] > 8000 && !Ledger.hasFired(5)) {
      const bins = Object.entries(trace.dwells).sort((a, b) => b[1] - a[1]);
      Ledger.log(5, { a: bins[0][0], b: bins[1] ? bins[1][0] : "q1", n: Math.round(bins[0][1] / Math.max(1, bins[1] ? bins[1][1] : 1)) });
    }
    // mere exposure (#6): filament grows toward passively visited node
    if (ms > 3000 && Math.random() < 0.3) {
      const near = Sim.nodesNear(trace.pointerPath.length ? trace.pointerPath[trace.pointerPath.length - 1].x : 0,
                                 trace.pointerPath.length ? trace.pointerPath[trace.pointerPath.length - 1].y : 0, 150);
      const target = near.find(n => !n.user);
      if (target) {
        const edges = Sim.getEdges();
        if (!edges.some(e => (e.a === 0 && e.b === target.id) || (e.b === 0 && e.a === target.id))) {
          edges.push({ a: 0, b: target.id, strength: 0.3, weak: false });
          Sim.getNodes()[0].neighbors.push(target.id);
          target.neighbors.push(0);
          Ledger.log(6, { n: target.id });
        }
      }
    }
  }
  function addPause(ms) { trace.pauses.push({ ms, t: Date.now() }); }
  function addClick(x, y) { trace.clicks.push({ x, y, t: Date.now() }); }
  function addWhisper(w) { trace.whispers.push(w); learnWord(w); }

  return { track, step, banditStep, suggest, acceptSuggestion, addDwell, addPause, addClick,
           addWhisper, onUserConverted, spotlightFollow, defaultAccepted, crossSession,
           receptivity, rareEvent,
           getAffect: () => affect, getTrace: () => trace, getBandit: () => bandit };
})();
