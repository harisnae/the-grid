/* ============ ledger.js — the Ledger: paused archive, dialogues, polls, exit ============ */
"use strict";

const Ledger = (() => {
  const raw = [];              // full event history (for exit summary)
  const agg = new Map();       // mechanism id -> {count, params, time, actors, detail}
  const dialogues = [];        // {head, lines[], truth, time} — questions asked & answered
  const fired = new Set();     // mechanism ids that have fired
  let logEl, invEl, statsEl, open = false;
  let firstFireHook = null;
  let liveView = false;   // play/pause for the "What happened" stream

  function updateLiveBtn() {
    const b = document.getElementById("btn-live");
    if (b) b.textContent = I18N.t(liveView ? "ledger.frozen" : "ledger.live");
  }

  function init() {
    logEl = document.getElementById("log-list");
    invEl = document.getElementById("ledger-inventory");
    statsEl = document.getElementById("ledger-stats");

    document.getElementById("btn-live").addEventListener("click", () => {
      liveView = !liveView;
      updateLiveBtn();
      if (liveView) renderLog();
    });
    updateLiveBtn();

    document.getElementById("btn-confess").addEventListener("click", toggle);
    document.getElementById("ledger-close").addEventListener("click", close);
    document.querySelectorAll("#ledger-tabs .tab").forEach(btn => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#ledger-tabs .tab").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        document.querySelectorAll("#ledger-body > div").forEach(d => d.classList.remove("active"));
        document.getElementById("ledger-" + btn.dataset.tab).classList.add("active");
      });
    });
    buildInventory();
    I18N.onChange(() => { renderLog(); buildInventory(); renderDialogues(); updateStats(); updateLiveBtn(); });
    renderLog();
  }

  function toggle() { open ? close() : openSheet(); }
  function openSheet() {
    open = true;
    renderLog();
    renderDialogues();
    updateStats();
    const lg = document.getElementById("ledger");
    lg.classList.add("open");
    lg.setAttribute("aria-hidden", "false");
    lg.inert = false;   // focusable only while actually visible
  }
  function close() {
    // move focus out before hiding, so aria-hidden never masks a focused element
    const lg = document.getElementById("ledger");
    const focused = document.activeElement;
    if (focused && lg.contains(focused)) focused.blur();
    open = false;
    lg.classList.remove("open");
    lg.setAttribute("aria-hidden", "true");
    lg.inert = true;    // closed sheet: not focusable, not tabbable
  }
  function isOpen() { return open; }

  /* ---- core: log a mechanism firing (aggregated, frozen while open) ---- */
  function log(mechId, params, detail, actors) {
    const m = INV_BY_ID[mechId];
    if (!m) return;
    const first = !fired.has(mechId);
    fired.add(mechId);
    raw.push({ id: mechId, params: params || {}, detail, actors, time: Date.now(), first });
    if (raw.length > 600) raw.shift();

    const a = agg.get(mechId) || { count: 0, params: params || {}, actors: actors || null, detail, time: Date.now() };
    a.count++;
    a.params = params || a.params;   // keep the most recent firing's numbers
    a.actors = actors || a.actors;
    a.detail = detail || a.detail;
    a.time = Date.now();
    agg.set(mechId, a);

    // the log view is FROZEN by default while the sheet is open (reading mode);
    // the user can resume the live stream with the play button
    if (open) { updateStats(); if (liveView) renderLog(); }
    else if (first && firstFireHook) firstFireHook(m);

    markInventoryFired(mechId);
  }
  function hasFired(mechId) { return fired.has(mechId); }
  function count() { return fired.size; }
  function onFirstFire(fn) { firstFireHook = fn; }

  function msgFor(id, params) {
    const m = INV_BY_ID[id];
    let s = m.msg[I18N.getLang()] || m.msg.en;
    // params may carry user-whispered words — escape before they reach innerHTML
    if (params) for (const [k, v] of Object.entries(params)) s = s.split("{" + k + "}").join(esc(v));
    return s;
  }

  /* ---- the paused archive: one entry per mechanism, name-first ---- */
  function renderLog() {
    if (!logEl) return;
    if (!agg.size) { logEl.innerHTML = `<p class="log-empty">${I18N.t("ledger.empty")}</p>`; return; }
    logEl.innerHTML = "";
    const frag = document.createDocumentFragment();
    const sorted = [...agg.entries()].sort((x, y) => y[1].time - x[1].time);
    sorted.forEach(([id, a]) => {
      const m = INV_BY_ID[id];
      const div = document.createElement("div");
      div.className = "log-entry";
      const time = new Date(a.time - Main.startTime);
      const mm = String(time.getUTCMinutes()).padStart(2, "0"), ss = String(time.getUTCSeconds()).padStart(2, "0");
      const name = m.name[I18N.getLang()] || m.name.en;
      div.innerHTML =
        `<div class="log-head"><span class="num">#${id}</span>` +
        `<span class="log-msg"><strong>${name}</strong>${a.count > 1 ? ` <span class="count-badge">×${a.count}</span>` : ""}</span>` +
        `<span class="log-time">${mm}:${ss}</span></div>` +
        `<div class="log-detail">${msgFor(id, a.params)}<br><br>` +
        `${m.desc[I18N.getLang()] || m.desc.en} <em>(${m.cite})</em>` +
        (a.actors && a.actors.length ? `<br><button class="replay-btn">${I18N.t("ledger.show")}</button>` : "") +
        `</div>`;
      div.querySelector(".log-head").addEventListener("click", () => div.classList.toggle("expanded"));
      const rb = div.querySelector(".replay-btn");
      if (rb) rb.addEventListener("click", ev => {
        ev.stopPropagation();
        close();
        if (Main.replay) Main.replay(a.actors);
      });
      frag.appendChild(div);
    });
    logEl.appendChild(frag);
  }

  function updateStats() {
    if (statsEl) statsEl.textContent = I18N.t("ledger.fired", { n: fired.size });
  }

  function markInventoryFired(id) {
    const el = invEl && invEl.querySelector(`[data-mech="${id}"] .fired`);
    if (el) { el.textContent = "✓"; el.title = "×" + (agg.get(id) ? agg.get(id).count : 1); }
  }

  function buildInventory() {
    if (!invEl) return;
    invEl.innerHTML = "";
    let lastCat = null;
    INVENTORY.forEach(m => {
      if (m.cat !== lastCat) {
        lastCat = m.cat;
        const h = document.createElement("div");
        h.className = "inv-cat";
        h.textContent = INV_CATEGORIES[m.cat][I18N.getLang()] || INV_CATEGORIES[m.cat].en;
        invEl.appendChild(h);
      }
      const item = document.createElement("div");
      item.className = "inv-item";
      item.dataset.mech = m.id;
      const name = m.name[I18N.getLang()] || m.name.en;
      const desc = m.desc[I18N.getLang()] || m.desc.en;
      const a = agg.get(m.id);
      item.innerHTML =
        `<button><span class="num">${m.id}</span><span class="inv-name">${name}</span>` +
        `<span class="fired">${fired.has(m.id) ? "✓" : ""}</span></button>` +
        `<div class="inv-body">${a ? msgFor(m.id, a.params) + "<br><br>" : ""}${desc} <em>(${m.cite})</em></div>`;
      item.querySelector("button").addEventListener("click", () => item.classList.toggle("open"));
      invEl.appendChild(item);
    });
  }

  /* ---- dialogues: persistent record of questions, answers, reveals ---- */
  function dialogue(entry) {
    dialogues.push({ head: entry.head, lines: entry.lines || [], truth: entry.truth || null, time: Date.now() });
    if (open) renderDialogues();
  }

  function renderDialogues() {
    const el = document.getElementById("ledger-answers");
    if (!el) return;
    if (!dialogues.length) { el.innerHTML = `<p class="log-empty">${I18N.t("dlg.empty")}</p>`; return; }
    el.innerHTML = "";
    const frag = document.createDocumentFragment();
    [...dialogues].reverse().forEach(d => {
      const time = new Date(d.time - Main.startTime);
      const mm = String(time.getUTCMinutes()).padStart(2, "0"), ss = String(time.getUTCSeconds()).padStart(2, "0");
      const div = document.createElement("div");
      div.className = "dlg-card";
      let html = `<div class="dlg-head">${d.head} <span class="log-time">${mm}:${ss}</span></div>`;
      // NOTE: lines may embed user-whispered words; callers must pass them
      // through esc() (see main.js) — never raw input.
      d.lines.forEach(l => { html += `<div class="dlg-line">${l}</div>`; });
      if (d.truth) html += `<div class="dlg-truth">${d.truth}</div>`;
      div.innerHTML = html;
      frag.appendChild(div);
    });
    el.appendChild(frag);
  }

  /* ---- polls (queued: one at a time, never colliding) ---- */
  const pollQueue = [];
  let pollActive = false;
  let pollGen = 0;   // generation token: stale auto-dismiss timers must not kill newer polls

  function pollDone() {
    pollActive = false;
    if (pollQueue.length) {
      const [q, o, cb] = pollQueue.shift();
      poll(q, o, cb);
    }
  }

  function poll(questionKey, options, onAnswer) {
    if (pollActive) { pollQueue.push([questionKey, options, onAnswer]); return; }
    pollActive = true;
    const gen = ++pollGen;
    const card = document.getElementById("poll-card");
    const q = document.getElementById("poll-question");
    const opts = document.getElementById("poll-options");
    q.textContent = I18N.t(questionKey);
    opts.innerHTML = "";
    options.forEach(opt => {
      const b = document.createElement("button");
      b.textContent = opt.label;
      b.addEventListener("click", () => {
        card.hidden = true;
        pollDone();
        if (onAnswer) onAnswer(opt.value, opt.label);
      });
      opts.appendChild(b);
    });
    card.hidden = false;
    setTimeout(() => {
      // only dismiss if this timer belongs to the currently showing poll
      if (gen === pollGen && !card.hidden) { card.hidden = true; pollDone(); }
    }, 25000);
  }

  /* ---- exit summary: one card per mechanism that acted on you ---- */
  function exitSummary() {
    const list = document.getElementById("exit-list");
    document.getElementById("exit-intro").textContent = I18N.t("exit.intro");
    list.innerHTML = "";
    const frag = document.createDocumentFragment();
    [...agg.entries()].sort((x, y) => y[1].time - x[1].time).forEach(([id, a]) => {
      const m = INV_BY_ID[id];
      const div = document.createElement("div");
      div.className = "log-entry expanded";
      const name = m.name[I18N.getLang()] || m.name.en;
      div.innerHTML =
        `<div class="log-head"><span class="num">#${id}</span>` +
        `<span class="log-msg"><strong>${name}</strong>${a.count > 1 ? ` <span class="count-badge">×${a.count}</span>` : ""}</span></div>` +
        `<div class="log-detail">${msgFor(id, a.params)}<br><br>` +
        `${m.desc[I18N.getLang()] || m.desc.en} <em>(${m.cite})</em></div>`;
      frag.appendChild(div);
    });
    list.appendChild(frag);
    document.getElementById("exit-sheet").hidden = false;
    document.getElementById("exit-close").addEventListener("click", () => {
      document.getElementById("exit-sheet").hidden = true;
    }, { once: true });
  }

  return { init, log, hasFired, count, poll, dialogue, exitSummary, isOpen, openSheet, close,
           onFirstFire, entries: raw };
})();
