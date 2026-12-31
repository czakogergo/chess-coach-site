"use strict";
// Phone front end. All chess rules live on the server: it sends the position
// (FEN) and the legal moves, and judges every move. This file draws, animates
// and handles taps; it only plays a move locally to show it at once.
//
// Two modes, one page: with `python -m chesscoach.serve` the server answers
// /api/...; on the static site (GitHub Pages) there is no server, and local.js
// answers the same requests in the browser from the weekly data/bundle.json.

const FILES = "abcdefgh";
const REPLY_DELAY = 380; // ms between your move and the opponent's answer
const $ = (id) => document.getElementById(id);

const state = {
  view: null, pieces: {}, legal: [], selected: null, last: null,
  orientation: "white", pendingPromo: null, busy: false,
  // Your own drawings (right mouse button): arrows and circled squares.
  arrows: [], circles: [], drawFrom: null, drawTo: null, drawColour: "green",
  choiceArrows: [], // "Is this move safe?": one arrow per candidate move
};

const DRAW_COLOURS = { green: "#15781b", red: "#b02a2a", blue: "#1d5fb5", orange: "#c46a00" };
const CHOICE_COLOURS = ["blue", "orange"];

const API_TIMEOUT_MS = 60000; // well above an LLM explanation's worst case (2 x LLM_TIMEOUT)

// Static mode if the weekly bundle is there (the server has no data/bundle.json).
// Resolves to { coach } in static mode, { error } if the bundle is unusable,
// or null with a server.
const local = (async () => {
  let res;
  try { res = await fetch("data/bundle.json", { cache: "no-cache" }); } catch { return null; }
  if (!res.ok) return null;
  try { return { coach: new CoachLocal.LocalCoach(await res.json()) }; }
  catch (err) { return { error: new Error(`The puzzle data could not be loaded: ${err.message}`) }; }
})();

async function api(path, body) {
  const mode = await local;
  if (mode) {
    if (mode.error) throw mode.error;
    return mode.coach.handle(path, body); // its errors carry the same messages as the server's
  }
  let res;
  try {
    res = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout ? AbortSignal.timeout(API_TIMEOUT_MS) : undefined,
    });
  } catch (err) {
    // No answer at all: say so instead of leaving the tap without any effect.
    if (err.name === "TimeoutError") throw new Error("The laptop is taking too long to answer. Try again in a moment.");
    throw new Error("Can't reach the laptop. Is the Chess Coach server still running, on the same Wi-Fi or hotspot?");
  }
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw new Error(detail.detail || `Request failed (${res.status})`);
  }
  return res.json();
}

function parseFen(fen) {
  const squares = {};
  fen.split(" ")[0].split("/").forEach((row, i) => {
    let file = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) { file += Number(ch); continue; }
      squares[FILES[file] + (8 - i)] = ch;
      file += 1;
    }
  });
  return squares;
}

// Show a move at once (castling, en passant and promotion included); the
// server's position replaces this as soon as its answer arrives.
function playLocally(pieces, uci) {
  const next = { ...pieces };
  const from = uci.slice(0, 2), to = uci.slice(2, 4);
  const piece = next[from];
  if (!piece) return next;
  delete next[from];
  if (piece.toLowerCase() === "p" && from[0] !== to[0] && !pieces[to]) {
    delete next[to[0] + from[1]]; // en passant
  }
  if (piece.toLowerCase() === "k" && Math.abs(FILES.indexOf(to[0]) - FILES.indexOf(from[0])) === 2) {
    const rank = from[1], kingside = to[0] === "g";
    const rookFrom = (kingside ? "h" : "a") + rank, rookTo = (kingside ? "f" : "d") + rank;
    next[rookTo] = next[rookFrom];
    delete next[rookFrom];
  }
  next[to] = uci.length === 5 ? (piece === piece.toUpperCase() ? uci[4].toUpperCase() : uci[4]) : piece;
  return next;
}

function show(section) {
  for (const id of ["home", "drill", "summary", "stats", "courses"]) $(id).hidden = id !== section;
  window.scrollTo(0, 0);
}

function drawBoard() {
  const board = $("board");
  const white = state.orientation === "white";
  const ranks = white ? [8, 7, 6, 5, 4, 3, 2, 1] : [1, 2, 3, 4, 5, 6, 7, 8];
  const files = white ? [...FILES] : [...FILES].reverse();
  const targets = state.selected
    ? state.legal.filter((m) => m.startsWith(state.selected)).map((m) => m.slice(2, 4)) : [];
  board.innerHTML = "";
  ranks.forEach((rank, r) => files.forEach((file, f) => {
    const sq = file + rank;
    const cell = document.createElement("div");
    cell.className = `sq ${(FILES.indexOf(file) + rank) % 2 === 1 ? "d" : "l"}`; // a1 is dark
    cell.dataset.sq = sq;
    if (state.last && (state.last.slice(0, 2) === sq || state.last.slice(2, 4) === sq)) cell.classList.add("last");
    if (state.selected === sq) cell.classList.add("sel");
    if (targets.includes(sq)) cell.classList.add("target");
    const piece = state.pieces[sq];
    if (piece) {
      if (targets.includes(sq)) cell.classList.add("occupied");
      cell.insertAdjacentHTML("beforeend", pieceSvg(piece));
    }
    if (f === 0) cell.insertAdjacentHTML("beforeend", `<span class="coord rank">${rank}</span>`);
    if (r === 7) cell.insertAdjacentHTML("beforeend", `<span class="coord file">${file}</span>`);
    cell.addEventListener("click", () => tap(sq));
    board.appendChild(cell);
  }));
  board.insertAdjacentHTML("beforeend", drawingsSvg());
}

// --- Drawings: right-drag for an arrow, right-click a square for a circle ---

function squareCentre(sq) {
  const file = FILES.indexOf(sq[0]), rank = Number(sq[1]);
  const white = state.orientation === "white";
  return [(white ? file : 7 - file) + 0.5, (white ? 8 - rank : rank - 1) + 0.5];
}

function arrowSvg(from, to, colour, preview) {
  const [x1, y1] = squareCentre(from), [x2, y2] = squareCentre(to);
  const len = Math.hypot(x2 - x1, y2 - y1);
  const ux = (x2 - x1) / len, uy = (y2 - y1) / len;
  const head = 0.42, startX = x1 + ux * 0.28, startY = y1 + uy * 0.28;
  const endX = x2 - ux * head, endY = y2 - uy * head; // the shaft stops where the head starts
  const px = -uy * 0.24, py = ux * 0.24; // half the head's width, across the arrow
  const tipX = x2 - ux * 0.08, tipY = y2 - uy * 0.08;
  const fill = DRAW_COLOURS[colour];
  return `<g opacity="${preview ? 0.55 : 0.8}">
    <line x1="${startX}" y1="${startY}" x2="${endX}" y2="${endY}" stroke="${fill}"
          stroke-width="0.17" stroke-linecap="round"/>
    <polygon points="${tipX},${tipY} ${endX + px},${endY + py} ${endX - px},${endY - py}" fill="${fill}"/>
  </g>`;
}

function drawingsSvg() {
  const parts = state.circles.map(({ sq, colour }) => {
    const [x, y] = squareCentre(sq);
    return `<circle cx="${x}" cy="${y}" r="0.44" fill="none" stroke="${DRAW_COLOURS[colour]}"
              stroke-width="0.07" opacity="0.8"/>`;
  });
  parts.push(...[...state.choiceArrows, ...state.arrows].map((a) => arrowSvg(a.from, a.to, a.colour, false)));
  if (state.drawFrom && state.drawTo && state.drawFrom !== state.drawTo) {
    parts.push(arrowSvg(state.drawFrom, state.drawTo, state.drawColour, true));
  }
  return `<svg class="drawings" viewBox="0 0 8 8" aria-hidden="true">${parts.join("")}</svg>`;
}

function toggle(list, item, same) {
  const i = list.findIndex(same);
  if (i >= 0) {
    const sameColour = list[i].colour === item.colour;
    list.splice(i, 1);
    if (sameColour) return; // drawing it again in the same colour removes it
  }
  list.push(item);
}

function squareAt(event) {
  const cell = document.elementFromPoint(event.clientX, event.clientY)?.closest(".sq");
  return cell ? cell.dataset.sq : null;
}

function clearDrawings() {
  state.arrows = [];
  state.circles = [];
  state.drawFrom = state.drawTo = null;
}

function setupDrawing() {
  const board = $("board");
  board.addEventListener("contextmenu", (e) => e.preventDefault());
  board.addEventListener("mousedown", (e) => {
    if (e.button === 0 && (state.arrows.length || state.circles.length)) {
      clearDrawings(); // a normal click wipes the drawings, as on chess sites
      drawBoard();
    }
    if (e.button !== 2) return;
    e.preventDefault();
    state.drawFrom = state.drawTo = squareAt(e);
    state.drawColour = e.shiftKey ? "red" : e.altKey ? "blue" : "green";
  });
  window.addEventListener("mousemove", (e) => {
    if (!state.drawFrom) return;
    const sq = squareAt(e);
    if (sq && sq !== state.drawTo) { state.drawTo = sq; drawBoard(); }
  });
  window.addEventListener("mouseup", (e) => {
    if (e.button !== 2 || !state.drawFrom) return;
    const from = state.drawFrom, to = squareAt(e) || state.drawTo, colour = state.drawColour;
    state.drawFrom = state.drawTo = null;
    if (to === from) {
      toggle(state.circles, { sq: from, colour }, (c) => c.sq === from);
    } else if (to) {
      toggle(state.arrows, { from, to, colour }, (a) => a.from === from && a.to === to);
    }
    drawBoard();
  });
}

// Slide the piece that just arrived on `to` from where it came from.
function animate(uci) {
  if (!uci) return;
  const fromCell = document.querySelector(`[data-sq="${uci.slice(0, 2)}"]`);
  const toCell = document.querySelector(`[data-sq="${uci.slice(2, 4)}"]`);
  const piece = toCell && toCell.querySelector(".pc");
  if (!fromCell || !piece) return;
  const a = fromCell.getBoundingClientRect(), b = toCell.getBoundingClientRect();
  piece.style.transform = `translate(${a.left - b.left}px, ${a.top - b.top}px)`;
  piece.getBoundingClientRect(); // apply the start position before animating
  piece.classList.add("moving");
  piece.style.transform = "";
}

function render(pieces, last, animateUci) {
  state.pieces = pieces;
  state.last = last;
  drawBoard();
  animate(animateUci);
}

function tap(sq) {
  if (state.busy || !state.legal.length || state.pendingPromo) return;
  if (state.selected) {
    const moves = state.legal.filter((m) => m.startsWith(state.selected + sq));
    if (moves.length === 1) return send(moves[0]);
    if (moves.length > 1) return askPromotion(state.selected + sq);
  }
  const canMove = state.legal.some((m) => m.startsWith(sq));
  state.selected = canMove && state.selected !== sq ? sq : null;
  drawBoard();
}

function askPromotion(move) {
  state.pendingPromo = move;
  const white = state.pieces[move.slice(0, 2)] === "P";
  const promo = $("promo");
  promo.innerHTML = "";
  for (const p of "qrbn") {
    const button = document.createElement("button");
    button.innerHTML = pieceSvg(white ? p.toUpperCase() : p);
    button.setAttribute("aria-label", { q: "Queen", r: "Rook", b: "Bishop", n: "Knight" }[p]);
    button.addEventListener("click", () => send(move + p));
    promo.appendChild(button);
  }
  promo.hidden = false;
}

function banner(text, kind) {
  const el = $("message");
  el.textContent = text || "";
  el.className = `banner ${kind || "info"}`;
}

function showPuzzle(view) {
  state.view = view;
  if (view.finished) {
    $("score").textContent = `${view.solved} / ${view.total}`;
    $("score-text").textContent = view.total ? `${Math.round(100 * view.solved / view.total)}% solved without help.` : "";
    return show("summary");
  }
  Object.assign(state, { legal: view.legal, selected: null, orientation: view.orientation, pendingPromo: null, busy: false });
  $("label").textContent = view.practice ? `${view.label} · practice` : view.label;
  // A missed opening card played again in the same session (Anki style) says so.
  $("progress").textContent = `${view.number} / ${view.total} · ${view.repeat ? "once more" : view.source}`;
  $("bar").style.width = `${100 * (view.number - 1) / view.total}%`;
  const side = view.orientation === "white" ? "w" : "b";
  $("prompt").innerHTML = "";
  $("prompt").append(view.prompt + " ");
  $("prompt").insertAdjacentHTML("beforeend",
    `<span class="side"><i class="${side}"></i>You play ${side === "w" ? "White" : "Black"}</span>`);
  $("hint").hidden = $("skip").hidden = false;
  for (const id of ["coach", "link", "next", "retry", "promo"]) $(id).hidden = true;
  // A new opening line: its moves are shown once, to read before you play them.
  $("study").textContent = view.study ? `New line: ${view.study}` : "";
  $("study").hidden = !view.study;
  showChoices(view.candidates || []);
  banner("");
  show("drill");
  clearDrawings(); // a new puzzle starts with a clean board
  render(parseFen(view.fen), view.last_move, null);
}

// "Is this move safe?": a button and a coloured arrow per candidate move.
function showChoices(candidates) {
  state.choiceArrows = candidates.map((c, i) => ({ from: c.uci.slice(0, 2), to: c.uci.slice(2, 4), colour: CHOICE_COLOURS[i] }));
  const box = $("choices");
  box.innerHTML = "";
  candidates.forEach((c, i) => {
    const b = document.createElement("button");
    b.className = "btn choice";
    b.innerHTML = `<i style="background:${DRAW_COLOURS[CHOICE_COLOURS[i]]}"></i>${c.san}`;
    b.addEventListener("click", () => { if (!state.busy) send(c.uci); });
    box.appendChild(b);
  });
  box.hidden = !candidates.length;
}

function finishUi(ans) {
  if (state.choiceArrows.length) { showChoices([]); drawBoard(); }
  $("hint").hidden = $("skip").hidden = true; // now: try again, or the next puzzle
  $("next").hidden = $("retry").hidden = false;
  $("bar").style.width = `${100 * state.view.number / state.view.total}%`;
  if (ans.coach) { $("coach").textContent = ans.coach; $("coach").hidden = false; }
  if (ans.link) { $("link").querySelector("a").href = ans.link; $("link").hidden = false; }
}

function applyAnswer(ans, playedUci) {
  state.legal = ans.legal;
  state.selected = null;
  const kind = ans.status === "solved" ? "good" : ans.status === "failed" ? "bad" : "info";
  banner(ans.message, kind);
  if (ans.show) {
    // Opening course, wrong move: the line's move as an arrow; you play it to go on.
    state.choiceArrows = [{ from: ans.show.slice(0, 2), to: ans.show.slice(2, 4), colour: "green" }];
  }
  if (ans.reply) {
    // Your move is already on the board: show the answer a moment later.
    state.busy = true;
    setTimeout(() => { state.busy = false; render(parseFen(ans.fen), ans.reply, ans.reply); }, REPLY_DELAY);
  } else {
    render(parseFen(ans.fen), ans.last ?? state.last, null);
  }
  if (ans.done) finishUi(ans);
}

async function send(uci) {
  state.pendingPromo = null;
  $("promo").hidden = true;
  state.selected = null;
  if (state.view.kind === "line") state.choiceArrows = []; // the shown move is played now
  render(playLocally(state.pieces, uci), uci, uci);
  state.busy = true;
  try {
    const ans = await api(`/api/sessions/${state.view.session}/move`, { uci });
    state.busy = false;
    applyAnswer(ans, uci);
  } catch (err) {
    state.busy = false;
    banner(err.message, "bad");
  }
}

async function start(mode, extra = {}) {
  const msg = $(mode === "course" ? "course-msg" : "home-msg");
  msg.textContent = "Building your session…";
  try {
    const view = await api("/api/sessions", { mode, count: Number($("count").value), ...extra });
    // One history entry per session, so the phone's Back gesture returns to the menu.
    history.pushState({ screen: "drill" }, "");
    showPuzzle(view);
    msg.textContent = "";
  } catch (err) { msg.textContent = err.message; }
}

// --- Opening courses ------------------------------------------------------
let courseSide = "white";

function courseCard(c) {
  const parts = [`${c.lines} lines`, c.traps ? `${c.traps} traps` : "", `${c.learnt} learnt`,
    c.due ? `<b>${c.due} to review</b>` : "", c.new ? `${c.new} new` : ""].filter(Boolean);
  const pct = c.lines ? Math.round(100 * c.learnt / c.lines) : 0;
  return `<button class="mode course" data-course="${c.id}">
    <span><strong>${c.name}</strong><small>${c.about}</small>
    <small class="counts">${parts.join(" · ")}</small>
    <span class="meter"><span style="width:${pct}%"></span></span></span>
  </button>`;
}

function drawCourses(list) {
  document.querySelectorAll(".side-tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.side === courseSide)));
  const mine = list.filter((c) => c.side === courseSide);
  $("course-list").innerHTML = (mine.length ? mine.map(courseCard).join("") : `<p class="sub">No courses for this side yet.</p>`)
    + `<p id="course-msg" class="home-msg"></p>`;
  document.querySelectorAll("[data-course]").forEach((b) => b.addEventListener("click", () => start("course", { course: b.dataset.course })));
}

async function showCourses(push = true) {
  $("home-msg").textContent = "Loading your openings…";
  try {
    const list = await api("/api/courses");
    state.courses = list;
    drawCourses(list);
    if (push) history.pushState({ screen: "courses" }, "");
    show("courses");
    $("home-msg").textContent = "";
  } catch (err) { $("home-msg").textContent = err.message; }
}

// --- Progress page -------------------------------------------------------
const VERDICTS = { better: "good", worse: "bad" };

function sparkSvg(rates, drilled) {
  const W = 120, H = 34, top = Math.max(...rates.filter((r) => r !== null), 0.01);
  const most = Math.max(...drilled, 1), step = W / (rates.length - 1 || 1);
  const pts = rates.map((r, i) => (r === null ? null : [i * step, 2 + (H - 6) * (1 - r / top)]));
  let path = "", pen = false;
  for (const p of pts) {
    if (!p) { pen = false; continue; }
    // A week alone between gaps gets a tiny segment, so its round cap shows as a dot.
    path += `${pen ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}${pen ? "" : "l0.01,0"}`;
    pen = true;
  }
  const bars = drilled.map((n, i) => (n ? `<rect x="${(i * step - 2).toFixed(1)}" y="${(H + 10 - 9 * n / most).toFixed(1)}" width="4" height="${(9 * n / most).toFixed(1)}"/>` : "")).join("");
  // Stretched to the card's width; the stroke keeps its thickness.
  return `<svg class="spark" viewBox="-3 0 126 ${H + 11}" preserveAspectRatio="none" aria-hidden="true"><path d="${path}" vector-effect="non-scaling-stroke"/><g>${bars}</g></svg>`;
}

const num = (x) => (x === null ? "–" : x.toFixed(2));

function themeCard(t) {
  const drill = t.attempts
    ? `Drilled ${t.attempts} · ${Math.round(100 * t.solve_rate)}% solved · ${Math.round(t.median_seconds)} s median`
    : "Not drilled yet";
  return `<article class="stat">
    <header><strong>${t.name}</strong><span class="pill ${VERDICTS[t.verdict] || ""}">${t.verdict}</span></header>
    ${sparkSvg(t.rates, t.drilled)}
    <p>${num(t.earlier)} → <b>${num(t.recent)}</b> per game <small>(${t.compare})</small></p>
    <p class="muted">${drill}</p>
  </article>`;
}

async function showStats() {
  $("home-msg").textContent = "Loading your progress…";
  try {
    const p = await api("/api/progress");
    $("stats-list").innerHTML = [p.overall, ...p.themes].map(themeCard).join("");
    history.pushState({ screen: "stats" }, "");
    show("stats");
    $("home-msg").textContent = "";
  } catch (err) { $("home-msg").textContent = err.message; }
}

// --- Sync new games: chess.com download, Stockfish analysis, profile ------
const SYNC_POLL_MS = 2000;
let syncPolling = false; // one poll loop, however often the button is pressed

function showSync(s) {
  const btn = $("sync"), msg = $("sync-msg");
  btn.disabled = s.running;
  btn.textContent = s.running ? "\u21bb Syncing…" : "\u21bb Sync new games";
  if (s.running) {
    msg.textContent = [s.step, s.last && !s.last.startsWith("==") ? s.last : ""].filter(Boolean).join(": ");
  } else if (s.exit_code === 0) {
    const at = new Date(s.finished * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    msg.textContent = `Synced at ${at}. ${s.summary.join(" ")}`;
  } else if (s.exit_code !== null) {
    msg.textContent = `Sync stopped: ${s.error}`;
  } else {
    msg.textContent = "";
  }
  msg.className = `sync-msg ${s.running ? "live" : ""} ${s.exit_code !== null && s.exit_code !== 0 ? "bad" : ""}`;
}

async function pollSync(start) {
  if (start && syncPolling) return; // already following a run
  syncPolling = true;
  try {
    const s = await api("/api/sync", start ? {} : undefined);
    showSync(s);
    if (s.running) { setTimeout(() => pollSync(false), SYNC_POLL_MS); return; }
  } catch (err) {
    $("sync-msg").textContent = err.message;
    $("sync-msg").className = "sync-msg bad";
    // A short Wi-Fi drop during a run: keep following it instead of freezing.
    if ($("sync").disabled) { setTimeout(() => pollSync(false), SYNC_POLL_MS); return; }
  }
  syncPolling = false;
}

// --- Static site: no sync; progress goes back to the laptop as a file ------
function isoToday() {
  const d = new Date(), pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

async function exportProgress(coach) {
  const name = `chess-coach-progress-${isoToday()}.json`;
  const file = new File([JSON.stringify(coach.exportProgress())], name, { type: "application/json" });
  // Phones: the share sheet (save to Drive, mail it to yourself, ...). Else a download.
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; }
    catch (err) { if (err.name === "AbortError") return; } // cancelled: nothing to do
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function staticHome(mode) {
  $("sync").hidden = true;
  const msg = $("sync-msg");
  if (mode.error) { msg.textContent = mode.error.message; msg.className = "sync-msg bad"; return; }
  const exp = $("export");
  exp.hidden = false;
  exp.addEventListener("click", () => exportProgress(mode.coach));
  msg.textContent = `Puzzles from ${mode.coach.bundle.built}. Export your progress before the weekly update.`;
  const installed = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  $("install-tip").hidden = Boolean(installed);
}

// Back to the start screen. Finished puzzles are already saved; the one in
// progress is simply not counted.
function toMenu() {
  state.view = null;
  clearDrawings();
  show("home");
}

setupDrawing();
document.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => start(b.dataset.mode)));
document.querySelectorAll("[data-icon]").forEach((el) => { el.innerHTML = pieceSvg(el.dataset.icon.toUpperCase()); });
$("brand-icon").innerHTML = pieceSvg("N");
$("hint").addEventListener("click", async () => {
  try { banner((await api(`/api/sessions/${state.view.session}/hint`, {})).message, "info"); }
  catch (err) { banner(err.message, "bad"); }
});
$("skip").addEventListener("click", async () => {
  try { applyAnswer(await api(`/api/sessions/${state.view.session}/skip`, {})); }
  catch (err) { banner(err.message, "bad"); }
});
$("retry").addEventListener("click", async () => {
  try { showPuzzle(await api(`/api/sessions/${state.view.session}/retry`, {})); }
  catch (err) { banner(err.message, "bad"); }
});
$("next").addEventListener("click", async () => {
  try { showPuzzle(await api(`/api/sessions/${state.view.session}/next`, {})); }
  catch (err) { banner(err.message, "bad"); }
});
// Leaving a session goes through history, so the button and the phone's
// Back gesture behave the same and never stack up extra entries.
const leaveSession = () => (history.state?.screen ? history.back() : toMenu());
$("menu").addEventListener("click", leaveSession);
document.querySelectorAll("[data-leave]").forEach((b) => b.addEventListener("click", leaveSession));
$("show-stats").addEventListener("click", showStats);
$("show-courses").addEventListener("click", () => showCourses());
document.querySelectorAll(".side-tab").forEach((t) => t.addEventListener("click", () => { courseSide = t.dataset.side; drawCourses(state.courses || []); }));
$("sync").addEventListener("click", () => pollSync(true));
local.then((mode) => (mode ? staticHome(mode) : pollSync(false))); // a sync started earlier shows its progress
$("again").addEventListener("click", leaveSession);
// Phone Back: from a course session back to the course list (with fresh counts), else home.
window.addEventListener("popstate", () => {
  if (history.state?.screen === "courses") showCourses(false);
  else if ($("home").hidden) toMenu();
});

// Offline app shell. Browsers allow service workers only on https or
// localhost; over plain http on Wi-Fi this is skipped and the page still works.
if ("serviceWorker" in navigator && window.isSecureContext) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
