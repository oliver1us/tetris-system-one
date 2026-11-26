"use strict";

const $ = id => document.getElementById(id);
const width = 10, height = 20, cell = 26;
const shapes = {
  I: ["1111"], O: ["11", "11"], T: ["010", "111"], S: ["011", "110"],
  Z: ["110", "011"], J: ["100", "111"], L: ["001", "111"]
};
const colors = {I: "#36cbd6", O: "#f3cc52", T: "#b189f3", S: "#6fd783", Z: "#f37981", J: "#5996e9", L: "#f7a454"};
const baseStepMs = 650;
const inputIntervalMs = 90;
const numbers = new Intl.NumberFormat("en");
const seconds = new Intl.NumberFormat("en", {minimumFractionDigits: 2, maximumFractionDigits: 2});
const human = {id: "human", name: "Human"};
const jev = {id: "openrouter:jev", name: "Jev 1.14 · TypeSafe", model: "typesafe/jev-1.14", provider: "openrouter"};
const keys = {ArrowLeft: "left", ArrowRight: "right", ArrowUp: "rotate", ArrowDown: "down", Space: "drop"};
const keyGuide = "<span><kbd>←</kbd> <kbd>→</kbd> Move</span><span><kbd>↑</kbd> Rotate</span>"
  + "<span><kbd>↓</kbd> Soft drop</span><span><kbd>Space</kbd> Hard drop</span>";
let phase = "ready";
let mode = "solo";
let pieceSequence = [];
let speed = 1;
let previousFrame = 0;
let models = [];
let serverHasKey = false;
const securePage = location.protocol === "https:";
let openrouterAllowed = securePage || ["127.0.0.1", "localhost"].includes(location.hostname);
let openrouterKey = "";
let validatingKey = false;
let keyError = "";
let refreshing = false;
const emptyRow = () => Array(width).fill("");
const rotate = shape => Array.from(shape[0], (_, i) => shape.map(row => row[i]).reverse().join(""));
const poseKey = (shape, left) => `${left}:${shape.join("/")}`;

function fits(shape, left, top, board) {
  return shape.every((row, j) => [...row].every((v, i) =>
    v === "0" || (left+i >= 0 && left+i < width && top+j < height && !board[top+j][left+i])));
}

function paintTile(ctx, x, y, color, size, ghost) {
  if (ghost) {
    ctx.strokeStyle = colors[color];
    ctx.strokeRect(x+2.5, y+2.5, size-5, size-5);
    return;
  }
  ctx.fillStyle = colors[color];
  ctx.fillRect(x+1, y+1, size-2, size-2);
  ctx.fillStyle = "#ffffff40";
  ctx.fillRect(x+2, y+2, size-4, 2);
  ctx.fillStyle = "#00000035";
  ctx.fillRect(x+2, y+size-4, size-4, 2);
}

function paintPiece(ctx, shape, left, top, color, size, ghost = false) {
  shape.forEach((row, j) => [...row].forEach((v, i) => {
    if (v === "1") paintTile(ctx, (left+i)*size, (top+j)*size, color, size, ghost);
  }));
}

function pieceAt(index) {
  if (index >= pieceSequence.length) {
    const bag = Object.keys(shapes);
    for (let i = bag.length-1; i > 0; i--) {
      const j = Math.floor(Math.random()*(i+1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    pieceSequence.push(...bag);
  }
  return pieceSequence[index];
}

function landed(shape, left, top, start, color) {
  const board = start.map(row => row.slice());
  shape.forEach((row, j) => [...row].forEach((v, i) => {
    if (v === "1") board[top+j][left+i] = color;
  }));
  const remaining = board.filter(row => row.includes(""));
  const cleared = height-remaining.length;
  return {board: [...Array.from({length: cleared}, emptyRow), ...remaining], cleared};
}

function bottom(shape, left, top, board) {
  while (fits(shape, left, top+1, board)) top++;
  return top;
}

function evaluateBoard({board, cleared}) {
  const heights = [];
  let holes = 0;
  for (let i = 0; i < width; i++) {
    let h = 0;
    for (let j = 0; j < height; j++) {
      if (board[j][i] && !h) h = height-j;
      if (h && !board[j][i]) holes++;
    }
    heights.push(h);
  }
  const roughness = heights.slice(1).reduce((sum, h, i) => sum+Math.abs(h-heights[i]), 0);
  const maxHeight = Math.max(...heights);
  const totalHeight = heights.reduce((sum, h) => sum+h, 0);
  const quality = -7*holes -0.55*totalHeight -0.45*roughness -0.3*maxHeight;
  return {cleared, holes, maxHeight, roughness, quality};
}

function rankLandings(moves, {next, grid, kind}) {
  const nextShape = shapes[next];
  const nextX = Math.floor((width-nextShape[0].length)/2);
  return moves.map(move => {
    const result = landed(move.shape, move.left, move.top, grid, kind);
    const {quality, ...metrics} = evaluateBoard(result);
    // Penalize a landing that blocks the next spawn while still ranking those landings against each other.
    let bestNext = -10000, nextCleared = 0;
    for (const nextMove of landings(result.board, nextShape, nextX, 0)) {
      const after = evaluateBoard(landed(nextMove.shape, nextMove.left, nextMove.top, result.board, next));
      const value = after.quality + 5*after.cleared;
      if (value > bestNext) {
        bestNext = value;
        nextCleared = after.cleared;
      }
    }
    const rating = 0.4*quality + 0.6*bestNext + 5*metrics.cleared -0.12*move.steps;
    const option = {column: move.left+1, row: move.top+1, turns: move.turns, ...metrics, nextCleared};
    return {move, rating, option};
  }).sort((a, b) => b.rating - a.rating);
}

function shortlist(ranked) {
  const best = ranked[0];
  // A model may break a close tie, but cannot trade a clear or add holes vs. the recommendation.
  return ranked.filter(({rating, option}) =>
    best.rating-rating <= 1.25 && option.cleared === best.option.cleared && option.holes <= best.option.holes
  ).slice(0, 3);
}

function landings(board, start, startX, row) {
  const moves = [], seen = new Set();
  function add(shape, left, turns, from) {
    const key = poseKey(shape, left);
    if (seen.has(key) || !fits(shape, left, row, board)) return;
    seen.add(key);
    const firstStep = from ? (from.firstStep ?? {shape, left}) : null;
    const steps = from ? from.steps+1 : 0;
    moves.push({key, shape, left, turns, top: bottom(shape, left, row, board), firstStep, steps});
  }
  // Explore legal key presses at the current row. Keep the first press on each shortest path.
  add(start, startX, 0, null);
  for (const move of moves) {
    add(rotate(move.shape), move.left, (move.turns+1)%4, move);
    add(move.shape, move.left-1, move.turns, move);
    add(move.shape, move.left+1, move.turns, move);
  }
  return moves;
}

async function api(path, init) {
  let res, data;
  try {
    res = await fetch(path, init);
    data = await res.json();
  } catch {
    throw new Error("Could not reach the game server.");
  }
  if (!res.ok) throw new Error(data.error || "The game server rejected the request.");
  return data;
}

function formatTime(ms) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${seconds.format(ms/1000)} s`;
}

class Player {
  constructor(index) {
    this.name = `Player ${index + 1}`;
    this.preferred = index === 0 ? human.id : null;
    this.pilot = human;
    this.pending = null;
    this.element = $("player-template").content.firstElementChild.cloneNode(true);
    const field = selector => this.element.querySelector(selector);
    this.board = field(".board");
    this.ctx = this.board.getContext("2d");
    this.preview = field(".preview").getContext("2d");
    this.select = field(".pilot");
    this.boardStatus = field(".board-status");
    this.overlay = field(".board-overlay");
    this.overlayLabel = field(".overlay-label");
    this.touch = field(".touch-controls");
    this.keyboard = field(".keyboard");
    this.keyGuide = field(".key-guide");
    this.badge = field(".analytics-badge");
    this.pilotStatus = field(".pilot-status");
    this.pilotError = field(".pilot-error");
    this.timer = field(".reply-timer");
    this.lastOutcome = field(".last-outcome");
    this.outcomeText = field(".outcome-text");
    this.stats = Object.fromEntries(Array.from(this.element.querySelectorAll("[data-stat]"),
      el => [el.dataset.stat, el]));
    field(".player-title").textContent = this.name;
    field(".player-index").textContent = `0${index + 1}`;
    this.select.id = `pilot-${index + 1}`;
    this.select.setAttribute("aria-label", `${this.name} pilot`);
    field(".board-label").htmlFor = this.select.id;
    this.board.setAttribute("aria-label", `${this.name}: 10 by 20 Tetris board`);
    this.select.onchange = () => {
      this.preferred = this.select.value;
      updateOptions();
    };
    this.touch.onclick = event => {
      const action = event.target.closest("button")?.dataset.action;
      if (this.input(action)) finishMatch();
    };
    $("arena").append(this.element);
  }

  setOptions(aiPilots, allowHuman, fallback) {
    const choices = allowHuman ? [human, ...aiPilots] : aiPilots;
    this.pilot = choices.find(pilot => pilot.id === this.preferred) || fallback;
    const humanOption = new Option(human.name, human.id);
    humanOption.disabled = !allowHuman;
    this.select.replaceChildren(humanOption);
    if (!this.pilot) {
      const empty = new Option("Select an AI pilot", "");
      empty.disabled = true;
      this.select.prepend(empty);
    }
    if (models.length) {
      const local = document.createElement("optgroup");
      local.label = "Ollama";
      for (const pilot of models) local.append(new Option(pilot.name, pilot.id));
      this.select.append(local);
    }
    const cloud = document.createElement("optgroup");
    const cloudOption = new Option(jev.name, jev.id);
    cloudOption.disabled = !aiPilots.includes(jev);
    cloud.label = cloudOption.disabled ? "OpenRouter — Add an API key in Connections" : "OpenRouter";
    cloud.append(cloudOption);
    this.select.append(cloud);
    this.select.value = this.pilot?.id ?? "";
  }

  reset() {
    // Keep any previous request in its slot until it drains; a late reply cannot steer this round.
    this.round = {
      grid: Array.from({length: height}, emptyRow), cursor: 0, score: 0, lines: 0, pieces: 0,
      replies: 0, totalReplyMs: 0, lastReplyMs: 0, modelTurns: 0, landedTurns: 0, outcome: "",
      status: "", error: ""
    };
    this.spawn();
    this.draw();
    this.renderScore();
  }

  spawn() {
    const round = this.round;
    round.kind = pieceAt(round.cursor++);
    round.next = pieceAt(round.cursor);
    round.shape = shapes[round.kind];
    round.x = Math.floor((width - round.shape[0].length) / 2);
    round.y = round.dropElapsed = 0;
    round.over = !fits(round.shape, round.x, round.y, round.grid);
    round.decision = null;
  }

  draw() {
    const {grid, shape, kind, x, y, over} = this.round;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, width * cell, height * cell);
    grid.forEach((row, top) => row.forEach((color, left) => {
      if (color) paintTile(ctx, left * cell, top * cell, color, cell, false);
    }));
    if (!over) {
      ctx.globalAlpha = .65;
      paintPiece(ctx, shape, x, bottom(shape, x, y, grid), kind, cell, true);
      ctx.globalAlpha = 1;
      paintPiece(ctx, shape, x, y, kind, cell);
    }
  }

  renderScore() {
    const {next, score, lines, pieces} = this.round;
    const shape = shapes[next];
    this.preview.clearRect(0, 0, 80, 42);
    paintPiece(this.preview, shape, (80 / 16 - shape[0].length) / 2, (42 / 16 - shape.length) / 2, next, 16);
    this.preview.canvas.setAttribute("aria-label", `Next piece: ${next}`);
    this.stats.score.textContent = numbers.format(score);
    this.stats.lines.textContent = numbers.format(lines);
    this.stats.pieces.textContent = numbers.format(pieces);
  }

  renderChrome() {
    const humanControlled = (isLive() ? this.round.pilot : this.pilot) === human;
    const status = this.round.result || {ready: "Ready", playing: humanControlled ? "Human" : "AI pilot",
      paused: "Paused"}[phase];
    this.boardStatus.textContent = status;
    this.boardStatus.dataset.state = phase;
    this.overlay.hidden = phase === "playing";
    this.overlayLabel.textContent = status;
    this.select.disabled = isLive();
    this.board.tabIndex = humanControlled ? 0 : -1;

    this.touch.hidden = !humanControlled;
    this.touch.disabled = phase !== "playing";
    this.keyboard.hidden = !humanControlled;
    if (humanControlled) this.keyGuide.innerHTML = keyGuide;
    this.renderTelemetry();
  }

  renderTelemetry() {
    const {pilot, replies, totalReplyMs, lastReplyMs, modelTurns, landedTurns, status, error, outcome} = this.round;
    const displayed = phase === "ready" ? this.pilot : pilot;
    this.badge.textContent = displayed ? {ollama: "Ollama", openrouter: "OpenRouter"}[displayed.provider] || "Human"
      : "No pilot";
    this.stats["last-reply"].textContent = replies ? formatTime(lastReplyMs) : "—";
    this.stats["average-reply"].textContent = replies ? formatTime(totalReplyMs / replies) : "—";
    this.stats["on-time"].textContent = modelTurns ? `${landedTurns} / ${modelTurns}` : "—";
    this.pilotStatus.textContent = !displayed ? "Select an AI pilot to start."
      : displayed === human ? "Model stats appear when you select an AI pilot."
      : status || "The engine handles clear choices. The model breaks close ties.";
    this.pilotError.textContent = error;
    this.pilotError.hidden = !error;
    this.lastOutcome.hidden = !outcome;
    this.outcomeText.textContent = outcome;
    this.renderTimer(performance.now());
  }

  renderTimer(now) {
    const request = this.pending;
    const visible = isLive() && request?.round === this.round;
    this.timer.hidden = !visible;
    if (visible) {
      const elapsed = Math.max(0, Math.floor((now - request.startedAt) / 100) * 100);
      const text = `Waiting · ${formatTime(elapsed)}`;
      if (this.timer.textContent !== text) this.timer.textContent = text;
    }
  }

  lock(top) {
    const round = this.round;
    this.recordLanding(top);
    const result = landed(round.shape, round.x, top, round.grid, round.kind);
    round.grid = result.board;
    round.score += [0, 100, 300, 500, 800][result.cleared];
    round.lines += result.cleared;
    round.pieces++;
    this.spawn();
    this.draw();
    this.renderScore();
    if (round.pilot !== human) this.renderTelemetry();
  }

  down() {
    const round = this.round;
    if (fits(round.shape, round.x, round.y + 1, round.grid)) {
      round.y++;
      this.draw();
    } else {
      this.lock(round.y);
    }
  }

  input(action) {
    const round = this.round;
    if (phase !== "playing" || round.pilot !== human || round.over || !action) return false;
    if (action === "down") {
      this.down();
    } else if (action === "drop") {
      this.lock(bottom(round.shape, round.x, round.y, round.grid));
    } else {
      const shape = action === "rotate" ? rotate(round.shape) : round.shape;
      const left = round.x + (action === "left" ? -1 : Number(action === "right"));
      if (fits(shape, left, round.y, round.grid)) {
        round.shape = shape;
        round.x = left;
        this.draw();
      }
    }
    return true;
  }

  advance(now, delta) {
    const round = this.round;
    if (round.pilot !== human) {
      if (!round.decision) this.planLanding();
      this.steer(now);
    }
    const step = baseStepMs / speed;
    round.dropElapsed += delta;
    while (round.dropElapsed >= step) {
      round.dropElapsed -= step;
      this.down();
    }
  }

  planLanding() {
    const round = this.round;
    const moves = landings(round.grid, round.shape, round.x, round.y);
    const decision = {goal: null, nextInputAt: 0, enginePick: moves.length === 1};
    round.decision = decision;
    if (decision.enginePick) {
      decision.goal = moves[0];
    } else {
      const candidates = shortlist(rankLandings(moves, round));
      if (candidates.length === 1) {
        decision.enginePick = true;
        decision.goal = candidates[0].move;
      } else if (this.pending) {
        decision.miss = "The model was still working on an earlier piece.";
      } else {
        this.requestLanding(round, decision, candidates);
        return;
      }
    }
    round.status = decision.enginePick ? "The engine found a clear landing." : decision.miss;
    this.renderTelemetry();
  }

  async requestLanding(round, decision, candidates) {
    const {model, provider} = round.pilot;
    const options = candidates.map(({option}, id) => ({id, ...option}));
    const request = {round, startedAt: performance.now()};
    const headers = {"Content-Type": "application/json"};
    if (provider === "openrouter" && openrouterKey) headers["X-OpenRouter-Key"] = openrouterKey;
    this.pending = request;
    round.status = `Comparing ${options.length} possible landings…`;
    this.renderTelemetry();
    try {
      const {id} = await api("/api/move", {
        method: "POST", redirect: "error", headers, body: JSON.stringify({provider, model, options})
      });
      if (this.round !== round || !isLive()) return;
      if (!Number.isInteger(id) || !candidates[id]) throw new Error("The model returned an invalid landing.");
      round.lastReplyMs = performance.now() - request.startedAt;
      round.totalReplyMs += round.lastReplyMs;
      round.replies++;
      round.error = "";
      if (round.decision === decision) {
        decision.goal = candidates[id].move;
        round.status = `Model chose column ${decision.goal.left + 1}.`;
      }
    } catch (error) {
      if (this.round === round && isLive()) {
        decision.miss = "The model did not return a usable move.";
        round.error = error.message;
        if (round.decision === decision) round.status = "The piece keeps falling.";
      }
    } finally {
      this.pending = null;
      if (this.round === round) this.renderTelemetry();
    }
  }

  steer(now) {
    const {decision, grid, shape, x, y} = this.round;
    const goal = decision.goal;
    if (!goal || now < decision.nextInputAt || y > goal.top || poseKey(shape, x) === goal.key) return;
    decision.nextInputAt = now + inputIntervalMs / speed;
    const reachable = landings(grid, shape, x, y).find(move => move.key === goal.key && move.top === goal.top);
    if (reachable?.firstStep) {
      this.round.shape = reachable.firstStep.shape;
      this.round.x = reachable.firstStep.left;
      this.draw();
    }
  }

  recordLanding(top) {
    const round = this.round;
    const decision = round.decision;
    if (!decision) return;
    const {goal, enginePick} = decision;
    const reached = goal && poseKey(round.shape, round.x) === goal.key && top === goal.top;
    if (!enginePick) {
      round.modelTurns++;
      if (reached) round.landedTurns++;
    }
    if (reached) {
      round.outcome = enginePick ? "Engine landing." : `Model landing reached in column ${round.x + 1}.`;
    } else if (goal) {
      round.outcome = "The piece did not reach the chosen landing.";
    } else {
      round.outcome = decision.miss || "The piece locked before the model replied.";
    }
  }
}

const players = [new Player(0), new Player(1)];
let activePlayers = [players[0]];
const dialog = $("connection-dialog");

function isLive() {
  return phase === "playing" || phase === "paused";
}

function configurePilots() {
  const aiPilots = openrouterAllowed && (openrouterKey || serverHasKey) ? [...models, jev] : models;
  const defaultAI = aiPilots.find(pilot => pilot.model === "laya:latest") ?? aiPilots[0];
  const humanPlayer = activePlayers.find(player => player.preferred === human.id);
  const fallback = mode === "solo" ? human : defaultAI;
  for (const player of activePlayers) {
    player.setOptions(aiPilots, !humanPlayer || humanPlayer === player, fallback);
  }
}

function canStartMatch() {
  return mode === "solo" || (activePlayers.every(player => player.pilot)
    && activePlayers.some(player => player.pilot !== human));
}

function renderMatch() {
  const label = {ready: mode === "solo" ? "Start run" : "Start match", playing: "Pause",
    paused: "Resume", finished: "Play again"};
  $("start-label").textContent = label[phase];
  $("start-icon").setAttribute("href", phase === "playing" ? "#icon-pause" : "#icon-play");
  const needsPilot = !isLive() && !canStartMatch();
  $("start").disabled = needsPilot;
  $("match-setup-status").hidden = !needsPilot;
  $("reset").disabled = phase === "ready";
  for (const player of activePlayers) player.renderChrome();
}

function resetMatch() {
  phase = "ready";
  pieceSequence = [];
  $("match-result").hidden = true;
  configurePilots();
  for (const player of activePlayers) player.reset();
  renderMatch();
}

function startOrPause() {
  if (phase === "playing") {
    phase = "paused";
    renderMatch();
    return;
  }
  if (phase === "finished") resetMatch();
  if (phase === "ready") {
    if (!canStartMatch()) return;
    for (const player of activePlayers) player.round.pilot = player.pilot;
  }
  phase = "playing";
  previousFrame = performance.now();
  renderMatch();
  focusHumanBoard();
}

function focusHumanBoard() {
  activePlayers.find(player => player.round.pilot === human)?.board.focus({preventScroll: true});
}

function finishMatch() {
  const survivors = activePlayers.filter(player => !player.round.over);
  if (survivors.length === activePlayers.length) return;
  phase = "finished";
  const winner = survivors[0];
  let message = "Run complete. Your final score is shown below.";
  for (const player of activePlayers) {
    player.round.status = player.round.pilot === human ? "" : "Round complete.";
    if (mode === "solo") player.round.result = "Game over";
    else if (!winner) player.round.result = "Draw";
    else player.round.result = player === winner ? "Winner" : "Top out";
  }
  if (mode === "versus") {
    message = winner ? `${winner.name} wins · ${winner.round.pilot.name}` : "Draw · Both boards topped out.";
  }
  const result = $("match-result");
  result.textContent = message;
  result.hidden = false;
  configurePilots();
  renderMatch();
}

function setMode(next) {
  mode = next;
  const versus = mode === "versus";
  activePlayers = versus ? players : [players[0]];
  players[1].element.hidden = !versus;
  $("arena").classList.toggle("versus", versus);
  for (const button of document.querySelectorAll("[data-mode]")) {
    button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
  }
  $("arena-title").textContent = versus ? "Versus match" : "Solo run";
  $("arena-description").textContent = versus ? "Human vs AI or AI vs AI. Both boards get the same pieces."
    : "One board. Play it yourself or pick an AI pilot.";
  resetMatch();
}

function tick(now) {
  if (phase === "playing") {
    // Avoid a burst of gravity steps after the tab has been in the background.
    const delta = Math.min(100, Math.max(0, now - previousFrame));
    for (const player of activePlayers) player.advance(now, delta);
    finishMatch();
  }
  if (isLive()) {
    for (const player of activePlayers) {
      if (player.pending) player.renderTimer(now);
    }
  }
  previousFrame = now;
  requestAnimationFrame(tick);
}

function updateOptions() {
  if (isLive()) return;
  configurePilots();
  renderMatch();
}

function renderConnections() {
  $("key-fields").disabled = !openrouterAllowed || validatingKey;
  $("key-help").hidden = !openrouterAllowed;
  $("clear-key").hidden = !openrouterKey;
  $("key-status").textContent = !openrouterAllowed ? "To add a key, open the game over HTTPS or on localhost."
    : validatingKey ? "Checking your key with TypeSafe Jev 1.14…"
    : keyError || (openrouterKey ? "Verified with TypeSafe Jev 1.14. Key saved for this tab."
      : serverHasKey ? "A server API key is configured. You can add your own for this tab."
      : "Add an API key to use the Jev pilot.");
}

async function refreshModels() {
  if (refreshing) return;
  refreshing = true;
  $("refresh-models").disabled = true;
  $("ollama-status").textContent = "Looking for local models…";
  try {
    const catalog = await api("/api/models");
    models = catalog.models.map(name => ({id: `ollama:${name}`, name, model: name, provider: "ollama"}));
    openrouterAllowed = securePage || catalog.openrouterAllowed;
    serverHasKey = catalog.jev;
    const count = models.length;
    $("ollama-status").textContent = catalog.ollamaError || (count
      ? `${count} local ${count === 1 ? "model" : "models"} available.` : "No local models installed.");
    updateOptions();
    renderConnections();
  } catch (error) {
    $("ollama-status").textContent = error.message;
  } finally {
    refreshing = false;
    $("refresh-models").disabled = false;
  }
}

for (const button of document.querySelectorAll("[data-mode]")) {
  button.onclick = () => {
    if (button.dataset.mode !== mode) setMode(button.dataset.mode);
  };
}
$("start").onclick = startOrPause;
$("reset").onclick = resetMatch;
$("speed").oninput = () => {
  const next = Number($("speed").value);
  for (const player of activePlayers) player.round.dropElapsed *= speed / next;
  speed = next;
  const label = `${numbers.format(speed)}×`;
  $("speed-value").value = label;
  $("speed").setAttribute("aria-valuetext", label);
};
$("speed").onpointerup = () => {
  if (phase === "playing") focusHumanBoard();
};
$("connections").onclick = () => {
  if (phase === "playing") startOrPause();
  dialog.showModal();
};
$("refresh-models").onclick = refreshModels;
$("key-form").onsubmit = async event => {
  event.preventDefault();
  if (!openrouterAllowed || validatingKey) return;
  const input = $("openrouter-key");
  const key = input.value.trim();
  if (!/^[\x21-\x7e]{1,512}$/.test(key)) {
    keyError = "Enter an API key without spaces.";
    renderConnections();
    input.focus();
    return;
  }
  validatingKey = true;
  keyError = "";
  renderConnections();
  try {
    const {model} = await api("/api/openrouter/validate", {
      method: "POST", redirect: "error", headers: {"X-OpenRouter-Key": key}
    });
    if (model !== jev.model) throw new Error("The server did not verify TypeSafe Jev 1.14.");
    openrouterKey = key;
    input.value = "";
    updateOptions();
  } catch (error) {
    keyError = error.message;
  } finally {
    validatingKey = false;
    renderConnections();
  }
};
$("clear-key").onclick = () => {
  openrouterKey = "";
  keyError = "";
  renderConnections();
  updateOptions();
  $("openrouter-key").focus();
};
dialog.onclose = () => { $("openrouter-key").value = ""; };

document.addEventListener("keydown", event => {
  if (phase !== "playing" || dialog.open || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.target.closest?.("input, select, textarea, [contenteditable]")) return;
  if (event.code === "Space" && event.target.closest?.("button")) return;
  const move = keys[event.code];
  const player = activePlayers.find(player => player.round.pilot === human);
  if (!move || !player) return;
  event.preventDefault();
  if (!(event.repeat && move === "drop") && player.input(move)) finishMatch();
});

setMode("solo");
renderConnections();
refreshModels();
requestAnimationFrame(tick);
