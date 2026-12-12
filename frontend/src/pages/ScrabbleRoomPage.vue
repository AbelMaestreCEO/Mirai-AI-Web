<template>
  <header class="header">
    <MenuToggle />
    <div class="header-title">Scrabble</div>
  </header>

  <div class="scrabble-page">
    <div class="room-top">
      <div>
        <h1 class="room-title">
          Sala <span class="code">{{ code }}</span>
        </h1>
        <p v-if="state" class="muted small">
          {{ statusText }}
          · {{ playablePlayers.length }}/{{ state.maxPlayers }} jugadores
          <span class="badge">Bolsa: {{ state.bagCount }}</span>
        </p>
        <p v-else class="muted small">Scrabble educativo.</p>
      </div>
      <div class="top-actions">
        <button class="btn-secondary" type="button" @click="copyCode">{{ copied ? 'Copiado' : 'Copiar código' }}</button>
        <button class="link-btn danger" type="button" @click="leaveRoom">Salir</button>
      </div>
    </div>

    <div v-if="!state" class="game-card muted" role="status">Conectando con la sala…</div>

    <template v-else>
      <!-- Lobby -->
      <section v-if="state.status === 'lobby'" class="game-card">
        <h2>Jugadores</h2>
        <ul class="player-list">
          <li v-for="p in state.players" :key="p.id" class="player-item">
            <span class="avatar">{{ initials(p.nickname) }}</span>
            <span class="player-name">
              {{ p.nickname }}
              <span v-if="p.id === you" class="you-badge">Tú</span>
            </span>
            <span class="muted small">{{ p.connected ? 'conectado' : 'desconectado' }}</span>
            <span v-if="p.role === 'player'" class="ready-chip" :class="{ ready: p.ready }">
              {{ p.ready ? 'Listo' : 'Sin listo' }}
            </span>
          </li>
        </ul>

        <button class="btn-primary" type="button" @click="toggleReady">
          {{ me?.ready ? 'Quitar listo' : 'Estoy listo' }}
        </button>
        <button
          v-if="youManage"
          class="btn-primary"
          type="button"
          :disabled="playablePlayers.length < 2 || starting"
          @click="startGame"
        >
          {{ starting ? 'Preparando diccionario y preguntas…' : 'Iniciar partida' }}
        </button>
        <p v-if="youManage && playablePlayers.length < 2" class="muted small">
          Faltan jugadores: {{ playablePlayers.length }}/2 conectados en esta sala.
        </p>
        <p class="muted small">
          Se necesitan al menos 2 jugadores. Forma palabras válidas en el tablero de 15×15; quien completa la
          palabra suma sus puntos y los demás responden una pregunta para ganar ese porcentaje. Gana quien llega
          al 100% o tenga más porcentaje al agotarse la bolsa.
        </p>
      </section>

      <!-- Partida -->
      <template v-else>
        <section class="game-card board-card">
          <div class="players-strip" role="list" aria-label="Jugadores">
            <div
              v-for="p in playablePlayers"
              :key="p.id"
              class="player-chip"
              :class="{ active: p.id === currentPlayer?.id, me: p.id === you }"
              role="listitem"
            >
              <span class="player-chip-name">
                {{ p.nickname }}
                <span v-if="p.id === you" class="you-badge">Tú</span>
              </span>
              <span class="player-chip-pct">{{ p.percent }}%</span>
              <span class="player-chip-rack">{{ p.rackCount }} fichas</span>
            </div>
          </div>

          <div class="board-wrap">
            <div class="scrabble-board" role="grid" aria-label="Tablero de Scrabble">
              <template v-for="(row, r) in state.board" :key="`row-${r}`">
                <button
                  v-for="(cell, c) in row"
                  :key="`cell-${r}-${c}`"
                  class="cell"
                  :class="{
                    filled: !!cell,
                    pending: !!pendingAt(r, c),
                    center: r === CENTER_CELL && c === CENTER_CELL && !cell && !pendingAt(r, c),
                    clickable: canPlaceAt(r, c),
                  }"
                  type="button"
                  role="gridcell"
                  :aria-label="cellLabel(r, c, cell)"
                  @click="onCellClick(r, c)"
                >
                  <span v-if="pendingAt(r, c)" class="tile pending-tile">
                    <span class="tile-letter">{{ pendingAt(r, c)?.letter.toUpperCase() }}</span>
                    <span class="tile-value">{{ tileValueAt(r, c) }}</span>
                  </span>
                  <span v-else-if="cell" class="tile" :class="{ blank: cell.blank }">
                    <span class="tile-letter">{{ cell.letter.toUpperCase() }}</span>
                    <span class="tile-value">{{ cell.value }}</span>
                  </span>
                  <span v-else-if="r === CENTER_CELL && c === CENTER_CELL" class="center-star" aria-hidden="true">★</span>
                </button>
              </template>
            </div>
          </div>

          <!-- Atril -->
          <div class="rack-block">
            <div class="rack-head">
              <span v-if="isMyTurn" class="turn-text">Tu turno</span>
              <span v-else-if="state.status === 'playing' && currentPlayer" class="muted small">
                Turno de {{ currentPlayer.nickname }}
              </span>
              <span v-if="turnLeft !== null && state.status === 'playing'" class="turn-timer">{{ turnLeft }} s</span>
            </div>
            <div class="rack" role="list" aria-label="Tu atril">
              <button
                v-for="(tile, index) in rack"
                :key="tile.id"
                class="rack-tile"
                :class="{ selected: selectedRackIndex === index, used: isRackUsed(index), blank: tile.blank }"
                type="button"
                role="listitem"
                :disabled="!isMyTurn || isRackUsed(index)"
                :aria-label="`Ficha ${tile.blank ? 'comodín' : tile.letter.toUpperCase()}`"
                @click="selectRack(index)"
              >
                <span class="tile-letter">{{ tile.blank ? '·' : tile.letter.toUpperCase() }}</span>
                <span class="tile-value">{{ tile.value }}</span>
              </button>
              <span v-if="rack.length === 0" class="muted small">Sin fichas.</span>
            </div>
            <div class="rack-actions">
              <button class="btn-primary" type="button" :disabled="!isMyTurn || pending.length === 0 || submitting" @click="submitPlay">
                Enviar jugada
              </button>
              <button class="btn-secondary" type="button" :disabled="!isMyTurn || pending.length === 0" @click="clearPending">Limpiar</button>
              <button class="btn-secondary" type="button" :disabled="!isMyTurn || submitting" @click="pass">Pasar</button>
            </div>
            <p v-if="isMyTurn" class="muted small">
              Toca una ficha de tu atril y luego una casilla para colocarla. Las fichas nuevas deben formar una
              línea continua y conectar con el tablero.
            </p>
          </div>
        </section>
      </template>

      <!-- Fin de partida -->
      <div
        v-if="state.status === 'finished'"
        class="results-overlay"
        role="dialog"
        aria-modal="true"
        aria-labelledby="results-title"
      >
        <div class="results-card" :class="isVictory ? 'is-win' : 'is-lose'">
          <div class="results-hero">
            <span class="results-emoji" aria-hidden="true">{{ isVictory ? '🏆' : '🎯' }}</span>
            <h2 id="results-title" class="results-title">{{ isVictory ? '¡Victoria!' : 'Partida terminada' }}</h2>
            <p class="results-subtitle">
              <template v-if="isVictory">Llegaste al 100% o al mayor porcentaje y obtienes la nota completa.</template>
              <template v-else-if="winnerName">Ganó <strong>{{ winnerName }}</strong>. ¡Buen intento!</template>
              <template v-else>Partida terminada.</template>
            </p>
          </div>

          <div v-if="finalStats" class="results-score">
            <div
              class="score-ring"
              :style="{ background: `conic-gradient(var(--accent-color) 0 ${finalStats.percent}%, var(--secondary-container) 0)` }"
            >
              <span class="score-value">{{ finalStats.percent }}%</span>
              <span class="score-label">Porcentaje</span>
            </div>
            <div class="score-detail">
              <p>Aciertos <strong>{{ finalStats.correctCount }}</strong></p>
              <p>Posición <strong>#{{ finalStats.rank }}</strong></p>
              <p v-if="!isFormative">Puntuación <strong>{{ finalStats.score }}</strong></p>
            </div>
          </div>

          <div class="results-ranking">
            <h3>Clasificación</h3>
            <ol class="ranking-list">
              <li
                v-for="(p, i) in rankedPlayers"
                :key="p.id"
                class="ranking-row"
                :class="{ me: p.id === you }"
              >
                <span class="ranking-pos">{{ i + 1 }}</span>
                <span class="ranking-name">
                  {{ p.nickname }}
                  <span v-if="p.id === you" class="you-badge">Tú</span>
                </span>
                <span class="ranking-pct">{{ p.percent }}%</span>
              </li>
            </ol>
          </div>

          <div v-if="review.length" class="results-review">
            <h3>Repaso de errores</h3>
            <div v-for="(item, i) in review" :key="`review-${i}`" class="review-item">
              <p class="review-question">{{ item.question }}</p>
              <p class="muted small">
                Correcta: <strong>{{ optionLetter(item.correctIndex) }}. {{ item.options[item.correctIndex] }}</strong>
              </p>
              <p v-if="item.explanation" class="muted small">💡 {{ item.explanation }}</p>
              <p v-if="item.concept" class="muted small">🎯 Concepto: {{ item.concept }}</p>
            </div>
          </div>
          <p v-else class="muted small">Sin errores en esta partida. 🎉</p>

          <button class="btn-primary results-btn" type="button" @click="leaveRoom">Volver al lobby</button>
        </div>
      </div>
    </template>

    <!-- Pregunta privada -->
    <div v-if="activeQuestion" class="question-overlay" role="dialog" aria-modal="true" aria-labelledby="scrabble-q-title">
      <div :key="activeQuestion.id" class="question-card">
        <div class="question-head">
          <span class="q-badge" :class="activeQuestion.difficulty">{{ difficultyLabel(activeQuestion.difficulty) }}</span>
          <span class="points-hint">+{{ activeQuestion.wordScore }}% si aciertas</span>
          <span v-if="answerLeft !== null" class="timer">{{ answerLeft }} s</span>
        </div>
        <p v-if="questionFromLabel" class="question-from">{{ questionFromLabel }}</p>
        <h2 id="scrabble-q-title" class="question-text">{{ activeQuestion.question }}</h2>
        <div class="options">
          <button
            v-for="(option, i) in activeQuestion.options"
            :key="i"
            class="option-btn"
            type="button"
            :disabled="answerBusy || questionResult !== null || answerLeft === 0"
            @click="answer(i)"
          >
            <span class="option-letter">{{ optionLetter(i) }}</span>
            <span>{{ option }}</span>
          </button>
        </div>
        <div v-if="questionResult" class="question-feedback" :class="questionResult.correct ? 'ok' : 'bad'">
          <p v-if="questionResult.correct">¡Correcto! Sumas {{ activeQuestion.wordScore }}%.</p>
          <p v-else>
            {{ questionResult.timeout ? 'Se agotó el tiempo.' : 'Respuesta incorrecta.' }} No sumas porcentaje.
            La correcta era <strong>{{ optionLetter(questionResult.correctIndex) }}</strong>
            <span v-if="questionResult.correctOption">: {{ questionResult.correctOption }}</span>
          </p>
          <p v-if="questionResult.explanation" class="explanation">💡 {{ questionResult.explanation }}</p>
          <p v-if="questionResult.concept && !questionResult.correct" class="explanation">
            🎯 Concepto a repasar: {{ questionResult.concept }}
          </p>
        </div>
        <p class="muted small">
          {{ questionResult ? 'Respuesta enviada. Esperando a los demás…' : 'Responde antes de que se acabe el tiempo; si no, cuentan como incorrectas.' }}
        </p>
      </div>
    </div>

    <!-- Selector de letra para comodín -->
    <div v-if="blankTarget" class="question-overlay" role="dialog" aria-modal="true" aria-labelledby="blank-title">
      <div class="question-card blank-card">
        <h2 id="blank-title" class="question-text">Elige la letra del comodín</h2>
        <div class="blank-letters">
          <button
            v-for="letter in BLANK_LETTERS"
            :key="letter"
            class="blank-letter"
            type="button"
            @click="chooseBlankLetter(letter)"
          >{{ letter.toUpperCase() }}</button>
        </div>
        <button class="link-btn" type="button" @click="blankTarget = null">Cancelar</button>
      </div>
    </div>

    <div class="floating-toasts" aria-live="polite">
      <div v-if="connectionBanner" class="floating-toast info sticky" role="status">{{ connectionBanner }}</div>
      <div v-for="toast in toasts" :key="toast.id" class="floating-toast" :class="toast.tone" role="status">
        {{ toast.text }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import MenuToggle from '@/components/MenuToggle.vue';
import { api } from '@/lib/api';
import {
  BOARD_SIZE,
  CENTER_CELL,
  GameSocket,
  type Difficulty,
  type GameMessage,
  type ReviewItem,
  type ScrabbleBoard,
  type ScrabbleFinalStats,
  type ScrabbleQuestion,
  type ScrabbleState,
  type ScrabbleTile,
  type SocketStatus,
} from '@/lib/game';

const BLANK_LETTERS = 'abcdefghijklmnñopqrstuvwxyz'.split('');
const LETTER_VALUES: Record<string, number> = {
  a: 1, b: 3, c: 3, d: 2, e: 1, f: 4, g: 2, h: 4, i: 1, j: 8, k: 8, l: 1,
  m: 3, n: 1, ñ: 8, o: 1, p: 3, q: 5, r: 1, s: 1, t: 1, u: 1, v: 4, w: 8,
  x: 8, y: 4, z: 10,
};

const route = useRoute();
const router = useRouter();
const code = String(route.params.code ?? '').toUpperCase();

type ToastTone = 'ok' | 'ko' | 'info';
interface Toast { id: number; text: string; tone: ToastTone }
interface PendingTile { rackIndex: number; row: number; col: number; letter: string; blank: boolean }

const state = ref<ScrabbleState | null>(null);
const you = ref('');
const youManage = ref(false);
const starting = ref(false);
const submitting = ref(false);
const copied = ref(false);
const socketStatus = ref<SocketStatus>('connecting');
const attempt = ref(0);
const now = ref(Date.now());

const rack = ref<ScrabbleTile[]>([]);
const pending = ref<PendingTile[]>([]);
const selectedRackIndex = ref<number | null>(null);
const blankTarget = ref<{ rackIndex: number; row: number; col: number } | null>(null);
const activeQuestion = ref<ScrabbleQuestion | null>(null);
const questionResult = ref<{ correct: boolean; correctIndex: number; correctOption?: string; explanation?: string; concept?: string; timeout?: boolean } | null>(null);
const answerBusy = ref(false);
const review = ref<ReviewItem[]>([]);
const finalStats = ref<ScrabbleFinalStats | null>(null);
const toasts = ref<Toast[]>([]);

let socket: GameSocket | null = null;
let ticker: number | null = null;
let toastId = 0;
const toastTimers = new Map<number, number>();

const playablePlayers = computed(() => state.value?.players.filter((p) => p.role === 'player') ?? []);
const me = computed(() => state.value?.players.find((p) => p.id === you.value) ?? null);
const currentPlayer = computed(() => state.value?.players[state.value?.turnIndex ?? 0] ?? null);
const isMyTurn = computed(
  () => !!me.value && currentPlayer.value?.id === me.value.id && state.value?.status === 'playing',
);
const isFormative = computed(() => state.value?.gradingMode === 'formative');
const isVictory = computed(() => !!you.value && state.value?.winnerId === you.value);
const winnerName = computed(() => {
  const id = state.value?.winnerId;
  return id ? state.value?.players.find((p) => p.id === id)?.nickname ?? '' : '';
});
const rankedPlayers = computed(() =>
  [...playablePlayers.value].sort((a, b) => {
    if (b.percent !== a.percent) return b.percent - a.percent;
    if (b.correctCount !== a.correctCount) return b.correctCount - a.correctCount;
    return a.seat - b.seat;
  }),
);

const turnLeft = computed(() => {
  const deadline = state.value?.turnDeadline;
  if (!deadline || state.value?.status !== 'playing') return null;
  return Math.max(0, Math.ceil((deadline - now.value) / 1000));
});
const answerLeft = computed(() => {
  const deadline = activeQuestion.value?.deadline ?? state.value?.questionDeadline;
  if (!deadline) return null;
  return Math.max(0, Math.ceil((deadline - now.value) / 1000));
});

const statusText = computed(() => {
  switch (state.value?.status) {
    case 'lobby': return 'Esperando para comenzar';
    case 'playing': return 'Partida en curso';
    case 'question': return 'Ronda de preguntas';
    case 'finished': return 'Partida terminada';
    default: return '';
  }
});

const questionFromLabel = computed(() => {
  const q = activeQuestion.value;
  if (!q) return '';
  const words = q.words?.filter(Boolean) ?? [];
  const source = state.value?.questionSource;
  const who = source ? playerName(source) : '';
  const prefix = who && who !== 'Alguien' ? `${who} formó` : 'Se formó';
  const wordPart = words.length ? ` «${words.join(', ').toUpperCase()}»` : '';
  return `${prefix}${wordPart} y gana ${q.wordScore}%.`;
});

const connectionBanner = computed(() => {
  switch (socketStatus.value) {
    case 'connecting': return 'Conectando…';
    case 'reconnecting': return `Reconectando… (intento ${attempt.value})`;
    case 'error': return 'Sin conexión con la sala. Recarga la página.';
    case 'closed': return 'La sala se cerró.';
    default: return '';
  }
});

onMounted(() => {
  socket = new GameSocket(code, { onMessage: handleMessage, onStatus: handleStatus });
  socket.connect();
  ticker = window.setInterval(() => (now.value = Date.now()), 1000);
});

onBeforeUnmount(() => {
  socket?.close();
  if (ticker !== null) window.clearInterval(ticker);
  for (const timer of toastTimers.values()) window.clearTimeout(timer);
  toastTimers.clear();
});

function handleStatus(status: SocketStatus, tries: number): void {
  socketStatus.value = status;
  attempt.value = tries;
}

function handleMessage(message: GameMessage): void {
  switch (message.type) {
    case 'state_snapshot': {
      you.value = message.you ?? '';
      youManage.value = message.youManage === true;
      submitting.value = false;
      if (message.state) state.value = message.state as unknown as ScrabbleState;
      if (Array.isArray(message.rack)) rack.value = message.rack;
      const q = message.question;
      if (q && typeof q === 'object') {
        activeQuestion.value = q as unknown as ScrabbleQuestion;
        if (activeQuestion.value.answered) answerBusy.value = true;
      } else {
        activeQuestion.value = null;
      }
      if (Array.isArray(message.review)) review.value = message.review;
      break;
    }
    case 'room_state':
      if (message.state) state.value = message.state as unknown as ScrabbleState;
      break;
    case 'turn_started':
      pending.value = [];
      selectedRackIndex.value = null;
      submitting.value = false;
      if (state.value) {
        const index = state.value.players.findIndex((p) => p.id === message.dni);
        state.value = {
          ...state.value,
          status: 'playing',
          turnIndex: index >= 0 ? index : state.value.turnIndex,
          turnDeadline: typeof message.deadline === 'number' ? message.deadline : state.value.turnDeadline,
        };
      }
      break;
    case 'word_played':
      pending.value = [];
      selectedRackIndex.value = null;
      submitting.value = false;
      if (state.value && Array.isArray(message.board)) {
        state.value = {
          ...state.value,
          board: message.board as ScrabbleBoard,
          bagCount: typeof message.bagCount === 'number' ? message.bagCount : state.value.bagCount,
        };
      }
      if (Array.isArray(message.words) && message.words.length) {
        const who = message.dni === you.value ? 'Formaste' : `${playerName(message.dni)} formó`;
        pushToast(`${who} «${message.words.join(', ').toUpperCase()}» (+${message.score ?? 0}%)`, message.dni === you.value ? 'ok' : 'info');
      }
      break;
    case 'rack_update':
      if (Array.isArray(message.rack)) rack.value = message.rack;
      break;
    case 'pass_applied':
      submitting.value = false;
      if (message.dni === you.value) pushToast('Pasaste el turno.', 'info');
      break;
    case 'question_phase_started':
      submitting.value = false;
      if (state.value) {
        state.value = { ...state.value, status: 'question', questionActive: true };
      }
      break;
    case 'question':
      activeQuestion.value = {
        id: String(message.id ?? ''),
        question: String(message.question ?? ''),
        options: message.options ?? [],
        difficulty: (message.difficulty ?? 'easy') as Difficulty,
        wordScore: Number(message.wordScore ?? 0),
        words: Array.isArray(message.words) ? message.words : [],
        deadline: typeof message.deadline === 'number' ? message.deadline : null,
      };
      questionResult.value = null;
      answerBusy.value = false;
      break;
    case 'question_result':
      questionResult.value = {
        correct: message.correct === true,
        correctIndex: Number(message.correctIndex ?? 0),
        correctOption: typeof message.correctOption === 'string' ? message.correctOption : '',
        explanation: typeof message.explanation === 'string' ? message.explanation : '',
        concept: typeof message.concept === 'string' ? message.concept : '',
        timeout: message.timeout === true,
      };
      answerBusy.value = false;
      break;
    case 'question_phase_end':
      activeQuestion.value = null;
      questionResult.value = null;
      answerBusy.value = false;
      if (state.value) state.value = { ...state.value, status: 'playing', questionActive: false };
      break;
    case 'game_over':
      activeQuestion.value = null;
      questionResult.value = null;
      pending.value = [];
      if (Array.isArray(message.review)) review.value = message.review;
      finalStats.value = (message.stats as ScrabbleFinalStats | null) ?? null;
      if (state.value) {
        state.value = { ...state.value, status: 'finished', winnerId: message.winner ?? null };
      }
      break;
    case 'error':
      submitting.value = false;
      pushToast(errorText(message.code as string | undefined), 'ko');
      break;
    case 'pong':
      return;
  }
}

function errorText(code?: string): string {
  switch (code) {
    case 'not_your_turn': return 'No es tu turno.';
    case 'not_playing': return 'La partida no está en curso.';
    case 'no_tiles': return 'Coloca al menos una ficha.';
    case 'too_many_tiles': return 'No puedes colocar tantas fichas.';
    case 'out_of_bounds': return 'Esa casilla está fuera del tablero.';
    case 'duplicate_cell': return 'Hay dos fichas en la misma casilla.';
    case 'cell_occupied': return 'Esa casilla ya está ocupada.';
    case 'bad_rack_index': return 'Ficha no válida.';
    case 'duplicate_tile': return 'Usaste la misma ficha dos veces.';
    case 'bad_blank_letter': return 'Elige una letra válida para el comodín.';
    case 'not_single_line': return 'Las fichas deben ir en una sola línea.';
    case 'word_gap': return 'No puede haber huecos entre las fichas.';
    case 'must_use_center': return 'La primera palabra debe pasar por el centro.';
    case 'must_connect': return 'La palabra debe tocar fichas ya colocadas.';
    case 'too_short': return 'La palabra es demasiado corta.';
    case 'word_too_long': return 'La palabra es demasiado larga.';
    case 'invalid_word': return 'Esa palabra no está en el diccionario.';
    case 'dictionary_unavailable': return 'El diccionario no está disponible ahora.';
    case 'not_question_phase': return 'No es momento de responder.';
    case 'not_your_question': return 'Esa pregunta no es tuya.';
    case 'already_answered': return 'Ya respondiste esta pregunta.';
    case 'turn_timeout': return 'Se agotó el tiempo del turno.';
    case 'question_timeout': return 'Se agotó el tiempo para responder.';
    case 'no_questions': return 'No hay preguntas disponibles; se continúa sin preguntas.';
    case 'room_cancelled': return 'El docente canceló la sala.';
    default: return 'Ocurrió un error en la sala.';
  }
}

/* ─────────────── tablero y atril ─────────────── */

function pendingAt(row: number, col: number): PendingTile | null {
  return pending.value.find((p) => p.row === row && p.col === col) ?? null;
}

function isRackUsed(index: number): boolean {
  return pending.value.some((p) => p.rackIndex === index);
}

function tileValueAt(row: number, col: number): number {
  const tile = pendingAt(row, col);
  if (!tile) return 0;
  return tile.blank ? 0 : LETTER_VALUES[tile.letter] ?? 0;
}

function canPlaceAt(row: number, col: number): boolean {
  if (!isMyTurn.value || !state.value) return false;
  if (pendingAt(row, col)) return true;
  if (state.value.board[row]?.[col]) return false;
  return selectedRackIndex.value !== null;
}

function selectRack(index: number): void {
  if (!isMyTurn.value || isRackUsed(index)) return;
  selectedRackIndex.value = selectedRackIndex.value === index ? null : index;
}

function onCellClick(row: number, col: number): void {
  const existing = pendingAt(row, col);
  if (existing) {
    pending.value = pending.value.filter((p) => !(p.row === row && p.col === col));
    return;
  }
  if (!isMyTurn.value || !state.value) return;
  if (state.value.board[row]?.[col]) return;
  if (selectedRackIndex.value === null) {
    pushToast('Elige primero una ficha de tu atril.', 'info');
    return;
  }
  const index = selectedRackIndex.value;
  const tile = rack.value[index];
  if (!tile) return;
  if (tile.blank) {
    blankTarget.value = { rackIndex: index, row, col };
    return;
  }
  pending.value = [...pending.value, { rackIndex: index, row, col, letter: tile.letter, blank: false }];
  selectedRackIndex.value = null;
}

function chooseBlankLetter(letter: string): void {
  const target = blankTarget.value;
  blankTarget.value = null;
  if (!target) return;
  pending.value = [...pending.value, { rackIndex: target.rackIndex, row: target.row, col: target.col, letter, blank: true }];
  selectedRackIndex.value = null;
}

function clearPending(): void {
  pending.value = [];
  selectedRackIndex.value = null;
}

function submitPlay(): void {
  if (!isMyTurn.value || pending.value.length === 0 || submitting.value) return;
  submitting.value = true;
  const placements = pending.value.map((p) => ({
    rackIndex: p.rackIndex,
    row: p.row,
    col: p.col,
    letter: p.blank ? p.letter : undefined,
  }));
  const sent = socket?.send({ type: 'play_word', placements });
  if (!sent) {
    submitting.value = false;
    pushToast('Sin conexión con la sala.', 'ko');
  }
}

function pass(): void {
  if (!isMyTurn.value || submitting.value) return;
  submitting.value = true;
  if (!socket?.send({ type: 'pass' })) {
    submitting.value = false;
    pushToast('Sin conexión con la sala.', 'ko');
  }
}

function answer(choice: number): void {
  const question = activeQuestion.value;
  if (!question || answerBusy.value || questionResult.value) return;
  answerBusy.value = true;
  socket?.send({ type: 'answer', id: question.id, choice });
}

function toggleReady(): void {
  socket?.send({ type: 'ready' });
}

async function startGame(): Promise<void> {
  if (starting.value) return;
  starting.value = true;
  try {
    const res = await api.post<{ error?: string }>(`/api/game/rooms/${code}/start`, {});
    if (!res.ok) pushToast(res.data.error ?? 'No se pudo iniciar la partida.', 'ko');
  } finally {
    starting.value = false;
  }
}

function leaveRoom(): void {
  const assignmentId = typeof route.query.assignment_id === 'string' ? route.query.assignment_id : '';
  void router.replace({
    path: '/game',
    query: {
      ...(assignmentId ? { assignment_id: assignmentId } : {}),
      game_type: 'scrabble',
    },
  });
}

async function copyCode(): Promise<void> {
  try {
    await navigator.clipboard.writeText(code);
    copied.value = true;
    window.setTimeout(() => (copied.value = false), 1500);
  } catch {
    // Portapapeles no disponible.
  }
}

function pushToast(text: string, tone: ToastTone): void {
  const id = ++toastId;
  toasts.value = [...toasts.value, { id, text, tone }];
  const timer = window.setTimeout(() => {
    toasts.value = toasts.value.filter((t) => t.id !== id);
    toastTimers.delete(id);
  }, 3200);
  toastTimers.set(id, timer);
}

function playerName(id?: string | null): string {
  if (!id) return 'Alguien';
  return state.value?.players.find((p) => p.id === id)?.nickname ?? 'Alguien';
}

function cellLabel(row: number, col: number, cell: { letter: string } | null): string {
  const pendingTile = pendingAt(row, col);
  if (pendingTile) return `Ficha pendiente ${pendingTile.letter.toUpperCase()} en fila ${row + 1}, columna ${col + 1}`;
  if (cell) return `Ficha ${cell.letter.toUpperCase()} en fila ${row + 1}, columna ${col + 1}`;
  return `Casilla vacía fila ${row + 1}, columna ${col + 1}`;
}

function difficultyLabel(difficulty: Difficulty): string {
  switch (difficulty) {
    case 'hard': return 'Difícil';
    case 'medium': return 'Media';
    default: return 'Fácil';
  }
}

function optionLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

function initials(name: string): string {
  return name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';
}

void BOARD_SIZE;
</script>

<style scoped>
.scrabble-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: var(--text-primary);
  --bad: #b3261e;
}

[data-theme="dark"] .scrabble-page {
  --bad: #ffb4ab;
}

.room-top {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  justify-content: space-between;
  align-items: flex-start;
}

.room-title {
  font-size: 1.5rem;
  font-weight: 700;
}

.code {
  letter-spacing: 0.12em;
  color: var(--accent-color);
}

.top-actions {
  display: flex;
  gap: 8px;
  align-items: center;
}

.badge {
  display: inline-block;
  margin-left: 6px;
  font-size: 0.72rem;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--glass-bg);
  border: 1px solid var(--glass-border);
}

.muted { color: var(--text-secondary); }
.small { font-size: 0.85rem; }

.game-card {
  background: var(--glass-bg);
  border: 1px solid var(--glass-border);
  border-radius: 16px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.game-card h2 { font-size: 1.1rem; font-weight: 600; }

.player-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.player-item { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 10px; background: var(--secondary-container); }
.avatar {
  width: 34px; height: 34px; border-radius: 50%;
  display: grid; place-items: center; font-weight: 700;
  background: var(--accent-gradient); color: #fff; flex: 0 0 auto;
}
.player-name { font-weight: 600; flex: 1; min-width: 0; }
.you-badge {
  margin-left: 6px; font-size: 0.68rem; font-weight: 700;
  padding: 1px 7px; border-radius: 999px;
  background: var(--accent-color); color: #fff;
}
.ready-chip {
  font-size: 0.72rem; font-weight: 600; padding: 2px 8px;
  border-radius: 999px; background: var(--glass-bg); border: 1px solid var(--glass-border);
}
.ready-chip.ready { background: #2e7d32; color: #fff; border-color: transparent; }

.btn-primary, .btn-secondary {
  font: inherit; font-weight: 600; border-radius: 999px;
  padding: 10px 20px; min-height: 44px; cursor: pointer;
  border: 2px solid transparent; transition: filter 0.15s ease;
}
.btn-primary { background: var(--accent-gradient); color: #fff; }
.btn-secondary { background: var(--secondary-container); color: var(--text-primary); }
.btn-primary:hover, .btn-secondary:hover { filter: brightness(1.05); }
.btn-primary:disabled, .btn-secondary:disabled { opacity: 0.55; cursor: not-allowed; }
.link-btn { font: inherit; font-weight: 600; background: none; border: none; padding: 6px; color: var(--accent-color); cursor: pointer; text-decoration: underline; }
.link-btn.danger { color: var(--bad, #b3261e); }

/* ── partida ── */
.board-card { gap: 14px; }

.players-strip {
  display: flex; flex-wrap: wrap; gap: 8px;
}
.player-chip {
  display: flex; flex-direction: column; gap: 2px;
  padding: 8px 12px; border-radius: 12px;
  background: var(--secondary-container); border: 2px solid transparent; min-width: 120px;
}
.player-chip.active { border-color: var(--accent-color); box-shadow: 0 0 0 3px rgba(103, 80, 164, 0.18); }
.player-chip.me { background: var(--glass-bg); }
.player-chip-name { font-weight: 600; font-size: 0.9rem; }
.player-chip-pct { font-weight: 700; color: var(--accent-color); font-size: 1.05rem; }
.player-chip-rack { font-size: 0.72rem; color: var(--text-secondary); }

.board-wrap {
  overflow: auto; padding: 6px; border-radius: 14px;
  background: #0b0b0b; border: 1px solid var(--glass-border);
  -webkit-overflow-scrolling: touch;
}
.scrabble-board {
  --cell: clamp(22px, 4.6vw, 38px);
  display: grid;
  grid-template-columns: repeat(15, var(--cell));
  grid-template-rows: repeat(15, var(--cell));
  gap: 2px;
  margin: 0 auto;
  width: max-content;
}
.cell {
  position: relative;
  width: var(--cell);
  height: var(--cell);
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 4px;
  background: #2f4f3a;
  color: #fff;
  cursor: default;
  display: grid;
  place-items: center;
  font-size: calc(var(--cell) * 0.44);
  font-weight: 700;
}
.cell.center { background: #40634c; }
.cell.clickable { cursor: pointer; box-shadow: inset 0 0 0 2px rgba(255, 255, 255, 0.35); }
.cell.pending { background: #b98a2f; }
.center-star { font-size: calc(var(--cell) * 0.5); color: rgba(255, 255, 255, 0.65); }

.tile {
  position: relative;
  width: 100%; height: 100%;
  border-radius: 4px;
  background: #e9d8a6; color: #2b2200;
  display: grid; place-items: center;
  box-shadow: inset 0 -2px 0 rgba(0, 0, 0, 0.18);
}
.pending-tile { background: #ffe9a8; outline: 2px dashed #7a5b00; }
.tile.blank { background: #d9c9f5; }
.tile-letter { line-height: 1; }
.tile-value {
  position: absolute; right: 1px; bottom: 0;
  font-size: calc(var(--cell) * 0.26); font-weight: 700; opacity: 0.75;
}

.rack-block { display: flex; flex-direction: column; gap: 10px; }
.rack-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.turn-text { font-weight: 700; color: var(--accent-color); }
.turn-timer { margin-left: auto; font-weight: 700; padding: 2px 10px; border-radius: 999px; background: var(--secondary-container); }

.rack { display: flex; gap: 6px; flex-wrap: wrap; }
.rack-tile {
  width: 46px; height: 52px;
  border-radius: 8px; border: 2px solid #b89f5e;
  background: #e9d8a6; color: #2b2200;
  display: grid; place-items: center; position: relative;
  font-size: 1.25rem; font-weight: 700; cursor: pointer;
  transition: transform 0.12s ease, border-color 0.12s ease;
}
.rack-tile:hover:not(:disabled) { transform: translateY(-3px); }
.rack-tile.selected { border-color: var(--accent-color); box-shadow: 0 0 0 3px rgba(103, 80, 164, 0.35); transform: translateY(-5px); }
.rack-tile.used { opacity: 0.35; }
.rack-tile.blank { background: #d9c9f5; border-color: #8a72c0; }
.rack-tile .tile-value { right: 4px; bottom: 2px; font-size: 0.7rem; }

.rack-actions { display: flex; gap: 10px; flex-wrap: wrap; }

/* ── pregunta ── */
.question-overlay {
  position: fixed; inset: 0; z-index: 60;
  display: grid; place-items: center;
  padding: 20px; background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(4px);
}
.question-card {
  width: min(560px, 100%);
  background: var(--surface, #fff);
  color: var(--text-primary);
  border-radius: 18px; padding: 20px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
  display: flex; flex-direction: column; gap: 14px;
}
.question-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.q-badge { font-size: 0.72rem; font-weight: 700; padding: 3px 10px; border-radius: 999px; background: var(--secondary-container); }
.q-badge.easy { background: #c8e6c9; color: #1b5e20; }
.q-badge.medium { background: #ffe0b2; color: #7a4b00; }
.q-badge.hard { background: #ffcdd2; color: #8e1b1b; }
.points-hint { font-size: 0.78rem; font-weight: 700; color: var(--accent-color); }
.timer { margin-left: auto; font-weight: 700; }
.question-from { font-size: 0.85rem; color: var(--text-secondary); }
.question-text { font-size: 1.15rem; font-weight: 700; line-height: 1.35; }
.options { display: flex; flex-direction: column; gap: 8px; }
.option-btn {
  display: flex; align-items: center; gap: 12px;
  font: inherit; text-align: left; cursor: pointer;
  padding: 12px 14px; border-radius: 12px;
  border: 2px solid var(--glass-border); background: var(--secondary-container); color: inherit;
  min-height: 48px;
}
.option-btn:hover:not(:disabled) { border-color: var(--accent-color); }
.option-btn:disabled { opacity: 0.7; cursor: not-allowed; }
.option-letter {
  width: 28px; height: 28px; flex: 0 0 auto; border-radius: 50%;
  display: grid; place-items: center; font-weight: 700;
  background: var(--accent-color); color: #fff;
}
.question-feedback { border-radius: 12px; padding: 12px; font-size: 0.9rem; }
.question-feedback.ok { background: #e8f5e9; color: #1b5e20; }
.question-feedback.bad { background: #fdecea; color: #8e1b1b; }
.explanation { margin-top: 6px; }

.blank-letters { display: flex; flex-wrap: wrap; gap: 6px; }
.blank-letter {
  width: 40px; height: 40px; border-radius: 8px;
  border: 2px solid #8a72c0; background: #d9c9f5; color: #2b2200;
  font: inherit; font-weight: 700; cursor: pointer;
}
.blank-letter:hover { filter: brightness(1.05); }

/* ── resultados ── */
.results-overlay {
  position: fixed; inset: 0; z-index: 70; overflow: auto;
  display: grid; place-items: start center;
  padding: 24px 16px; background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(4px);
}
.results-card {
  width: min(620px, 100%);
  background: var(--surface, #fff); color: var(--text-primary);
  border-radius: 20px; padding: 22px;
  display: flex; flex-direction: column; gap: 18px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
}
.results-hero { text-align: center; }
.results-emoji { font-size: 2.4rem; }
.results-title { font-size: 1.5rem; font-weight: 800; }
.results-subtitle { color: var(--text-secondary); margin-top: 4px; }
.results-score { display: flex; gap: 18px; align-items: center; justify-content: center; flex-wrap: wrap; }
.score-ring {
  width: 110px; height: 110px; border-radius: 50%;
  display: grid; place-items: center; text-align: center;
  background: conic-gradient(var(--accent-color) 0 70%, var(--secondary-container) 0);
}
.score-ring > * { grid-area: 1 / 1; }
.score-value { font-size: 1.5rem; font-weight: 800; }
.score-label { font-size: 0.72rem; color: var(--text-secondary); margin-top: 34px; }
.score-detail { display: flex; flex-direction: column; gap: 4px; }
.results-ranking h3, .results-review h3 { font-weight: 700; margin-bottom: 6px; }
.ranking-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.ranking-row { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 10px; background: var(--secondary-container); }
.ranking-row.me { outline: 2px solid var(--accent-color); }
.ranking-pos { width: 24px; font-weight: 800; text-align: center; }
.ranking-name { flex: 1; font-weight: 600; }
.ranking-pct { font-weight: 700; color: var(--accent-color); }
.results-review { display: flex; flex-direction: column; gap: 10px; }
.review-item { padding: 10px; border-radius: 10px; background: var(--secondary-container); }
.review-question { font-weight: 600; margin-bottom: 4px; }
.results-btn { align-self: center; }

/* ── toasts ── */
.floating-toasts {
  position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%);
  z-index: 80; display: flex; flex-direction: column; gap: 8px; align-items: center;
  pointer-events: none;
}
.floating-toast {
  pointer-events: auto; max-width: min(440px, 90vw);
  padding: 10px 16px; border-radius: 999px;
  font-size: 0.85rem; font-weight: 600;
  background: rgba(20, 20, 20, 0.9); color: #fff;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
}
.floating-toast.ok { background: #2e7d32; }
.floating-toast.ko { background: #b3261e; }
.floating-toast.info { background: #37474f; }

@media (max-width: 560px) {
  .rack-actions > * { flex: 1 1 auto; }
  .player-chip { min-width: 100px; }
}
</style>
