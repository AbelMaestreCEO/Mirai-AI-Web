/* ============================================
   MIRAI AI - ScrabbleRoom (Durable Object)
   Una instancia por partida (idFromName(code)). Autoridad única del estado:
   tablero, bolsa, atriles, turnos, preguntas y conexiones. El cliente solo
   dibuja lo que recibe.

   Reglas:
     - Scrabble clásico 15x15 con atril de 7 fichas y bolsa estándar española.
     - Validación contra un diccionario español cargado desde public/data/.
     - Puntos de la palabra = suma de valores de letras (sin casillas premium).
     - Quien completa la palabra suma esos puntos y no responde; los demás
       reciben una pregunta cada uno (4 opciones, 30 s). Acierto = suman los
       puntos de la palabra; fallo/timeout = 0.
     - Gana quien llega a 100% o, al agotarse las jugadas/tiempo, el mayor %.
   ============================================ */
import { DurableObject } from 'cloudflare:workers';
import { recordConceptErrors } from '../lib/concept-errors';
import { recordTaskModeResult } from '../lib/task-progress';
import {
  ANSWER_FEEDBACK_SECONDS,
  ANSWER_SECONDS,
  DEFAULT_CONFIG,
  activePlayers,
  applyPlay,
  computeFinalScores,
  createBag,
  createEmptyBoard,
  currentPlayer,
  hasReached100,
  passTurn,
  passesExhausted,
  publicBoard,
  questionDifficulty,
  rankPlayers,
  refillRack,
  validatePlay,
  type PendingQuestion,
  type Placement,
  type ReviewItem,
  type ScrabbleConfig,
  type ScrabbleDifficulty,
  type ScrabblePlayer,
  type ScrabbleState,
  type ScrabbleTile,
} from '../lib/scrabble-engine';

export type { ScrabbleState } from '../lib/scrabble-engine';

interface WsAttachment {
  dni: string;
  nickname: string;
  canManage: boolean;
}

interface QuestionPayload {
  question: string;
  options: string[];
  answer: number;
  explanation?: string;
  concept?: string;
}

/** Diccionario compartido por todas las instancias del isolate. */
let dictionaryPromise: Promise<Set<string>> | null = null;

function loadDictionary(env: Env): Promise<Set<string>> {
  if (!dictionaryPromise) {
    dictionaryPromise = (async () => {
      const res = await env.ASSETS.fetch(new Request('https://assets.internal/data/es-words.txt'));
      if (!res.ok) throw new Error(`diccionario HTTP ${res.status}`);
      const text = await res.text();
      const set = new Set<string>();
      for (const line of text.split('\n')) {
        const word = line.trim();
        if (word) set.add(word);
      }
      return set;
    })().catch((error) => {
      dictionaryPromise = null;
      throw error;
    });
  }
  return dictionaryPromise;
}

function randomInt(maxExclusive: number): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % maxExclusive;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function jsonMsg(data: unknown, status: number): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Estado público: nunca expone bolsas ni atriles ajenos. */
export function publicState(state: ScrabbleState) {
  const winnerIndex = state.winnerDni
    ? state.players.findIndex((p) => p.dni === state.winnerDni)
    : -1;

  return {
    roomId: state.roomId,
    code: state.code,
    sectionId: state.sectionId,
    gameType: state.gameType,
    maxPlayers: state.maxPlayers,
    turnSeconds: state.turnSeconds,
    answerSeconds: ANSWER_SECONDS,
    gradingMode: state.gradingMode,
    status: state.status,
    turnIndex: state.turnIndex,
    board: publicBoard(state.board),
    bagCount: state.bag.length,
    consecutivePasses: state.consecutivePasses,
    seq: state.seq,
    version: state.version,
    turnDeadline: state.turnDeadline,
    questionDeadline: state.questionDeadline,
    questionActive: state.questionEvent !== null,
    questionSource: state.questionEvent
      ? publicId(state, state.questionEvent.sourceDni)
      : null,
    questionWordScore: state.questionEvent?.wordScore ?? null,
    questionWords: state.questionEvent?.words ?? null,
    winnerId: winnerIndex >= 0 ? `p${winnerIndex}` : null,
    players: state.players.map((p, i) => ({
      id: `p${i}`,
      nickname: p.nickname,
      role: p.role,
      avatarUrl: `/api/user/avatar/${encodeURIComponent(p.dni)}`,
      seat: p.seat,
      ready: p.ready,
      connected: p.connected,
      rackCount: p.rack.length,
      percent: Math.round(p.percent),
      correctCount: p.correctCount,
      answered: p.answered,
    })),
  };
}

function publicId(state: ScrabbleState, dni: string): string {
  const index = state.players.findIndex((p) => p.dni === dni);
  return index >= 0 ? `p${index}` : '';
}

const nextActive = (state: ScrabbleState, from: number): number => {
  const total = state.players.length;
  if (total === 0) return 0;
  let idx = from;
  for (let i = 0; i < total; i++) {
    idx = (idx + 1) % total;
    if (state.players[idx].role === 'player') return idx;
  }
  return from;
};

export class ScrabbleRoom extends DurableObject<Env> {
  private cachedState: ScrabbleState | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS scrabble_state (
         id INTEGER PRIMARY KEY CHECK (id = 1),
         state TEXT NOT NULL
       )`,
    );
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS question_pool (
         id TEXT PRIMARY KEY,
         difficulty TEXT,
         payload TEXT NOT NULL,
         used INTEGER NOT NULL DEFAULT 0
       )`,
    );
  }

  /* ─────────────── estado persistente ─────────────── */

  private loadState(): ScrabbleState | null {
    if (this.cachedState) return this.cachedState;
    const row = this.ctx.storage.sql
      .exec<{ state: string }>('SELECT state FROM scrabble_state WHERE id = 1')
      .toArray()[0];
    if (!row) return null;
    const state = JSON.parse(row.state) as ScrabbleState;
    if (!state.review) state.review = {};
    if (!state.config) state.config = { ...DEFAULT_CONFIG };
    this.cachedState = state;
    return state;
  }

  private saveState(state: ScrabbleState) {
    state.seq++;
    state.version++;
    this.cachedState = state;
    this.ctx.storage.sql.exec(
      `INSERT INTO scrabble_state (id, state) VALUES (1, ?)
       ON CONFLICT(id) DO UPDATE SET state = excluded.state`,
      JSON.stringify(state),
    );
  }

  private ensureAlarm(state: ScrabbleState) {
    const questionWhen =
      state.questionEvent?.resolveAt ?? state.questionDeadline ?? Date.now();
    const deadline =
      state.status === 'question'
        ? questionWhen
        : state.turnDeadline ?? Date.now() + state.turnSeconds * 1000;
    this.ctx.storage.setAlarm(deadline);
  }

  /* ─────────────── entrada HTTP / WebSocket ─────────────── */

  async fetch(request: Request): Promise<Response> {
    const dni = request.headers.get('X-Game-User');
    const nickname = safeDecode(request.headers.get('X-Game-Nickname') || '').slice(0, 24);
    const code = request.headers.get('X-Game-Code') || '';
    const sectionId = request.headers.get('X-Game-Section') || null;
    const canManage = request.headers.get('X-Game-CanManage') === '1';
    const turnHeader = Number(request.headers.get('X-Game-Turn-Seconds'));
    const turnSeconds =
      Number.isFinite(turnHeader) && turnHeader > 0
        ? Math.max(30, Math.min(180, Math.round(turnHeader)))
        : 90;

    if (!dni) return new Response('No autorizado', { status: 401 });

    if (request.headers.get('Upgrade') !== 'websocket') {
      if (request.method === 'POST' && request.headers.get('X-Game-Action')) {
        return this.handleAction(request);
      }
      const state = this.loadState();
      if (!state) return new Response('Sala no iniciada', { status: 404 });
      return new Response(JSON.stringify(publicState(state)), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const state = this.loadState() ?? this.createRoom(code, sectionId, turnSeconds);
    if (state.status === 'finished') this.resetToLobby(state);
    if (state.status === 'lobby') state.turnSeconds = turnSeconds;

    const player = this.upsertPlayer(state, dni, nickname);
    if (!player) {
      return new Response('Sala llena o partida en curso', { status: 409 });
    }

    this.closeDuplicateSockets(dni);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [`user:${dni}`]);
    server.serializeAttachment({
      dni,
      nickname: player?.nickname ?? nickname,
      canManage,
    } satisfies WsAttachment);

    this.saveState(state);
    server.send(JSON.stringify(this.snapshotFor(state, dni, canManage)));
    this.broadcastRoomState(state);
    if (state.status !== 'lobby' && state.status !== 'finished') this.ensureAlarm(state);

    return new Response(null, { status: 101, webSocket: client });
  }

  private createRoom(code: string, sectionId: string | null, turnSeconds: number): ScrabbleState {
    const state: ScrabbleState = {
      roomId: code || this.ctx.id.toString(),
      code,
      sectionId,
      assignmentId: null,
      matchId: null,
      gameType: 'scrabble',
      maxScore: 100,
      maxPlayers: 4,
      turnSeconds,
      gradingMode: 'summative',
      status: 'lobby',
      players: [],
      board: createEmptyBoard(),
      bag: [],
      turnIndex: 0,
      turnCount: 0,
      turnDeadline: null,
      questionDeadline: null,
      questionEvent: null,
      pendingQuestions: {},
      answers: {},
      review: {},
      consecutivePasses: 0,
      roundStartedAt: Date.now(),
      config: { ...DEFAULT_CONFIG },
      winnerDni: null,
      seq: 0,
      version: 0,
    };
    this.saveState(state);
    return state;
  }

  private upsertPlayer(state: ScrabbleState, dni: string, nickname: string): ScrabblePlayer | null {
    const existing = state.players.find((p) => p.dni === dni);
    if (existing) {
      existing.connected = true;
      if (nickname) existing.nickname = nickname;
      if (existing.role !== 'player' && state.status === 'lobby') {
        existing.role = 'player';
        existing.ready = false;
        existing.seat = activePlayers(state).filter((p) => p.dni !== dni).length;
      }
      return existing;
    }

    const active = activePlayers(state);
    if (state.status !== 'lobby' || active.length >= state.maxPlayers) return null;

    const player: ScrabblePlayer = {
      dni,
      nickname: nickname || `Jugador ${active.length + 1}`,
      role: 'player',
      seat: active.length,
      ready: false,
      connected: true,
      rack: [],
      percent: 0,
      correctCount: 0,
      answered: false,
    };
    state.players.push(player);
    return player;
  }

  private resetToLobby(state: ScrabbleState) {
    state.status = 'lobby';
    state.winnerDni = null;
    state.turnDeadline = null;
    state.questionDeadline = null;
    state.questionEvent = null;
    state.pendingQuestions = {};
    state.answers = {};
    state.review = {};
    state.board = createEmptyBoard();
    state.bag = [];
    state.turnIndex = 0;
    state.turnCount = 0;
    state.consecutivePasses = 0;
    state.roundStartedAt = Date.now();
    state.matchId = null;
    state.assignmentId = null;
    state.players = state.players.filter((p) => p.connected);
    for (const p of state.players) {
      p.role = 'player';
      p.rack = [];
      p.percent = 0;
      p.correctCount = 0;
      p.answered = false;
      p.ready = false;
    }
    this.saveState(state);
    void this.ctx.storage.deleteAlarm();
  }

  private closeDuplicateSockets(dni: string) {
    for (const socket of this.ctx.getWebSockets(`user:${dni}`)) {
      try {
        socket.close(4001, 'Reconexión en otra pestaña');
      } catch {
        /* ya cerrado */
      }
    }
  }

  /* ─────────────── acciones administrativas ─────────────── */

  private async handleAction(request: Request): Promise<Response> {
    const action = request.headers.get('X-Game-Action') || '';
    const role = request.headers.get('X-Game-Role') || '';
    const manager = request.headers.get('X-Game-Manager') === '1';
    if (!manager && role !== 'teacher' && role !== 'admin') {
      return jsonMsg({ error: 'Solo el creador de la sala o el docente puede administrarla' }, 403);
    }

    const state = this.loadState();
    if (!state) return jsonMsg({ error: 'La sala aún no tiene conexiones' }, 409);
    if (state.status === 'finished') this.resetToLobby(state);

    switch (action) {
      case 'start':
        return this.actionStart(request, state);
      case 'cancel':
        return this.actionCancel(state);
      case 'remove': {
        const target = request.headers.get('X-Game-Target');
        if (!target) return jsonMsg({ error: 'Falta el jugador a expulsar' }, 400);
        this.removePlayer(state, target);
        return jsonMsg({ ok: true }, 200);
      }
      default:
        return jsonMsg({ error: 'Acción desconocida' }, 400);
    }
  }

  private async actionStart(request: Request, state: ScrabbleState): Promise<Response> {
    if (state.status !== 'lobby') return jsonMsg({ error: 'La partida ya está iniciada' }, 409);
    if (activePlayers(state).length < 2) {
      return jsonMsg({ error: 'Se necesitan al menos 2 jugadores conectados' }, 409);
    }

    state.matchId = request.headers.get('X-Game-Match') || `${state.roomId}:${Date.now()}`;
    state.assignmentId = request.headers.get('X-Game-Assignment') || null;
    state.maxScore = Number(request.headers.get('X-Game-Max-Score') ?? 100) || 100;
    state.gradingMode =
      request.headers.get('X-Game-Grading-Mode') === 'formative' ? 'formative' : 'summative';

    const rawConfig = request.headers.get('X-Game-Config');
    if (rawConfig) {
      try {
        const parsed = JSON.parse(safeDecode(rawConfig)) as Partial<ScrabbleConfig>;
        state.config = { ...DEFAULT_CONFIG, ...parsed };
      } catch {
        state.config = { ...DEFAULT_CONFIG };
      }
    }

    try {
      await loadDictionary(this.env);
    } catch (error: any) {
      console.warn('ScrabbleRoom: diccionario no disponible —', error?.message ?? error);
      return jsonMsg({ error: 'El diccionario no está disponible. Inténtalo de nuevo.' }, 503);
    }

    await this.loadQuestionPool(state.assignmentId);
    if (state.assignmentId && this.poolCount() === 0) {
      return jsonMsg({ error: 'No hay preguntas disponibles para esta tarea' }, 409);
    }

    this.startGame(state);
    return jsonMsg({ ok: true }, 200);
  }

  private actionCancel(state: ScrabbleState): Response {
    const remaining = state.players.filter((p) => p.role === 'player' && p.connected).length;
    if (remaining > 1) {
      return jsonMsg({ error: 'Solo puedes cerrar la sala cuando quede un jugador' }, 409);
    }
    state.status = 'finished';
    state.turnDeadline = null;
    state.questionDeadline = null;
    this.saveState(state);
    this.broadcast({ type: 'error', seq: state.seq, code: 'room_cancelled' });
    void this.ctx.storage.deleteAlarm();
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(4003, 'Sala cancelada por el docente');
      } catch {
        /* ya cerrado */
      }
    }
    return jsonMsg({ ok: true }, 200);
  }

  private removePlayer(state: ScrabbleState, dni: string) {
    if (state.status === 'lobby') {
      state.players = state.players.filter((p) => p.dni !== dni);
    } else {
      const player = state.players.find((p) => p.dni === dni);
      if (player) {
        player.connected = false;
        if (player.rack.length) {
          state.bag.push(...player.rack);
          player.rack = [];
        }
      }
    }
    this.saveState(state);
    for (const ws of this.ctx.getWebSockets(`user:${dni}`)) {
      try {
        ws.close(4003, 'Has salido de la sala');
      } catch {
        /* ya cerrado */
      }
    }
    this.broadcastRoomState(state);
  }

  /* ─────────────── banco de preguntas ─────────────── */

  private async loadQuestionPool(assignmentId: string | null) {
    this.ctx.storage.sql.exec('DELETE FROM question_pool');
    if (!assignmentId) return;
    const rows = await this.env.MIRAI_AI_DB.prepare(
      'SELECT id, difficulty, payload FROM game_question_bank WHERE assignment_id = ?',
    )
      .bind(assignmentId)
      .all<any>();
    for (const row of rows.results ?? []) {
      this.ctx.storage.sql.exec(
        'INSERT OR IGNORE INTO question_pool (id, difficulty, payload, used) VALUES (?, ?, ?, 0)',
        row.id,
        row.difficulty ?? null,
        row.payload,
      );
    }
  }

  private poolCount(): number {
    const row = this.ctx.storage.sql
      .exec<{ n: number }>('SELECT COUNT(*) AS n FROM question_pool')
      .toArray()[0];
    return Number(row?.n ?? 0);
  }

  private takeQuestion(difficulty: ScrabbleDifficulty): PendingQuestion | null {
    const pick = (d: ScrabbleDifficulty | null) => {
      const rows = d
        ? this.ctx.storage.sql
            .exec<{ id: string; payload: string }>(
              'SELECT id, payload FROM question_pool WHERE used = 0 AND difficulty = ? ORDER BY random() LIMIT 1',
              d,
            )
            .toArray()
        : this.ctx.storage.sql
            .exec<{ id: string; payload: string }>(
              'SELECT id, payload FROM question_pool WHERE used = 0 ORDER BY random() LIMIT 1',
            )
            .toArray();
      return rows[0] ?? null;
    };

    const order: ScrabbleDifficulty[] =
      difficulty === 'easy'
        ? ['easy', 'medium', 'hard']
        : difficulty === 'medium'
          ? ['medium', 'easy', 'hard']
          : ['hard', 'medium', 'easy'];

    let row = order.map((d) => pick(d)).find((r) => r) ?? null;
    if (!row) {
      this.ctx.storage.sql.exec('UPDATE question_pool SET used = 0');
      row = order.map((d) => pick(d)).find((r) => r) ?? null;
    }
    if (!row) return null;

    this.ctx.storage.sql.exec('UPDATE question_pool SET used = 1 WHERE id = ?', row.id);
    try {
      const payload = JSON.parse(row.payload) as QuestionPayload;
      if (!Array.isArray(payload.options) || payload.options.length !== 4) return null;
      return this.shuffleOptions({
        id: row.id,
        difficulty,
        question: String(payload.question ?? ''),
        options: payload.options.map((o) => String(o)),
        answer: Number(payload.answer ?? 0),
        explanation: String(payload.explanation ?? ''),
        concept: String(payload.concept ?? ''),
      });
    } catch {
      return null;
    }
  }

  private shuffleOptions(question: PendingQuestion): PendingQuestion {
    const indices = question.options.map((_, i) => i);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }
    return {
      ...question,
      options: indices.map((i) => question.options[i]),
      answer: indices.indexOf(question.answer),
    };
  }

  /* ─────────────── mensajes de WebSocket ─────────────── */

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string') return;
    const attachment = ws.deserializeAttachment() as WsAttachment | null;
    if (!attachment) {
      ws.close(4002, 'Sin identidad');
      return;
    }

    let msg: any;
    try {
      msg = JSON.parse(message);
    } catch {
      this.send(ws, { type: 'error', seq: 0, code: 'bad_json' });
      return;
    }

    const state = this.loadState();
    if (!state) {
      this.send(ws, { type: 'error', seq: 0, code: 'room_not_found' });
      return;
    }

    switch (msg?.type) {
      case 'ping':
        this.send(ws, { type: 'pong', seq: state.seq });
        return;
      case 'join':
        ws.serializeAttachment({
          dni: attachment.dni,
          nickname: String(msg.nickname || attachment.nickname).slice(0, 24),
          canManage: attachment.canManage,
        } satisfies WsAttachment);
        this.send(ws, this.snapshotFor(state, attachment.dni, attachment.canManage));
        return;
      case 'ready':
        this.handleReady(state, attachment.dni);
        return;
      case 'play_word':
        await this.handlePlayWord(state, attachment.dni, msg.placements);
        return;
      case 'pass':
        this.handlePass(state, attachment.dni);
        return;
      case 'answer':
        this.handleAnswer(state, attachment.dni, String(msg.id ?? ''), Number(msg.choice));
        return;
      case 'chat':
        return;
      default:
        this.send(ws, { type: 'error', seq: state.seq, code: 'unknown_type' });
    }
  }

  async webSocketClose(ws: WebSocket) {
    const attachment = ws.deserializeAttachment() as WsAttachment | null;
    const state = this.loadState();
    if (!attachment || !state) return;
    const player = state.players.find((p) => p.dni === attachment.dni);
    if (player) {
      player.connected = false;
      this.saveState(state);
      this.broadcastRoomState(state);
    }
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws);
  }

  /* ─────────────── arranque ─────────────── */

  private startGame(state: ScrabbleState) {
    state.board = createEmptyBoard();
    state.bag = createBag();
    state.turnCount = 0;
    state.consecutivePasses = 0;
    state.roundStartedAt = Date.now();
    state.questionEvent = null;
    state.pendingQuestions = {};
    state.answers = {};
    state.questionDeadline = null;
    state.review = {};
    state.winnerDni = null;

    for (const player of state.players) {
      player.rack = [];
      player.percent = 0;
      player.correctCount = 0;
      player.answered = false;
    }
    const active = activePlayers(state);
    for (const player of active) refillRack(state, player);

    state.status = 'playing';
    state.turnIndex = active.length
      ? Math.max(0, state.players.indexOf(active[randomInt(active.length)]))
      : 0;
    state.turnDeadline = Date.now() + state.turnSeconds * 1000;

    this.saveState(state);
    this.broadcastSnapshots(state);
    this.broadcast({
      type: 'turn_started',
      seq: state.seq,
      dni: publicId(state, state.players[state.turnIndex]?.dni ?? ''),
      deadline: state.turnDeadline,
    });
    this.broadcastRoomState(state);
    this.ensureAlarm(state);
  }

  private broadcastSnapshots(state: ScrabbleState) {
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as WsAttachment | null;
      if (!attachment) continue;
      this.send(ws, this.snapshotFor(state, attachment.dni, attachment.canManage));
    }
  }

  private handleReady(state: ScrabbleState, dni: string) {
    const player = state.players.find((p) => p.dni === dni);
    if (!player || player.role !== 'player' || state.status !== 'lobby') return;
    player.ready = !player.ready;
    this.saveState(state);
    this.broadcastRoomState(state);
  }

  /* ─────────────── turno ─────────────── */

  private beginTurn(state: ScrabbleState) {
    state.status = 'playing';
    state.questionDeadline = null;
    for (const player of state.players) player.answered = false;
    state.turnDeadline = Date.now() + state.turnSeconds * 1000;
    this.saveState(state);
    this.broadcast({
      type: 'turn_started',
      seq: state.seq,
      dni: publicId(state, state.players[state.turnIndex]?.dni ?? ''),
      deadline: state.turnDeadline,
    });
    this.broadcastRoomState(state);
    this.ensureAlarm(state);
  }

  private advanceTurn(state: ScrabbleState) {
    state.turnIndex = nextActive(state, state.turnIndex);
    this.beginTurn(state);
  }

  private async handlePlayWord(state: ScrabbleState, dni: string, rawPlacements: unknown) {
    if (state.status !== 'playing') return this.sendError(dni, state, 'not_playing');
    const current = currentPlayer(state);
    if (!current || current.dni !== dni) return this.sendError(dni, state, 'not_your_turn');

    let dictionary: Set<string>;
    try {
      dictionary = await loadDictionary(this.env);
    } catch {
      return this.sendError(dni, state, 'dictionary_unavailable');
    }

    const placements = Array.isArray(rawPlacements) ? (rawPlacements as Placement[]) : [];
    const outcome = validatePlay(state, dni, placements, dictionary);
    if (outcome.error) {
      if (outcome.error === 'invalid_word' && outcome.words?.length) {
        this.sendTo(dni, { type: 'error', seq: state.seq, code: 'invalid_word', word: outcome.words[0] });
        return;
      }
      this.sendError(dni, state, outcome.error);
      return;
    }
    if (!outcome.board || !outcome.words || outcome.score === undefined || !outcome.usedRackIndexes) {
      this.sendError(dni, state, 'illegal_play');
      return;
    }

    const applied = applyPlay(state, dni, {
      board: outcome.board,
      words: outcome.words,
      score: outcome.score,
      usedRackIndexes: outcome.usedRackIndexes,
    });
    const player = state.players.find((p) => p.dni === dni)!;
    this.saveState(state);

    this.broadcast({
      type: 'word_played',
      seq: state.seq,
      dni: publicId(state, dni),
      words: applied.words,
      score: applied.score,
      percent: Math.round(player.percent),
      board: publicBoard(state.board),
      bagCount: state.bag.length,
    });
    this.sendTo(dni, { type: 'rack_update', seq: state.seq, rack: player.rack });

    // El que completa suma automáticamente; si llega a 100, gana ya.
    if (player.percent >= 100) {
      this.finishGame(state, player.dni);
      return;
    }

    this.openQuestionEvent(state, {
      sourceDni: dni,
      wordScore: applied.score,
      words: applied.words,
    });
  }

  private handlePass(state: ScrabbleState, dni: string) {
    if (state.status !== 'playing') return this.sendError(dni, state, 'not_playing');
    const current = currentPlayer(state);
    if (!current || current.dni !== dni) return this.sendError(dni, state, 'not_your_turn');

    passTurn(state);
    this.saveState(state);
    this.broadcast({
      type: 'pass_applied',
      seq: state.seq,
      dni: publicId(state, dni),
      consecutivePasses: state.consecutivePasses,
    });

    if (passesExhausted(state)) {
      const winner = rankPlayers(state)[0] ?? null;
      this.finishGame(state, winner?.dni ?? null);
      return;
    }
    this.advanceTurn(state);
  }

  /* ─────────────── preguntas ─────────────── */

  private openQuestionEvent(
    state: ScrabbleState,
    event: { sourceDni: string; wordScore: number; words: string[] },
  ) {
    const difficulty = questionDifficulty(event.words);
    const targets = activePlayers(state)
      .filter((p) => p.dni !== event.sourceDni)
      .map((p) => p.dni);

    state.pendingQuestions = {};
    state.answers = {};
    for (const dni of targets) {
      const question = this.takeQuestion(difficulty);
      if (question) {
        state.pendingQuestions[dni] = question;
        const player = state.players.find((p) => p.dni === dni);
        if (player) player.answered = false;
      }
    }

    if (Object.keys(state.pendingQuestions).length === 0) {
      // Sin banco: se continúa el turno sin preguntas ni penalización.
      this.broadcast({ type: 'error', seq: state.seq, code: 'no_questions' });
      this.advanceTurn(state);
      return;
    }

    const deadline = Date.now() + ANSWER_SECONDS * 1000;
    state.status = 'question';
    state.turnDeadline = null;
    state.questionDeadline = deadline;
    state.questionEvent = {
      sourceDni: event.sourceDni,
      wordScore: event.wordScore,
      words: event.words,
      difficulty,
      deadline,
      answerAt: {},
      resolveAt: null,
    };

    this.saveState(state);
    this.broadcast({
      type: 'question_phase_started',
      seq: state.seq,
      sourceDni: publicId(state, event.sourceDni),
      wordScore: event.wordScore,
      words: event.words,
      difficulty,
      deadline,
    });

    for (const dni of targets) {
      const question = state.pendingQuestions[dni];
      if (!question) continue;
      this.sendTo(dni, {
        type: 'question',
        seq: state.seq,
        id: question.id,
        question: question.question,
        options: question.options,
        difficulty: question.difficulty,
        wordScore: event.wordScore,
        words: event.words,
        deadline,
      });
    }

    this.broadcastRoomState(state);
    this.ensureAlarm(state);
  }

  private handleAnswer(state: ScrabbleState, dni: string, id: string, choice: number) {
    const event = state.questionEvent;
    if (state.status !== 'question' || !event) return this.sendError(dni, state, 'not_question_phase');
    const question = state.pendingQuestions[dni];
    if (!question || question.id !== id) return this.sendError(dni, state, 'not_your_question');
    if (state.answers[dni] !== undefined) return this.sendError(dni, state, 'already_answered');
    if (state.questionDeadline && Date.now() > state.questionDeadline) {
      return this.sendError(dni, state, 'question_timeout');
    }
    if (!Number.isInteger(choice) || choice < 0 || choice > 3) {
      return this.sendError(dni, state, 'bad_choice');
    }

    state.answers[dni] = choice;
    (event.answerAt ??= {})[dni] = Date.now();
    const player = state.players.find((p) => p.dni === dni);
    const correct = choice === question.answer;
    if (player) {
      player.answered = true;
      if (correct) {
        player.percent = Math.min(100, player.percent + event.wordScore);
        player.correctCount += 1;
      }
    }

    if (!correct && question.concept) {
      void recordConceptErrors(this.env, state.assignmentId, dni, 'scrabble', [question.concept]);
    }

    this.saveState(state);
    this.sendTo(dni, {
      type: 'question_result',
      seq: state.seq,
      id: question.id,
      correct,
      correctIndex: question.answer,
      correctOption: question.options[question.answer] ?? '',
      explanation: question.explanation,
      concept: question.concept,
      percent: player ? Math.round(player.percent) : undefined,
    });
    this.broadcastRoomState(state);

    const targets = Object.keys(state.pendingQuestions);
    if (targets.every((target) => state.answers[target] !== undefined)) {
      this.scheduleQuestionResolve(state);
    }
  }

  private scheduleQuestionResolve(state: ScrabbleState) {
    const event = state.questionEvent;
    if (!event) return;
    const now = Date.now();
    const answeredTimes = Object.values(event.answerAt ?? {});
    const lastAnswer = answeredTimes.length ? Math.max(...answeredTimes) : now;
    const resolveAt = lastAnswer + ANSWER_FEEDBACK_SECONDS * 1000;
    if (resolveAt <= now) {
      this.resolveQuestionEvent(state);
      return;
    }
    event.resolveAt = resolveAt;
    this.saveState(state);
    this.ensureAlarm(state);
    this.broadcastRoomState(state);
  }

  private resolveQuestionEvent(state: ScrabbleState) {
    const event = state.questionEvent;
    if (!event) return;

    for (const [dni, question] of Object.entries(state.pendingQuestions)) {
      const choice = state.answers[dni];
      if (choice !== undefined) continue;
      // Sin respuesta a tiempo: incorrecta, sin puntos.
      const player = state.players.find((p) => p.dni === dni);
      if (player) player.answered = true;
      this.addReviewItem(state, dni, question, null);
      this.sendTo(dni, {
        type: 'question_result',
        seq: state.seq,
        id: question.id,
        correct: false,
        correctIndex: question.answer,
        correctOption: question.options[question.answer] ?? '',
        explanation: question.explanation,
        concept: question.concept,
        timeout: true,
      });
      if (question.concept) {
        void recordConceptErrors(this.env, state.assignmentId, dni, 'scrabble', [question.concept]);
      }
    }

    // Repaso de las respuestas incorrectas (las correctas no van al repaso).
    for (const [dni, question] of Object.entries(state.pendingQuestions)) {
      const choice = state.answers[dni];
      if (choice !== undefined && choice !== question.answer) {
        this.addReviewItem(state, dni, question, choice);
      }
    }

    state.pendingQuestions = {};
    state.answers = {};
    state.questionEvent = null;
    state.questionDeadline = null;
    this.broadcast({ type: 'question_phase_end', seq: state.seq });

    const winner = hasReached100(state);
    if (winner) {
      const best = rankPlayers(state)[0] ?? winner;
      this.finishGame(state, best.dni);
      return;
    }
    this.advanceTurn(state);
  }

  private addReviewItem(state: ScrabbleState, dni: string, question: PendingQuestion, chosen: number | null) {
    const item: ReviewItem = {
      question: question.question,
      options: question.options,
      correctIndex: question.answer,
      chosen,
      explanation: question.explanation,
      concept: question.concept,
    };
    state.review[dni] = [...(state.review[dni] ?? []), item];
  }

  /* ─────────────── alarmas ─────────────── */

  async alarm() {
    const state = this.loadState();
    if (!state || state.status === 'lobby' || state.status === 'finished') return;

    if (state.status === 'question') {
      const now = Date.now();
      const event = state.questionEvent;
      if (event?.resolveAt && now >= event.resolveAt) {
        this.resolveQuestionEvent(state);
        return;
      }
      if (state.questionDeadline && now >= state.questionDeadline) {
        const answeredTimes = Object.values(event?.answerAt ?? {});
        const lastAnswer = answeredTimes.length ? Math.max(...answeredTimes) : 0;
        const keepOpenUntil = lastAnswer + ANSWER_FEEDBACK_SECONDS * 1000;
        if (lastAnswer && keepOpenUntil > now) {
          if (event) event.resolveAt = keepOpenUntil;
          this.saveState(state);
          this.ensureAlarm(state);
          return;
        }
        this.broadcast({ type: 'error', seq: state.seq, code: 'question_timeout' });
        this.resolveQuestionEvent(state);
      } else {
        this.ensureAlarm(state);
      }
      return;
    }

    if (Date.now() - state.roundStartedAt > state.config.roundMaxMinutes * 60_000) {
      const winner = rankPlayers(state)[0] ?? null;
      this.finishGame(state, winner?.dni ?? null, true);
      return;
    }

    if (state.turnDeadline && Date.now() >= state.turnDeadline) {
      this.broadcast({ type: 'error', seq: state.seq, code: 'turn_timeout' });
      this.handleTimeoutPass(state);
      return;
    }

    this.ensureAlarm(state);
  }

  private handleTimeoutPass(state: ScrabbleState) {
    const current = currentPlayer(state);
    if (current) {
      passTurn(state);
      this.broadcast({
        type: 'pass_applied',
        seq: state.seq,
        dni: publicId(state, current.dni),
        consecutivePasses: state.consecutivePasses,
        timeout: true,
      });
    }
    if (passesExhausted(state)) {
      const winner = rankPlayers(state)[0] ?? null;
      this.finishGame(state, winner?.dni ?? null);
      return;
    }
    this.advanceTurn(state);
  }

  /* ─────────────── fin de partida y nota ─────────────── */

  private finishGame(state: ScrabbleState, winnerDni: string | null, byTime = false) {
    state.status = 'finished';
    state.winnerDni = winnerDni;
    state.turnDeadline = null;
    state.questionDeadline = null;
    state.questionEvent = null;
    state.pendingQuestions = {};
    state.answers = {};
    this.saveState(state);

    const ordered = byTime || !winnerDni
      ? rankPlayers(state)
      : [
          ...activePlayers(state).sort((a, b) => {
            if (a.dni === winnerDni) return -1;
            if (b.dni === winnerDni) return 1;
            if (b.percent !== a.percent) return b.percent - a.percent;
            return a.seat - b.seat;
          }),
        ];
    const scores = computeFinalScores(state, ordered, state.maxScore);
    const publicWinner = winnerDni ? publicId(state, winnerDni) : '';

    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as WsAttachment | null;
      if (!attachment) continue;
      const mine = scores.find((s) => s.dni === attachment.dni) ?? null;
      this.send(ws, {
        type: 'game_over',
        seq: state.seq,
        winner: publicWinner,
        review: state.review[attachment.dni] ?? [],
        stats: mine
          ? {
              rank: mine.rank,
              percent: mine.percent,
              correctCount: mine.correctCount,
              score: mine.score,
            }
          : null,
        standings: scores.map((s) => ({
          id: publicId(state, s.dni),
          rank: s.rank,
          percent: s.percent,
        })),
      });
    }
    this.broadcastRoomState(state);
    void this.ctx.storage.deleteAlarm();
    void this.persistResults(state, scores);
  }

  private async persistResults(state: ScrabbleState, scores: ReturnType<typeof computeFinalScores>) {
    try {
      const matchId = state.matchId || `${state.roomId}:${Date.now()}`;
      const now = new Date().toISOString();

      await this.env.MIRAI_AI_DB.prepare(
        `INSERT INTO game_matches (id, room_id, status, started_at, finished_at, winner_dni, state_summary)
         VALUES (?, ?, 'finished', NULL, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = 'finished', finished_at = excluded.finished_at,
           winner_dni = excluded.winner_dni, state_summary = excluded.state_summary`,
      )
        .bind(
          matchId,
          state.roomId,
          now,
          state.winnerDni,
          JSON.stringify({
            turns: state.turnCount,
            players: scores.map((s) => ({
              rank: s.rank,
              percent: s.percent,
              correctCount: s.correctCount,
            })),
          }),
        )
        .run();

      await this.env.MIRAI_AI_DB.prepare('DELETE FROM game_results WHERE match_id = ?').bind(matchId).run();
      for (const entry of scores) {
        await this.env.MIRAI_AI_DB.prepare(
          `INSERT INTO game_results (match_id, user_dni, position, score, xp, created_at)
           VALUES (?, ?, ?, ?, 0, ?)
           ON CONFLICT(match_id, user_dni) DO UPDATE SET position = excluded.position, score = excluded.score`,
        )
          .bind(matchId, entry.dni, entry.rank, Math.round(entry.percent), now)
          .run();
      }

      await this.env.MIRAI_AI_DB.prepare("UPDATE game_rooms SET status = 'lobby' WHERE code = ?")
        .bind(state.code)
        .run();

      if (state.assignmentId) {
        await this.applyGrades(state, scores);
      }
    } catch (error: any) {
      console.warn('ScrabbleRoom.persistResults: D1 no disponible —', error.message);
    }
  }

  private async applyGrades(state: ScrabbleState, scores: ReturnType<typeof computeFinalScores>) {
    const formative = state.gradingMode === 'formative';
    for (const entry of scores) {
      const percent = entry.percent;
      const score = Math.round((state.maxScore * percent) / 100);

      if (state.assignmentId) {
        await recordTaskModeResult(
          this.env,
          state.assignmentId,
          entry.dni,
          'scrabble',
          formative ? 0 : score,
          state.maxScore,
          'game://scrabble',
          {
            general: `Scrabble completado: ${percent}% de la actividad y posición ${entry.rank}.`,
          },
        );
      }

      const existing = await this.env.MIRAI_AI_DB.prepare(
        'SELECT id, score, file_url FROM submissions WHERE assignment_id = ? AND user_dni = ?',
      )
        .bind(state.assignmentId, entry.dni)
        .first<any>();

      if (existing && !String(existing.file_url ?? '').startsWith('game://')) continue;
      if (!formative && existing && Number(existing.score ?? 0) >= score) continue;

      const feedback = JSON.stringify({
        source: 'scrabble',
        formative,
        percent,
        correct_count: entry.correctCount,
        max_score: state.maxScore,
        turns: state.turnCount,
      });

      await this.env.MIRAI_AI_DB.prepare(
        `INSERT INTO submissions
           (id, assignment_id, user_dni, file_url, status, score, graded_at, feedback, attempt_type)
         VALUES (?, ?, ?, 'game://scrabble', 'graded', ?, datetime('now'), ?, 'scrabble')
         ON CONFLICT(assignment_id, user_dni) DO UPDATE SET
           file_url = 'game://scrabble', status = 'graded', score = excluded.score,
           graded_at = excluded.graded_at, feedback = excluded.feedback, attempt_type = 'scrabble'`,
      )
        .bind(crypto.randomUUID(), state.assignmentId, entry.dni, formative ? null : score, feedback)
        .run();
    }
  }

  /* ─────────────── utilidades de difusión ─────────────── */

  private snapshotFor(state: ScrabbleState, dni: string, canManage: boolean) {
    const player = state.players.find((p) => p.dni === dni);
    const question = state.pendingQuestions[dni];
    const rack: ScrabbleTile[] = player?.rack ?? [];
    return {
      type: 'state_snapshot',
      seq: state.seq,
      you: publicId(state, dni),
      youRole: player?.role ?? 'player',
      youManage: canManage,
      rack,
      review: state.status === 'finished' ? state.review[dni] ?? [] : undefined,
      question: question
        ? {
            id: question.id,
            question: question.question,
            options: question.options,
            difficulty: question.difficulty,
            wordScore: state.questionEvent?.wordScore ?? 0,
            words: state.questionEvent?.words ?? [],
            deadline: state.questionDeadline,
            answered: state.answers[dni] !== undefined,
          }
        : null,
      state: publicState(state),
    };
  }

  private send(ws: WebSocket, message: Record<string, unknown> & { type: string; seq: number }) {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      /* socket muerto */
    }
  }

  private sendTo(dni: string, message: Record<string, unknown> & { type: string; seq: number }) {
    for (const ws of this.ctx.getWebSockets(`user:${dni}`)) {
      this.send(ws, message);
    }
  }

  private sendError(dni: string, state: ScrabbleState, code: string) {
    this.sendTo(dni, { type: 'error', seq: state.seq, code });
  }

  private broadcast(message: Record<string, unknown> & { type: string; seq: number }) {
    const payload = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(payload);
      } catch {
        /* socket muerto */
      }
    }
  }

  private broadcastRoomState(state: ScrabbleState) {
    this.broadcast({ type: 'room_state', seq: state.seq, state: publicState(state) });
  }
}
