"use strict";
// The static phone app's "laptop": answers the same /api/... calls as
// chesscoach/web/app.py, from the weekly bundle (data/bundle.json) and the
// progress kept on this phone. No chess rules here: every position a puzzle
// can reach was worked out by Python (chesscoach/web/export.py); this file
// plays those scripts back with the rules of chesscoach/puzzles/attempt.py,
// the schedules of puzzles/schedule.py and puzzles/sm2.py, the session picking of
// puzzles/session.py, storage/puzzles.py and openings/repertoire.py.
// Loads as a plain script in the browser (window.CoachLocal) and in Node
// (module.exports) for the tests.

(function (root) {
  const BOX_DAYS = { 1: 1, 2: 3, 3: 7, 4: 21 };
  const TOP_BOX = 4;
  const MIN_SHARE = 0.05; // every tactic keeps this share of new puzzles
  const NEW_PER_SESSION = 3; // never-seen course lines per session
  const MENU_ONLY = ["blunder", "choose"]; // plus every course set ("rep:...")
  const GAME_SETS = { blunders: "blunder", punish: "punish", choose: "choose" };
  const STORE_KEY = "chess-coach-progress-v1";
  // SM-2 for the opening drills (puzzles/sm2.py): ease in per mille.
  const SM2_PREFIXES = ["opening:", "repertoire:"];
  const START_EASE = 2500, MIN_EASE = 1300, LAPSE_EASE = -200, HARD_EASE = -150, EASY_EASE = 150;
  const HARD_FACTOR = 1200, EASY_BONUS = 1300, GRADUATING_DAYS = 1, EASY_DAYS = 4;
  const EASY_SECONDS_PER_MOVE = 4, REQUEUE_GAP = 3;
  const AGAIN_NOTE = "It comes back later in this session.";
  const STUDY_NOTE = "It comes back later in this session: then play it from memory.";

  class ApiError extends Error {}

  // --- Schedule (puzzles/schedule.py) -------------------------------------
  // Local midnight starting the day `days` days after the day of `now`.
  function midnightAfter(now, days) {
    const d = new Date(now * 1000);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + days); // calendar days: safe across daylight-saving changes
    return Math.floor(d.getTime() / 1000);
  }

  function nextState(state, correct, now) {
    const box = state ? state[0] : 1;
    const newBox = correct ? Math.min(box + 1, TOP_BOX) : 1;
    return [newBox, midnightAfter(now, BOX_DAYS[newBox])];
  }

  // --- Anki's SM-2 for the opening drills (puzzles/sm2.py) ------------------
  const usesSm2 = (tactic) => SM2_PREFIXES.some((x) => tactic.startsWith(x));

  function grade(solved, helped, seconds, ownMoves) {
    if (!solved) return "again";
    if (helped) return "hard";
    return seconds <= EASY_SECONDS_PER_MOVE * Math.max(ownMoves, 1) ? "easy" : "good";
  }

  const ownMoves = (p) => (p.safe || p.choose ? 1 : p.steps.length); // a script step per own move

  function attemptGrade(a, seconds) {
    const solved = a.done && a.finished.status === "solved";
    return grade(solved, a.hinted || a.slips > 0, seconds, ownMoves(a.p));
  }

  const withNote = (message, note) => `${message}${/[.!?]$/.test(message) ? "" : "."} ${note}`;
  // The current puzzle was put back into the queue after an earlier play.
  const isRepeat = (s) => s.puzzles.slice(0, s.index).some((q) => q.id === s.puzzles[s.index].id);
  const requeueAt = (index, length, gap = REQUEUE_GAP) => Math.min(index + 1 + gap, length);
  const scaled = (days, perMille) => Math.floor((days * perMille + 500) / 1000);

  // A card's state is [box, due] (Leitner) or [box, due, ease, interval] (SM-2).
  const BOX_INTERVALS = { 1: 1, 2: 3, 3: 7, 4: 21 };

  function review(state, g, now) {
    if (state && state.length < 4) state = [state[0], state[1], START_EASE, BOX_INTERVALS[state[0]]]; // a Leitner state
    if (!state) {
      const days = g === "easy" ? EASY_DAYS : GRADUATING_DAYS;
      return [g === "good" || g === "easy" ? 2 : 1, midnightAfter(now, days), START_EASE, days];
    }
    let [box, , ease, days] = state, newDays;
    if (g === "again") {
      ease += LAPSE_EASE; newDays = 1; box = 1;
    } else { // as Anki: each answer waits at least a day longer than the one before it
      const hard = Math.max(days + 1, scaled(days, HARD_FACTOR));
      const good = Math.max(hard + 1, scaled(days, ease));
      const easy = Math.max(good + 1, scaled(scaled(days, ease), EASY_BONUS));
      newDays = { hard, good, easy }[g];
      ease += { hard: HARD_EASE, good: 0, easy: EASY_EASE }[g];
      box = Math.min(box + 1, TOP_BOX);
    }
    return [box, midnightAfter(now, newDays), Math.max(ease, MIN_EASE), newDays];
  }

  // --- One try at one puzzle (puzzles/attempt.py) --------------------------
  class Attempt {
    constructor(p, rng = Math.random) {
      this.p = p;
      this.k = 0; // index into p.steps
      this.hinted = false;
      this.studied = false;
      this.slips = 0;
      this.finished = null;
      this.lastMove = p.last_move;
      if (p.choose) {
        this.fen = p.choose.fen;
        this.candidates = shuffle([...p.choose.candidates], rng);
      } else {
        this.fen = (p.safe || p.steps[0]).fen;
        this.candidates = [];
      }
    }

    get done() { return this.finished !== null; }
    get solved() { return this.done && this.finished.status === "solved" && !this.hinted; }
    get clean() {
      return this.solved || (this.studied && this.done && this.finished.status === "solved" && !this.slips);
    }
    get ownBlunder() { return !!this.p.safe && this.p.source === "own"; }
    get solverWhite() { return (this.p.choose || this.p.safe || this.p.steps[0]).fen.split(" ")[1] === "w"; }

    legal() {
      if (this.done) return [];
      if (this.p.choose) return this.candidates.map((c) => c.uci);
      return (this.p.safe ? this.p.safe.legal : this.p.steps[this.k].legal).split(" ").filter(Boolean);
    }

    finish(status, message) {
      this.finished = { status, message };
      return { status, message, reply: null, expected: null };
    }

    blunderStory(nameBest = true) {
      const s = this.p.safe;
      const best = nameBest && s.best ? ` The engine's best was ${s.best_san}.` : "";
      return `In the game you played ${s.trap_san}.${best}`;
    }

    choiceStory() {
      const c = this.p.choose;
      const safe = c.candidates.find((x) => x.uci === c.safe_move);
      const played = c.candidates.find((x) => x.uci !== c.safe_move);
      return `${safe.san} is safe; ${played ? played.san : ""} was the blunder you played in the game.`;
    }

    hint() {
      if (this.p.choose) {
        return "Hint: for each move, ask what it leaves undefended and what your opponent could take or check next.";
      }
      if (this.ownBlunder) {
        this.hinted = true;
        return `Hint: in the game you played ${this.p.safe.trap_san} here. Find something better.`;
      }
      if (this.p.safe) return "Hint: look at what your opponent threatens before you move.";
      const s = this.p.steps[this.k];
      this.hinted = true;
      if (this.p.kind === "line") {
        this.slips += 1;
        return `Hint: in this line you play ${s.san}.`;
      }
      return `Hint: move your ${s.piece} on ${s.move.slice(0, 2)}.`;
    }

    skip() {
      if (this.p.choose) return this.finish("failed", this.choiceStory());
      if (this.ownBlunder) return this.finish("failed", this.blunderStory());
      if (this.p.safe) return this.finish("failed", `The trap here was ${this.p.safe.trap_san}.`);
      return this.finish("failed", `Solution: ${this.p.steps[this.k].rest}`);
    }

    submit(uci) {
      if (this.done) throw new ApiError("this puzzle is already finished");
      if (!this.legal().includes(uci)) {
        throw new ApiError(this.p.choose ? `${uci} is not one of the choices` : `illegal move ${uci}`);
      }
      if (this.p.choose) return this.submitChoice(uci);
      if (this.p.safe) return this.ownBlunder ? this.submitOwnBlunder(uci) : this.submitSafe(uci);
      const s = this.p.steps[this.k];
      if (this.p.kind === "line" && uci !== s.move) {
        this.hinted = true; // shown the move: the line is not known yet
        this.slips += 1;
        return { status: "continue", reply: null, expected: s.move,
                 message: `Not this line's move. Here you play ${s.san}: play it to go on.` };
      }
      const mates = this.p.kind === "line" ? {} : (s.mates || {});
      if (uci !== s.move && !(uci in mates)) {
        return this.finish("failed", `Not this time. Solution: ${s.rest}`);
      }
      this.lastMove = uci;
      this.fen = uci === s.move ? s.after : mates[uci];
      const mated = uci === s.move ? s.mate : true;
      if (mated || this.k + 1 >= this.p.steps.length) return this.finish("solved", this.solvedMessage());
      const message = `Correct. Opponent plays ${s.reply_san}.`;
      this.k += 1;
      this.fen = this.p.steps[this.k].fen;
      this.lastMove = s.reply;
      return { status: "continue", message, reply: s.reply, expected: null };
    }

    solvedMessage() {
      if (this.p.kind === "line") {
        if (this.studied) return "Line complete.";
        return this.hinted ? "Line complete, with help." : "Line complete!";
      }
      return this.hinted ? "Solved, with a hint." : "Solved!";
    }

    submitSafe(uci) {
      const s = this.p.safe;
      if (uci === s.trap) return this.finish("failed", `That is the trap: ${s.trap_san} loses material.`);
      if (uci in s.safe) return this.finish("solved", `Safe. The trap here was ${s.trap_san}.`);
      return this.finish("failed", `That loses material too. The trap here was ${s.trap_san}.`);
    }

    submitOwnBlunder(uci) {
      const s = this.p.safe;
      let story = this.blunderStory();
      if (uci === s.trap) return this.finish("failed", `That is your game move again: a blunder. ${story}`);
      const best = !!s.best && uci === s.best;
      if (best || uci in s.safe) {
        const praise = best ? "The best move!" : "Good, that move is safe.";
        story = this.blunderStory(!best);
        this.fen = s.safe[uci];
        this.lastMove = uci;
        return this.finish("solved", `${praise} ${story}`);
      }
      return this.finish("failed", `That loses too much as well. ${story}`);
    }

    submitChoice(uci) {
      const story = this.choiceStory();
      if (uci === this.p.choose.safe_move) {
        this.fen = this.p.choose.after;
        this.lastMove = uci;
        return this.finish("solved", `Right! ${story}`);
      }
      return this.finish("failed", `That is the blunder. ${story}`);
    }
  }

  function shuffle(list, rng) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  }

  // --- Progress kept on the phone -------------------------------------------
  // attempts: [id, at, correct, seconds, tactic]; states: {id: [box, due]}.
  function emptyProgress() { return { attempts: [], states: {} }; }

  // Union of two progress records. Attempts are the same when id and time
  // match; for each puzzle, the side with its latest attempt owns the schedule.
  function mergeProgress(a, b) {
    const seen = new Map();
    for (const row of [...a.attempts, ...b.attempts]) seen.set(`${row[0]}|${row[1]}`, row);
    const attempts = [...seen.values()].sort((x, y) => x[1] - y[1]);
    const latest = (p) => {
      const out = {};
      for (const [id, at] of p.attempts) out[id] = Math.max(out[id] ?? -Infinity, at);
      return out;
    };
    const la = latest(a), lb = latest(b);
    const states = { ...b.states };
    for (const [id, st] of Object.entries(a.states)) {
      // Only a strictly newer attempt wins: on a tie the laptop has seen that
      // attempt and may have reset the card since (a trap fallen for in a game).
      if (!(id in states) || (la[id] ?? -Infinity) > (lb[id] ?? -Infinity)) states[id] = st;
    }
    return { attempts, states };
  }

  function storage() {
    try { return root.localStorage || null; } catch { return null; }
  }

  // --- Progress page (progress.py) -------------------------------------------
  const BUNDLE_VERSION = 2; // web/export.py BUNDLE_VERSION
  const CHART_WEEKS = 12, RECENT_WEEKS = 4, MIN_GAMES = 10, TOLERANCE = 0.15, ALL = "*";

  function weekOf(ts) { // Monday (local time) of the week, YYYY-MM-DD
    const d = new Date(ts * 1000);
    d.setHours(12, 0, 0, 0); // midday: safe from daylight-saving shifts
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return isoDate(d);
  }

  function isoDate(d) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function chartWeeks(now, n = CHART_WEEKS) {
    const [y, m, day] = weekOf(now).split("-").map(Number);
    return Array.from({ length: n }, (_, i) => isoDate(new Date(y, m - 1, day - 7 * (n - 1 - i), 12)));
  }

  function verdict(earlier, recent, games) {
    if (Math.min(...games) < MIN_GAMES || earlier === null || recent === null) return "few games";
    if (earlier === 0) return recent ? "new" : "same";
    const change = (recent - earlier) / earlier;
    return change <= -TOLERANCE ? "better" : change >= TOLERANCE ? "worse" : "same";
  }

  function rate(rows) {
    const games = rows.reduce((s, r) => s + r.games, 0);
    return [games ? rows.reduce((s, r) => s + r.mistakes, 0) / games : null, games];
  }

  function median(xs) {
    const s = [...xs].sort((a, b) => a - b), mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  function themeProgress(tactic, name, weeks, drills, chart) {
    const byWeek = Object.fromEntries(weeks.map((r) => [r.week, r]));
    const drilledWeeks = {};
    for (const d of drills) drilledWeeks[weekOf(d.at)] = (drilledWeeks[weekOf(d.at)] || 0) + 1;
    let split = chart[chart.length - RECENT_WEEKS], compare = `last ${RECENT_WEEKS} weeks vs before`;
    if (drills.length && tactic !== ALL) {
      const first = weekOf(drills[0].at);
      const before = rate(weeks.filter((r) => r.week < first)), since = rate(weeks.filter((r) => r.week >= first));
      if (Math.min(before[1], since[1]) >= MIN_GAMES) { split = first; compare = "before you drilled it vs since"; }
    }
    const [earlier, earlierGames] = rate(weeks.filter((r) => r.week < split));
    const [recent, recentGames] = rate(weeks.filter((r) => r.week >= split));
    return {
      tactic, name,
      rates: chart.map((w) => (byWeek[w] && byWeek[w].games ? byWeek[w].mistakes / byWeek[w].games : null)),
      drilled: chart.map((w) => drilledWeeks[w] || 0),
      earlier, recent, earlier_games: earlierGames, recent_games: recentGames, compare,
      verdict: verdict(earlier, recent, [earlierGames, recentGames]),
      attempts: drills.length,
      solve_rate: drills.length ? drills.filter((d) => d.correct).length / drills.length : null,
      median_seconds: drills.length ? median(drills.map((d) => d.seconds)) : null,
    };
  }

  // --- The local "server" ----------------------------------------------------
  class LocalCoach {
    constructor(bundle, { store = storage(), clock = () => Math.floor(Date.now() / 1000), rng = Math.random } = {}) {
      if (bundle.version !== BUNDLE_VERSION) {
        throw new ApiError(`This page needs data version ${BUNDLE_VERSION}, got ${bundle.version}. Reload the page.`);
      }
      this.bundle = bundle;
      this.store = store;
      this.clock = clock;
      this.rng = rng;
      this.byId = new Map(bundle.puzzles.map((p) => [p.id, p]));
      this.sessions = new Map();
      this.progress = mergeProgress(this.load(), bundle.history || emptyProgress());
      this.save();
    }

    load() {
      try {
        const raw = this.store && this.store.getItem(STORE_KEY);
        const p = raw ? JSON.parse(raw) : null;
        const ok = p && Array.isArray(p.attempts) && p.states && typeof p.states === "object";
        return ok ? p : emptyProgress();
      } catch { return emptyProgress(); }
    }

    save() {
      try { if (this.store) this.store.setItem(STORE_KEY, JSON.stringify(this.progress)); }
      catch { /* storage full or blocked: the session still works, it is just not kept */ }
    }

    state(id) { return this.progress.states[id] || null; }

    // A weekly update may hand over progress for the laptop: the whole record.
    exportProgress() {
      return { app: "chess-coach", version: 2, exported: this.clock(), ...this.progress };
    }

    menuOnly(p) { return MENU_ONLY.includes(p.set) || (p.set || "").startsWith("rep:"); }

    // storage/puzzles.py due_puzzles: own mistakes first, then most overdue.
    due(now, limit, prefix, exclude) {
      return this.bundle.puzzles
        .filter((p) => { const s = this.state(p.id); return s && s[1] <= now; })
        .filter((p) => p.tactic.startsWith(prefix) && !(exclude && p.tactic.startsWith(exclude)) && !this.menuOnly(p))
        .sort((a, b) => (b.source === "own") - (a.source === "own") || this.state(a.id)[1] - this.state(b.id)[1])
        .slice(0, limit);
    }

    // new_puzzles: never seen, own mistakes first, then by id.
    fresh(tactic, limit, taken) {
      return this.bundle.puzzles
        .filter((p) => p.tactic === tactic && !this.state(p.id) && !this.menuOnly(p) && !taken.has(p.id))
        .sort((a, b) => (b.source === "own") - (a.source === "own") || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .slice(0, limit);
    }

    // puzzles/session.py build_session.
    buildSession(weights, size, now, prefix, exclude) {
      const due = this.due(now, size, prefix, exclude);
      const tactics = Object.keys(weights);
      if (!tactics.length) return due;
      const taken = new Set(due.map((p) => p.id)), fresh = [];
      const take = (tactic, count) => {
        for (const p of this.fresh(tactic, count, taken)) { fresh.push(p); taken.add(p.id); }
      };
      const total = tactics.reduce((s, t) => s + weights[t], 0);
      const drawn = {};
      for (let i = 0; i < size - due.length; i++) {
        let r = this.rng() * total, pick = tactics[tactics.length - 1];
        for (const t of tactics) { r -= weights[t]; if (r < 0) { pick = t; break; } }
        drawn[pick] = (drawn[pick] || 0) + 1;
      }
      for (const [t, n] of Object.entries(drawn)) take(t, n);
      for (const t of [...tactics].sort((a, b) => weights[b] - weights[a])) {
        const need = size - due.length - fresh.length;
        if (need <= 0) break;
        take(t, need);
      }
      return [...due, ...shuffle(fresh, this.rng)];
    }

    // set_puzzles: due reviews first (most overdue first), then new ones from the newest games.
    setPuzzles(set, now, limit) {
      return this.bundle.puzzles
        .filter((p) => p.set === set && (!this.state(p.id) || this.state(p.id)[1] <= now))
        .sort((a, b) => {
          const sa = this.state(a.id), sb = this.state(b.id);
          return (!sa - !sb) || ((sa && sb) ? sa[1] - sb[1] : 0) || a.rank - b.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        })
        .slice(0, limit);
    }

    course(id) {
      const c = this.bundle.courses.find((x) => x.id === id);
      if (!c) throw new ApiError("Unknown opening course");
      return c;
    }

    // openings/repertoire.py pick_lines.
    pickLines(course, now, size) {
      const current = new Set(course.lines.map((l) => l.id));
      const out = [];
      let fresh = 0;
      for (const p of this.setPuzzles(`rep:${course.id}`, now, current.size + size + NEW_PER_SESSION)) {
        if (!current.has(p.id)) continue;
        const isNew = !this.state(p.id);
        if (isNew && fresh >= NEW_PER_SESSION) continue;
        fresh += isNew;
        out.push(p);
      }
      return out.slice(0, size);
    }

    courseList() {
      const now = this.clock();
      return this.bundle.courses.map((c) => {
        const states = c.lines.filter((l) => this.byId.has(l.id)).map((l) => this.state(l.id));
        const seen = states.filter(Boolean);
        return { id: c.id, name: c.name, about: c.about, side: c.side, traps: c.traps,
                 lines: states.length, learnt: seen.filter((s) => s[0] >= 2).length,
                 due: seen.filter((s) => s[1] <= now).length, new: states.length - seen.length };
      });
    }

    start(req) {
      const now = this.clock(), size = req.count || this.bundle.session_size || 10;
      let puzzles, course = null, fresh = new Set();
      if (req.mode === "course") {
        course = this.course(req.course);
        puzzles = this.pickLines(course, now, size);
        if (!puzzles.length) {
          throw new ApiError("Nothing to review in this course today: every line you learnt is scheduled for later.");
        }
        fresh = new Set(puzzles.filter((p) => !this.state(p.id)).map((p) => p.id));
      } else if (req.mode in GAME_SETS) {
        puzzles = this.setPuzzles(GAME_SETS[req.mode], now, size);
        if (!puzzles.length) {
          throw new ApiError("No puzzles of this kind are due. New ones come with the next weekly update.");
        }
      } else if (req.mode === "theme") {
        throw new ApiError("Theme sessions are not available on the phone yet."); // app.js never asks
      } else if (req.mode === "openings") {
        puzzles = this.buildSession(this.bundle.weights.openings || {}, size, now, this.bundle.opening_prefix, null);
      } else {
        puzzles = this.buildSession(this.bundle.weights.normal || {}, size, now, "", this.bundle.opening_prefix);
      }
      const s = { id: String(this.sessions.size + 1) + "-" + now, puzzles, index: 0, attempt: null,
                  started: 0, solved: 0, failed: 0, practice: false, course, fresh, played: new Set() };
      this.open(s);
      this.sessions.set(s.id, s);
      return this.view(s);
    }

    open(s) {
      s.practice = false;
      if (s.index < s.puzzles.length) {
        const p = s.puzzles[s.index];
        s.attempt = new Attempt(p, this.rng);
        // A new line is played with its moves on screen the first time: study,
        // not recall, so it comes back in the session to play from memory.
        s.attempt.hinted = s.attempt.studied = s.fresh.has(p.id) && !isRepeat(s);
        s.started = Date.now();
      } else {
        s.attempt = null;
      }
    }

    live(id) {
      const s = this.sessions.get(id);
      if (!s) throw new ApiError("Unknown session");
      return s;
    }

    active(s) {
      if (!s.attempt) throw new ApiError("The session is over");
      return s.attempt;
    }

    boardView(a) {
      return { fen: a.fen, legal: a.legal(), done: a.done, last: a.lastMove };
    }

    view(s) {
      if (!s.attempt) return { session: s.id, finished: true, solved: s.solved, total: s.solved + s.failed };
      const p = s.puzzles[s.index], a = s.attempt;
      const line = s.course ? s.course.lines.find((l) => l.id === p.id) : null;
      return {
        session: s.id, finished: false, number: s.index + 1, total: s.puzzles.length,
        label: s.course ? s.course.name : p.label, source: p.from,
        study: line && s.fresh.has(p.id) && !isRepeat(s) ? line.study : null,
        prompt: p.prompt, kind: p.kind, last_move: p.last_move, practice: s.practice,
        repeat: isRepeat(s), // missed earlier in this session: once more
        orientation: a.solverWhite ? "white" : "black",
        candidates: a.candidates.map((c) => ({ uci: c.uci, san: c.san })),
        ...this.boardView(a),
      };
    }

    finish(s) {
      const a = s.attempt, p = s.puzzles[s.index];
      if (s.practice) return { coach: null, link: null };
      const now = this.clock(), seconds = Math.round((Date.now() - s.started) / 100) / 10;
      const first = !s.played.has(p.id), sm2 = usesSm2(p.tactic);
      s.played.add(p.id);
      const g = sm2 ? attemptGrade(a, seconds) : null;
      if (first) { // only the first play in a session moves the schedule and the score
        this.progress.states[p.id] = sm2 ? review(this.state(p.id), g, now) : nextState(this.state(p.id), a.solved, now);
        if (a.clean) s.solved += 1; else s.failed += 1;
      }
      this.progress.attempts.push([p.id, now, a.solved, seconds, p.tactic]);
      this.save();
      let again = null;
      if (g === "again" || g === "hard") { // Anki: again in this session until it is right
        s.puzzles.splice(requeueAt(s.index, s.puzzles.length), 0, p);
        again = a.studied ? STUDY_NOTE : AGAIN_NOTE;
      }
      return { coach: p.coach || null, link: null, again };
    }

    answer(s, fb) {
      const result = { status: fb.status, message: fb.message, reply: fb.reply || null,
                       show: fb.expected || null, ...this.boardView(s.attempt) };
      if (!s.attempt.done) return result;
      const out = { ...result, ...this.finish(s) };
      if (out.again) out.message = withNote(out.message, out.again);
      return out;
    }

    progressPage() {
      const now = this.clock(), chart = chartWeeks(now), names = this.bundle.themes || {};
      const tactics = Object.keys(names).filter((t) => t !== ALL);
      const drills = this.progress.attempts.map(([, at, correct, seconds, tactic]) => ({ at, correct, seconds, tactic }));
      const weeksOf = (t) => (this.bundle.weeks || []).filter((r) => r.tactic === t);
      const overall = themeProgress(ALL, names[ALL] || "All findable mistakes", weeksOf(ALL),
                                    drills.filter((d) => tactics.includes(d.tactic)), chart);
      const themes = tactics.map((t) => themeProgress(t, names[t], weeksOf(t), drills.filter((d) => d.tactic === t), chart));
      themes.sort((a, b) => (b.recent || 0) - (a.recent || 0));
      return { weeks: chart, overall, themes };
    }

    // The same paths and answers as the laptop server.
    handle(path, body) {
      const parts = path.split("/").filter(Boolean); // api, sessions, <id>, <action>
      if (path === "/api/sessions" && body) return this.start(body);
      if (path === "/api/courses") return this.courseList();
      if (path === "/api/progress") return this.progressPage();
      if (path === "/api/sync") return { running: false, exit_code: null };
      if (parts[1] === "sessions" && parts[2]) {
        const s = this.live(parts[2]), action = parts[3];
        if (!action) return this.view(s);
        if (action === "move") {
          const a = this.active(s);
          return this.answer(s, a.submit(body.uci));
        }
        if (action === "hint") return { message: this.active(s).hint() };
        if (action === "skip") return this.answer(s, this.active(s).skip());
        if (action === "next") {
          if (s.attempt && !s.attempt.done) throw new ApiError("Finish or skip this puzzle first");
          s.index += 1;
          this.open(s);
          return this.view(s);
        }
        if (action === "retry") {
          if (!s.attempt || !s.attempt.done) throw new ApiError("Finish or skip this puzzle first");
          s.attempt = new Attempt(s.puzzles[s.index], this.rng);
          s.practice = true;
          return this.view(s);
        }
      }
      throw new ApiError(`Unknown request ${path}`);
    }
  }

  const api = { Attempt, LocalCoach, ApiError, nextState, midnightAfter, review, grade, attemptGrade, ownMoves,
                usesSm2, requeueAt, withNote, mergeProgress, weekOf, chartWeeks, verdict,
                themeProgress, STORE_KEY };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CoachLocal = api;
})(typeof self !== "undefined" ? self : this);
