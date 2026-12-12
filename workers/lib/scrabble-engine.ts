/* ============================================
   MIRAI AI - Motor puro del Scrabble educativo
   Sin dependencias de `cloudflare:workers`: bolsa, atriles, validación de
   colocaciones, puntuación y fin de partida se pueden probar de forma aislada.

   El Durable Object ScrabbleRoom es la única autoridad; este módulo modela las
   reglas y muta el estado recibido. La validación de palabras se hace contra un
   diccionario (`Set<string>`) que el DO carga desde public/data/es-words.txt.
   ============================================ */

export const BOARD_SIZE = 15;
export const RACK_SIZE = 7;
export const CENTER = Math.floor(BOARD_SIZE / 2); // 7
export const ANSWER_SECONDS = 30;
export const ANSWER_FEEDBACK_SECONDS = 5;
export const MAX_WORD_LENGTH = BOARD_SIZE;

export type ScrabbleStatus = 'lobby' | 'playing' | 'question' | 'finished';
export type ScrabbleDifficulty = 'easy' | 'medium' | 'hard';

/** Valores de las letras (Scrabble en español, sin casillas premium). */
export const LETTER_VALUES: Record<string, number> = {
  a: 1, b: 3, c: 3, d: 2, e: 1, f: 4, g: 2, h: 4, i: 1, j: 8, k: 8, l: 1,
  m: 3, n: 1, ñ: 8, o: 1, p: 3, q: 5, r: 1, s: 1, t: 1, u: 1, v: 4, w: 8,
  x: 8, y: 4, z: 10,
};

/** Distribución de fichas de la bolsa (99 fichas + comodines se añaden aparte). */
export const LETTER_DISTRIBUTION: Record<string, number> = {
  a: 12, b: 2, c: 4, d: 5, e: 12, f: 1, g: 2, h: 2, i: 6, j: 1, k: 1, l: 4,
  m: 2, n: 5, ñ: 1, o: 9, p: 2, q: 1, r: 5, s: 6, t: 4, u: 5, v: 1, w: 1,
  x: 1, y: 1, z: 1,
};

export const BLANK_COUNT = 2;

export interface ScrabbleTile {
  id: string;
  /** '' solo para comodines sin usar. */
  letter: string;
  value: number;
  blank: boolean;
}

export interface PlacedTile {
  letter: string;
  value: number;
  blank: boolean;
  /** DNI del jugador que la colocó (nunca se expone en el estado público). */
  owner: string;
  turn: number;
}

export type BoardCell = PlacedTile | null;
export type Board = BoardCell[][];

export interface ScrabblePlayer {
  dni: string;
  nickname: string;
  role: 'player' | 'spectator';
  seat: number;
  ready: boolean;
  connected: boolean;
  rack: ScrabbleTile[];
  /** Porcentaje acumulado (0-100). */
  percent: number;
  /** Aciertos de quiz (desempate). */
  correctCount: number;
  answered: boolean;
}

export interface PendingQuestion {
  id: string;
  difficulty: ScrabbleDifficulty;
  question: string;
  options: string[];
  answer: number;
  explanation: string;
  concept: string;
}

export interface ReviewItem {
  question: string;
  options: string[];
  correctIndex: number;
  chosen: number | null;
  explanation: string;
  concept: string;
}

export interface ScratchQuestionEvent {
  sourceDni: string;
  wordScore: number;
  words: string[];
  difficulty: ScrabbleDifficulty;
  deadline: number;
  answerAt?: Record<string, number>;
  resolveAt?: number | null;
}

export interface ScrabbleConfig {
  roundMaxMinutes: number;
}

export interface ScrabbleState {
  roomId: string;
  code: string;
  sectionId: string | null;
  assignmentId: string | null;
  matchId: string | null;
  gameType: 'scrabble';
  maxScore: number;
  maxPlayers: number;
  turnSeconds: number;
  gradingMode: 'formative' | 'summative';
  status: ScrabbleStatus;
  players: ScrabblePlayer[];
  board: Board;
  bag: ScrabbleTile[];
  turnIndex: number;
  turnCount: number;
  turnDeadline: number | null;
  questionDeadline: number | null;
  questionEvent: ScratchQuestionEvent | null;
  pendingQuestions: Record<string, PendingQuestion>;
  answers: Record<string, number>;
  review: Record<string, ReviewItem[]>;
  /** Pases consecutivos sin ninguna jugada válida. */
  consecutivePasses: number;
  roundStartedAt: number;
  config: ScrabbleConfig;
  winnerDni: string | null;
  seq: number;
  version: number;
}

export const DEFAULT_CONFIG: ScrabbleConfig = {
  roundMaxMinutes: 30,
};

function randomInt(maxExclusive: number): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % maxExclusive;
}

export function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function createEmptyBoard(): Board {
  return Array.from({ length: BOARD_SIZE }, () => Array<BoardCell>(BOARD_SIZE).fill(null));
}

/** Bolsa estándar: fichas por letra + 2 comodines. */
export function createBag(): ScrabbleTile[] {
  const bag: ScrabbleTile[] = [];
  for (const [letter, count] of Object.entries(LETTER_DISTRIBUTION)) {
    for (let i = 0; i < count; i++) {
      bag.push({ id: `${letter}-${i}`, letter, value: LETTER_VALUES[letter] ?? 0, blank: false });
    }
  }
  for (let i = 0; i < BLANK_COUNT; i++) {
    bag.push({ id: `blank-${i}`, letter: '', value: 0, blank: true });
  }
  return shuffle(bag);
}

export function isActive(player: ScrabblePlayer): boolean {
  return player.role === 'player';
}

export function activePlayers(state: ScrabbleState): ScrabblePlayer[] {
  return state.players.filter(isActive);
}

export function currentPlayer(state: ScrabbleState): ScrabblePlayer | undefined {
  return state.players[state.turnIndex];
}

/** Rellena el atril de un jugador desde la bolsa. */
export function refillRack(state: ScrabbleState, player: ScrabblePlayer): void {
  while (player.rack.length < RACK_SIZE && state.bag.length > 0) {
    player.rack.push(state.bag.shift()!);
  }
}

export function normalizeWord(word: string): string {
  // Las fichas no llevan tildes, pero se aceptan vocales acentuadas por si el
  // diccionario o una entrada las traen. La ñ se conserva como letra propia.
  return word
    .toLowerCase()
    .replace(/[áàä]/g, 'a')
    .replace(/[éèë]/g, 'e')
    .replace(/[íìï]/g, 'i')
    .replace(/[óòö]/g, 'o')
    .replace(/[úùü]/g, 'u')
    .replace(/[^a-zñ]/g, '');
}

export function isBlankLetterValid(letter: string): boolean {
  return /^[a-zñ]$/.test(letter);
}

export interface Placement {
  rackIndex: number;
  row: number;
  col: number;
  /** Solo para comodines: letra elegida. */
  letter?: string;
}

export interface PlayResult {
  error?: string;
  words?: string[];
  score?: number;
  usedRackIndexes?: number[];
}

interface WordInstance {
  word: string;
  cells: { row: number; col: number }[];
}

function cellLetter(cell: BoardCell): string {
  return cell ? cell.letter : '';
}

/** Devuelve la palabra (máxima) que pasa por (row,col) en la dirección dada. */
function collectWord(
  board: Board,
  row: number,
  col: number,
  dr: number,
  dc: number,
): WordInstance {
  let r = row;
  let c = col;
  while (r - dr >= 0 && c - dc >= 0 && board[r - dr][c - dc]) {
    r -= dr;
    c -= dc;
  }
  const cells: { row: number; col: number }[] = [];
  let word = '';
  while (r >= 0 && c >= 0 && r < BOARD_SIZE && c < BOARD_SIZE && board[r][c]) {
    cells.push({ row: r, col: c });
    word += cellLetter(board[r][c]);
    r += dr;
    c += dc;
  }
  return { word, cells };
}

function cloneBoard(board: Board): Board {
  return board.map((row) => row.slice());
}

/**
 * Valida la colocación y la aplica sobre una copia del tablero. Devuelve el
 * resultado con las palabras formadas y la puntuación (suma de letras). No
 * muta el estado: el DO llama a `applyPlay` tras validar.
 */
export function validatePlay(
  state: ScrabbleState,
  dni: string,
  placements: Placement[],
  dictionary: Set<string>,
): { error?: string; board?: Board; words?: string[]; score?: number; usedRackIndexes?: number[] } {
  if (state.status !== 'playing') return { error: 'not_playing' };
  const current = currentPlayer(state);
  if (!current || current.dni !== dni) return { error: 'not_your_turn' };
  const player = state.players.find((p) => p.dni === dni);
  if (!player || player.role !== 'player') return { error: 'not_a_player' };

  if (!Array.isArray(placements) || placements.length === 0) return { error: 'no_tiles' };
  if (placements.length > RACK_SIZE) return { error: 'too_many_tiles' };

  const seenCells = new Set<string>();
  const usedRackIndexes: number[] = [];
  const boardBefore = state.board;

  const temp = cloneBoard(state.board);
  const newCells: { row: number; col: number }[] = [];

  for (const placement of placements) {
    const row = Number(placement.row);
    const col = Number(placement.col);
    const rackIndex = Number(placement.rackIndex);
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0 || row >= BOARD_SIZE || col >= BOARD_SIZE) {
      return { error: 'out_of_bounds' };
    }
    const cellKey = `${row}:${col}`;
    if (seenCells.has(cellKey)) return { error: 'duplicate_cell' };
    seenCells.add(cellKey);
    if (temp[row][col]) return { error: 'cell_occupied' };

    if (!Number.isInteger(rackIndex) || rackIndex < 0 || rackIndex >= player.rack.length) {
      return { error: 'bad_rack_index' };
    }
    if (usedRackIndexes.includes(rackIndex)) return { error: 'duplicate_tile' };
    usedRackIndexes.push(rackIndex);

    const tile = player.rack[rackIndex];
    let letter: string;
    if (tile.blank) {
      letter = String(placement.letter ?? '').toLowerCase();
      if (!isBlankLetterValid(letter)) return { error: 'bad_blank_letter' };
    } else {
      letter = tile.letter;
    }
    temp[row][col] = {
      letter,
      value: tile.blank ? 0 : tile.value,
      blank: tile.blank,
      owner: dni,
      turn: state.turnCount,
    };
    newCells.push({ row, col });
  }

  const rows = new Set(newCells.map((c) => c.row));
  const cols = new Set(newCells.map((c) => c.col));
  const singleLine = rows.size === 1 || cols.size === 1;
  if (!singleLine) return { error: 'not_single_line' };

  const horizontal = rows.size === 1;

  // La línea del eje debe ser contigua (sin huecos entre las fichas nuevas).
  const axisCoords = newCells.map((c) => (horizontal ? c.col : c.row));
  const minCoord = Math.min(...axisCoords);
  const maxCoord = Math.max(...axisCoords);
  const fixed = horizontal ? newCells[0].row : newCells[0].col;
  for (let coord = minCoord; coord <= maxCoord; coord++) {
    const cell = horizontal ? temp[fixed][coord] : temp[coord][fixed];
    if (!cell) return { error: 'word_gap' };
  }

  // Primera jugada: debe cubrir el centro. El resto: debe tocar el tablero.
  const boardWasEmpty = boardBefore.every((row) => row.every((cell) => !cell));
  if (boardWasEmpty) {
    const coversCenter = newCells.some((c) => c.row === CENTER && c.col === CENTER);
    if (!coversCenter) return { error: 'must_use_center' };
    const mainLength = maxCoord - minCoord + 1;
    if (mainLength < 2) return { error: 'too_short' };
  } else {
    const touches = newCells.some((c) => {
      const neighbors = [
        [c.row - 1, c.col],
        [c.row + 1, c.col],
        [c.row, c.col - 1],
        [c.row, c.col + 1],
      ];
      return neighbors.some(
        ([r, cc]) => r >= 0 && cc >= 0 && r < BOARD_SIZE && cc < BOARD_SIZE && boardBefore[r][cc],
      );
    });
    if (!touches) return { error: 'must_connect' };
  }

  // Reúne todas las palabras formadas (principal + cruzadas) únicas.
  const found = new Map<string, WordInstance>();
  for (const cell of newCells) {
    const h = collectWord(temp, cell.row, cell.col, 0, 1);
    if (h.word.length >= 2) {
      const start = h.cells[0];
      found.set(`h:${start.row}:${start.col}:${h.word.length}`, h);
    }
    const v = collectWord(temp, cell.row, cell.col, 1, 0);
    if (v.word.length >= 2) {
      const start = v.cells[0];
      found.set(`v:${start.row}:${start.col}:${v.word.length}`, v);
    }
  }

  if (found.size === 0) return { error: 'too_short' };

  for (const instance of found.values()) {
    if (instance.word.length > MAX_WORD_LENGTH) return { error: 'word_too_long' };
    if (!dictionary.has(normalizeWord(instance.word))) return { error: 'invalid_word', words: [instance.word] };
  }

  // Puntuación: suma de los valores de todas las letras de todas las palabras.
  let score = 0;
  const words: string[] = [];
  for (const instance of found.values()) {
    words.push(instance.word);
    for (const { row, col } of instance.cells) score += temp[row][col]?.value ?? 0;
  }

  return { board: temp, words, score, usedRackIndexes };
}

/**
 * Aplica una jugada ya validada: coloca las fichas, descuenta el atril, suma el
 * porcentaje al jugador y repone fichas. Devuelve las palabras y puntos.
 */
export function applyPlay(
  state: ScrabbleState,
  dni: string,
  validated: { board: Board; words: string[]; score: number; usedRackIndexes: number[] },
): { words: string[]; score: number } {
  const player = state.players.find((p) => p.dni === dni)!;
  state.board = validated.board;
  state.turnCount += 1;

  const toRemove = [...validated.usedRackIndexes].sort((a, b) => b - a);
  for (const index of toRemove) player.rack.splice(index, 1);
  refillRack(state, player);

  player.percent = Math.min(100, player.percent + validated.score);
  state.consecutivePasses = 0;
  return { words: validated.words, score: validated.score };
}

export function passTurn(state: ScrabbleState): void {
  state.consecutivePasses += 1;
}

export function questionDifficulty(words: string[]): ScrabbleDifficulty {
  const longest = words.reduce((max, w) => Math.max(max, w.length), 0);
  if (longest <= 5) return 'easy';
  if (longest <= 8) return 'medium';
  return 'hard';
}

export function hasReached100(state: ScrabbleState): ScrabblePlayer | null {
  return activePlayers(state).find((p) => p.percent >= 100) ?? null;
}

/** Fin por pases consecutivos de todos los jugadores activos sin jugar. */
export function passesExhausted(state: ScrabbleState): boolean {
  const count = Math.max(1, activePlayers(state).length);
  return state.consecutivePasses >= count;
}

export function rankPlayers(state: ScrabbleState): ScrabblePlayer[] {
  return [...activePlayers(state)].sort((a, b) => {
    if (b.percent !== a.percent) return b.percent - a.percent;
    if (b.correctCount !== a.correctCount) return b.correctCount - a.correctCount;
    return a.seat - b.seat;
  });
}

export interface FinalScore {
  dni: string;
  rank: number;
  percent: number;
  correctCount: number;
  score: number;
  finalPercent: number;
}

export function computeFinalScores(state: ScrabbleState, order: ScrabblePlayer[], maxScore: number): FinalScore[] {
  return order.map((player, index) => {
    const percent = Math.max(0, Math.min(100, Math.round(player.percent)));
    return {
      dni: player.dni,
      rank: index + 1,
      percent,
      correctCount: player.correctCount,
      score: Math.round((maxScore * percent) / 100),
      finalPercent: percent,
    };
  });
}

/** Estado público: nunca expone bolsas ni atriles ajenos. */
export function publicBoard(board: Board) {
  return board.map((row) =>
    row.map((cell) =>
      cell
        ? {
            letter: cell.letter,
            blank: cell.blank,
            value: cell.value,
            turn: cell.turn,
          }
        : null,
    ),
  );
}
