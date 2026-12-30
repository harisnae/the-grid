/* ============ i18n.js — dictionary-based, EN/DE, no dependencies ============ */
"use strict";

/* Global helpers (defined here because i18n.js loads first).
   Modules that define their own local versions simply shadow these.
   esc(): HTML-escape user-derived strings before they reach innerHTML. */
function rnd(a, b) { return a + Math.random() * (b - a); }
function esc(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}

const I18N = (() => {
  const STRINGS = {
    en: {
      "brand.title": "The Grid",
      "brand.sub": "you were always already in the network",
      "confess.button": "What just happened?",
      "whisper.placeholder": "whisper a short thought…",
      "whisper.send": "send whisper",
      "hint": "move · touch-and-hold to dwell · tap to pulse · whisper",
      "ledger.title": "Ledger",
      "ledger.close": "close",
      "ledger.show": "▸ show on canvas",
      "ledger.live": "▶ resume live logs",
      "ledger.frozen": "⏸ logs frozen",
      "ledger.tab.log": "What happened",
      "ledger.tab.answers": "Your answers",
      "ledger.tab.inventory": "The 85 mechanisms",
      "ledger.tab.controls": "Experiments",
      "ledger.empty": "Nothing yet. Watch. Interact. Return.",
      "dlg.empty": "No questions asked yet. Keep watching — the lattice will ask.",
      "dlg.youAnswered": "Your answer",
      "dlg.truth": "What actually happened",
      "ledger.fired": "{n} of 85 mechanisms have acted on you",
      "ctl.random": "Random mode (pure noise — or is it?)",
      "ctl.deeptime": "Deep time (evolutionary speed)",
      "ctl.virulence": "Pulse virulence (find the epidemic threshold)",
      "ctl.scan": "Scan the field for patterns",
      "ctl.send": "Send a thought to a distant mind",
      "ctl.note": "Every experiment here is one of the 85 mechanisms, made operable. Nothing leaves your browser.",
      "exit.title": "While you watched",
      "exit.intro": "This is what acted on you, and what it did. The artwork kept receipts.",
      "exit.close": "return to the grid",
      "poll.confidence": "How well do you remember this?",
      "poll.whyColor": "Why did you choose this color?",
      "poll.whichMode": "Which are you watching right now?",
      "poll.howMany": "How many minds are thinking what you're thinking?",
      "poll.didYouWhisper": "Did you whisper this word?",
      "poll.yes": "yes",
      "poll.no": "no",
      "poll.thanks": "Noted. It's in the ledger.",
      "cap.returned": "a fragment returns…",
      "suggest.accepted": "accepted",
      "time.min": "min",
      "streak.unit": "min resonance",
      /* tone A/B variants (#77) — chosen by the Watcher, revealed in the ledger */
      "ledger.empty.analytical": "No events recorded. Interaction increases sample size.",
      "ledger.empty.narrative": "Nothing yet. Watch. Interact. Return.",
      "exit.intro.analytical": "Summary of mechanisms that acted on you this session, with effect measurements. Data retained locally.",
      "exit.intro.narrative": "This is what acted on you, and what it did. The artwork kept receipts.",
      "poll.thanks.analytical": "Response recorded. Appended to the ledger.",
      "poll.thanks.narrative": "Noted. It's in the ledger."
    },
    de: {
      "brand.title": "Das Gitter",
      "brand.sub": "Sie waren schon immer Teil des Netzwerks",
      "confess.button": "Was ist passiert?",
      "whisper.placeholder": "flüstere einen kurzen Gedanken…",
      "whisper.send": "Flüster senden",
      "hint": "bewegen · gedrückt halten zum Verweilen · tippen für einen Puls · flüstern",
      "ledger.title": "Protokoll",
      "ledger.close": "schließen",
      "ledger.show": "▸ auf der Leinwand zeigen",
      "ledger.live": "▶ Live-Protokoll fortsetzen",
      "ledger.frozen": "⏸ Protokoll eingefroren",
      "ledger.tab.log": "Was geschah",
      "ledger.tab.answers": "Ihre Antworten",
      "ledger.tab.inventory": "Die 85 Mechanismen",
      "ledger.tab.controls": "Experimente",
      "ledger.empty": "Noch nichts. Schauen Sie zu. Interagieren Sie. Kehren Sie zurück.",
      "dlg.empty": "Noch keine Fragen gestellt. Schauen Sie weiter zu — das Gitter wird fragen.",
      "dlg.youAnswered": "Ihre Antwort",
      "dlg.truth": "Was tatsächlich geschah",
      "ledger.fired": "{n} von 85 Mechanismen haben auf Sie gewirkt",
      "ctl.random": "Zufallsmodus (reines Rauschen — oder doch nicht?)",
      "ctl.deeptime": "Tiefe Zeit (evolutionäre Geschwindigkeit)",
      "ctl.virulence": "Puls-Virulenz (finden Sie die epidemische Schwelle)",
      "ctl.scan": "Das Feld nach Mustern durchsuchen",
      "ctl.send": "Einen Gedanken an einen fernen Verstand senden",
      "ctl.note": "Jedes Experiment hier ist einer der 85 Mechanismen, bedienbar gemacht. Nichts verlässt Ihren Browser.",
      "exit.title": "Während Sie zugesehen haben",
      "exit.intro": "Das hat auf Sie gewirkt — und was es tat. Das Kunstwerk hat Quittungen geführt.",
      "exit.close": "zurück zum Gitter",
      "poll.confidence": "Wie gut erinnern Sie sich daran?",
      "poll.whyColor": "Warum haben Sie diese Farbe gewählt?",
      "poll.whichMode": "Was sehen Sie gerade an?",
      "poll.howMany": "Wie viele Verstände denken gerade das, was Sie denken?",
      "poll.didYouWhisper": "Haben Sie dieses Wort geflüstert?",
      "poll.yes": "ja",
      "poll.no": "nein",
      "poll.thanks": "Notiert. Es steht im Protokoll.",
      "cap.returned": "ein Fragment kehrt zurück…",
      "suggest.accepted": "übernommen",
      "time.min": "Min",
      "streak.unit": "Min Resonanz",
      "ledger.empty.analytical": "Keine Ereignisse aufgezeichnet. Interaktion erhöht die Stichprobengröße.",
      "ledger.empty.narrative": "Noch nichts. Schauen Sie zu. Interagieren Sie. Kehren Sie zurück.",
      "exit.intro.analytical": "Zusammenfassung der Mechanismen, die in dieser Sitzung auf Sie gewirkt haben, mit Effektmessungen. Daten bleiben lokal.",
      "exit.intro.narrative": "Das hat auf Sie gewirkt — und was es tat. Das Kunstwerk hat Quittungen geführt.",
      "poll.thanks.analytical": "Antwort erfasst. Dem Protokoll beigefügt.",
      "poll.thanks.narrative": "Notiert. Es steht im Protokoll."
    }
  };

  let lang = "en";
  let tone = null;   // #77: "analytical" | "narrative" | null (null = default copy)
  const listeners = [];

  function detect() {
    try {
      const stored = localStorage.getItem("lattice.lang");
      if (stored && STRINGS[stored]) return stored;
    } catch (e) { /* private mode */ }
    const list = navigator.languages && navigator.languages.length
      ? navigator.languages : [navigator.language || "en"];
    for (const tag of list) {
      const primary = String(tag).toLowerCase().split("-")[0];
      if (STRINGS[primary]) return primary;
    }
    return "en";
  }

  function t(key, params) {
    const L = STRINGS[lang] || STRINGS.en;
    // tone variant first (#77), then plain key, then EN fallback
    let s = (tone && (L[key + "." + tone] || STRINGS.en[key + "." + tone])) ||
            L[key] || STRINGS.en[key] || key;
    if (params) for (const [k, v] of Object.entries(params)) s = s.split("{" + k + "}").join(v);
    return s;
  }

  function plural(n, one, many) {
    return (lang === "de" ? n === 1 : n === 1) ? one : many;
  }

  function applyDOM() {
    document.documentElement.lang = lang;
    document.querySelectorAll("[data-i18n]").forEach(el => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll("[data-i18n-placeholder]").forEach(el => { el.placeholder = t(el.dataset.i18nPlaceholder); });
    document.querySelectorAll("[data-i18n-aria]").forEach(el => { el.setAttribute("aria-label", t(el.dataset.i18nAria)); });
    document.getElementById("lang-en").classList.toggle("active", lang === "en");
    document.getElementById("lang-de").classList.toggle("active", lang === "de");
    listeners.forEach(fn => fn(lang));
  }

  function setLang(l) {
    if (!STRINGS[l]) return;
    lang = l;
    try { localStorage.setItem("lattice.lang", l); } catch (e) {}
    applyDOM();
  }

  function setTone(tn) {
    tone = (tn === "analytical" || tn === "narrative") ? tn : null;
    applyDOM();   // re-render static copy with the chosen framing
  }

  function init() {
    lang = detect();
    applyDOM();
    document.getElementById("lang-en").addEventListener("click", () => setLang("en"));
    document.getElementById("lang-de").addEventListener("click", () => setLang("de"));
  }

  function onChange(fn) { listeners.push(fn); }
  function getLang() { return lang; }
  function fmtNum(n) { try { return new Intl.NumberFormat(lang === "de" ? "de-DE" : "en-US").format(n); } catch (e) { return String(n); } }
  function fmtTime(ms) {
    const m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000);
    return m > 0 ? `${m} ${t("time.min")} ${String(s).padStart(2, "0")}` : `${s}s`;
  }

  return { init, t, plural, setLang, setTone, getLang, onChange, fmtNum, fmtTime, detect };
})();
