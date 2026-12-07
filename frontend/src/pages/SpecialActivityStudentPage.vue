<template>
  <header class="header">
    <MenuToggle />
    <div class="header-title">Actividad Especial</div>
  </header>

  <main class="courses-container">
    <div v-if="state === 'loading'" class="empty-state">
      <span class="empty-state-icon">⏳</span>
      <h3>Entrando a la actividad…</h3>
    </div>

    <div v-else-if="state === 'error'" class="empty-state">
      <span class="empty-state-icon">⚠️</span>
      <h3>No se pudo entrar</h3>
      <p>{{ error }}</p>
      <button class="btn-primary" @click="load">Reintentar</button>
    </div>

    <template v-else-if="data">
      <section class="sp-shell">
        <header class="sp-head">
          <div>
            <p class="sp-kicker">Actividad especial en curso</p>
            <h1 class="sp-title">{{ data.activity.title }}</h1>
            <p class="sp-subtitle">
              {{ data.activity.mode === 'group' ? 'Grupal' : 'Individual' }}
              · {{ data.activity.question_count }} preguntas
              · {{ data.activity.is_graded ? `${data.activity.points} pts` : 'Práctica formativa' }}
            </p>
          </div>
          <span class="sp-status" :class="`is-${data.activity.status}`">{{ statusLabel }}</span>
        </header>

        <!-- LOBBY / SALA DE JUEGOS -->
        <template v-if="data.activity.status === 'open'">
          <div class="sp-lobby">
            <h2 class="sp-section-title">Sala de juegos</h2>
            <p class="sp-section-sub">
              {{ data.activity.mode === 'group'
                ? 'Únete a una sala existente o crea tu propio grupo.'
                : 'Ya estás dentro. Espera a que el profesor inicie la actividad.' }}
            </p>

            <div v-if="!data.me && data.activity.mode === 'group'" class="sp-lobby-actions">
              <button v-if="data.activity.allow_groups" class="btn-primary" @click="openCreateTeam">
                ➕ Crear grupo
              </button>
              <button class="btn-secondary" @click="actJoin">🔄 Actualizar salas</button>
            </div>

            <div v-if="!data.me && data.activity.mode === 'group'" class="sp-teams-grid">
              <article v-for="team in data.teams" :key="team.id" class="sp-team-card">
                <h3>{{ team.name }}</h3>
                <p class="sp-team-meta">{{ team.member_count }} / {{ team.max_students || '∞' }} estudiantes</p>
                <p class="sp-team-names">{{ team.members.map((m) => m.name).join(', ') }}</p>
                <button class="btn-primary sp-team-join" :disabled="busy" @click="joinTeam(team.id)">Unirme</button>
              </article>
              <p v-if="!data.teams.length" class="sp-empty">Aún no hay grupos creados. ¡Crea el primero!</p>
            </div>

            <div v-else class="sp-waiting">
              <div class="sp-waiting-icon">🎮</div>
              <h3>¡Estás dentro!</h3>
              <p v-if="myTeam">Sala: <strong>{{ myTeam.name }}</strong></p>
              <p>Espera a que el profesor inicie la actividad.</p>
              <p class="sp-joined-count">{{ data.teams.length }} {{ data.activity.mode === 'group' ? 'grupos' : 'estudiantes' }} listos</p>
            </div>
          </div>
        </template>

        <!-- PREGUNTA EN VIVO -->
        <template v-else-if="data.activity.status === 'running' && data.question">
          <div class="sp-progress">
            <div class="sp-progress-track">
              <div class="sp-progress-fill" :style="{ width: progressPercent + '%' }"></div>
            </div>
          <div class="sp-progress-meta">
            <span>Pregunta {{ data.question.index + 1 }} de {{ data.activity.question_count }}</span>
            <span v-if="countdownLabel" class="sp-countdown" :class="{ 'is-over': timeExpired }">{{ countdownLabel }}</span>
            <span>{{ data.answered_count }} / {{ data.teams.length }} respondieron</span>
          </div>
          </div>

          <div class="sp-question">
            <p class="sp-question-label">Pregunta</p>
            <h2 class="sp-question-text">{{ data.question.question }}</h2>
          </div>

          <div class="sp-options">
            <button
              v-for="(option, i) in data.question.options"
              :key="i"
              type="button"
              class="sp-option"
              :class="optionClasses(i)"
              :disabled="!canAnswer || data.me?.answered || busy || timeExpired"
              @click="selectOption(i)"
            >
              <span class="sp-option-letter">{{ optionLetter(i) }}</span>
              <span class="sp-option-text">{{ option }}</span>
              <span v-if="data.activity.revealed && i === data.question.answer" class="sp-option-tag">Correcta</span>
              <span v-else-if="data.activity.revealed && data.me?.choice === i" class="sp-option-tag wrong">Tu respuesta</span>
            </button>
          </div>

          <p v-if="data.activity.revealed && data.question.explanation" class="sp-explanation">
            <strong>¿Por qué?</strong> {{ data.question.explanation }}
          </p>

          <div v-if="data.me?.answered && !data.activity.revealed" class="sp-waiting-box">
            ✅ Respuesta registrada. Espera a que el profesor revele la respuesta correcta.
          </div>
          <div v-else-if="timeExpired" class="sp-waiting-box">
            ⏱ Se acabó el tiempo para responder esta pregunta.
          </div>
          <div v-else-if="!canAnswer" class="sp-waiting-box">
            {{ data.activity.mode === 'group' ? 'El líder de tu grupo es quien responde.' : 'Esperando tu turno…' }}
          </div>
          <div v-else-if="!data.me?.answered" class="sp-waiting-box">
            Selecciona una respuesta y confírmala.
          </div>
        </template>

        <!-- FINALIZADA -->
        <div v-else-if="data.activity.status === 'finished'" class="sp-waiting">
          <div class="sp-waiting-icon">🏁</div>
          <h3>Actividad finalizada</h3>
          <p v-if="data.activity.is_graded">Tu nota fue integrada a la tarea.</p>
          <p v-else>Esta actividad fue formativa.</p>
          <a class="btn-primary" :href="taskLink">Volver a la tarea</a>
        </div>
      </section>
    </template>
  </main>

  <!-- MODAL: crear grupo -->
  <div v-if="createOpen" class="sp-modal" @click.self="createOpen = false">
    <div class="sp-modal-card">
      <button class="sp-modal-close" type="button" @click="createOpen = false">&times;</button>
      <h2>Crear grupo</h2>
      <p class="sp-modal-sub">Serás el líder y podrás responder por el grupo.</p>
      <label class="sp-label">Nombre del grupo</label>
      <input v-model="teamName" class="sp-input" type="text" maxlength="60" placeholder="Ej: Los Tigres">
      <label class="sp-label">Integrantes ({{ selectedStudents.length }}{{ maxStudents ? ` / ${maxStudents}` : '' }})</label>
      <input v-model="studentSearch" class="sp-input" type="search" placeholder="Buscar por cédula, nombre o apellido…">
      <div class="sp-student-list">
        <label v-for="s in filteredStudents" :key="s.dni" class="sp-student">
          <input
            type="checkbox"
            :value="s.dni"
            :checked="selectedStudents.includes(s.dni)"
            :disabled="s.joined && s.dni !== myDni"
            @change="toggleStudent(s.dni, s.joined)"
          >
          <span class="sp-student-name">{{ s.name }}</span>
          <span class="sp-student-dni">{{ s.dni }}</span>
          <span v-if="s.joined" class="sp-student-tag">Ya en un grupo</span>
        </label>
        <p v-if="!filteredStudents.length" class="sp-empty">Sin resultados.</p>
      </div>
      <p v-if="createError" class="sp-error">{{ createError }}</p>
      <div class="sp-modal-actions">
        <button class="btn-secondary" type="button" @click="createOpen = false">Cancelar</button>
        <button class="btn-primary" type="button" :disabled="busy" @click="createTeam">Crear grupo</button>
      </div>
    </div>
  </div>

  <!-- MODAL: confirmar respuesta -->
  <div v-if="pendingChoice !== null" class="sp-modal" @click.self="pendingChoice = null">
    <div class="sp-modal-card sp-confirm">
      <h2>Confirmar respuesta</h2>
      <p class="sp-confirm-text">Respuesta definitiva:</p>
      <p class="sp-confirm-answer">{{ pendingChoiceText }}</p>
      <p class="sp-modal-sub">No podrás cambiarla después de confirmar.</p>
      <div class="sp-modal-actions">
        <button class="btn-secondary" type="button" @click="pendingChoice = null">No</button>
        <button class="btn-primary" type="button" :disabled="busy" @click="confirmAnswer">Sí, confirmar</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import MenuToggle from '@/components/MenuToggle.vue';
import { currentUser } from '@/lib/session';
import { api, errorMessage } from '@/lib/api';

interface ActivityInfo {
  id: string;
  assignment_id: string;
  title: string;
  mode: 'individual' | 'group';
  max_students: number;
  allow_groups: boolean;
  points: number;
  is_graded: boolean;
  question_count: number;
  time_per_question: number;
  status: 'open' | 'running' | 'finished';
  current_index: number;
  revealed: boolean;
}

interface QuestionInfo {
  index: number;
  question: string;
  options: string[];
  answer: number | null;
  explanation: string;
}

interface TeamInfo {
  id: string;
  name: string;
  max_students: number;
  member_count: number;
  members: { name: string }[];
}

interface MeInfo {
  team_id: string | null;
  is_leader: boolean;
  answered: boolean;
  choice: number | null;
}

interface StateResponse {
  activity: ActivityInfo;
  question: QuestionInfo | null;
  question_deadline: number | null;
  teams: TeamInfo[];
  answered_count: number;
  all_answered: boolean;
  me: MeInfo | null;
  manager: boolean;
  error?: string;
}

interface SectionStudent {
  dni: string;
  name: string;
  joined: boolean;
}

const route = useRoute();
const activityId = computed(() => String(route.params.id ?? ''));
const myDni = computed(() => String(currentUser.value?.dni ?? '').toUpperCase());
const data = ref<StateResponse | null>(null);
const state = ref<'loading' | 'ready' | 'error'>('loading');
const error = ref('');
const busy = ref(false);
let timer: ReturnType<typeof setInterval> | null = null;

const createOpen = ref(false);
const teamName = ref('');
const studentSearch = ref('');
const students = ref<SectionStudent[]>([]);
const selectedStudents = ref<string[]>([]);
const createError = ref('');
const pendingChoice = ref<number | null>(null);
const nowMs = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | null = null;

const statusLabel = computed(() => {
  const status = data.value?.activity.status;
  return status === 'open' ? 'Sala de espera' : status === 'running' ? 'En vivo' : 'Finalizada';
});
const myTeam = computed(() => {
  const teamId = data.value?.me?.team_id;
  return teamId ? data.value?.teams.find((t) => t.id === teamId) ?? null : null;
});
const remainingSeconds = computed(() => {
  const deadline = data.value?.question_deadline ?? null;
  if (!deadline) return null;
  return Math.max(0, Math.ceil(deadline - nowMs.value / 1000));
});
const timeExpired = computed(() => remainingSeconds.value === 0);
const countdownLabel = computed(() => {
  const value = remainingSeconds.value;
  if (value === null) return '';
  return value === 0 ? '⏱ Tiempo agotado' : `⏱ ${value}s`;
});
const canAnswer = computed(() => {
  const me = data.value?.me;
  if (!me) return false;
  if (data.value?.activity.mode === 'group' && !me.is_leader) return false;
  return true;
});
const maxStudents = computed(() => Number(data.value?.activity.max_students) || 0);
const progressPercent = computed(() => {
  const current = data.value;
  if (!current) return 0;
  return Math.min(100, Math.round(((current.question?.index ?? 0) / Math.max(1, current.activity.question_count)) * 100));
});
const taskLink = computed(() => `/classroom_details?id=${encodeURIComponent(data.value?.activity.assignment_id ?? '')}`);
const pendingChoiceText = computed(() => {
  if (pendingChoice.value === null) return '';
  return data.value?.question?.options[pendingChoice.value] ?? '';
});
const filteredStudents = computed(() => {
  const q = studentSearch.value.trim().toLowerCase();
  return students.value.filter((s) => {
    if (!q) return true;
    return s.name.toLowerCase().includes(q) || s.dni.toLowerCase().includes(q);
  });
});

function optionLetter(index: number) {
  return String.fromCharCode(65 + index);
}

function optionClasses(index: number) {
  if (!data.value?.activity.revealed || !data.value.question) {
    return { selected: data.value?.me?.choice === index };
  }
  return {
    correct: index === data.value.question.answer,
    wrong: data.value.me?.choice === index && index !== data.value.question.answer,
    dim: index !== data.value.question.answer && data.value.me?.choice !== index,
  };
}

async function load() {
  try {
    const { ok, status, data: payload } = await api.get<StateResponse>(
      `/api/special-activities/${encodeURIComponent(activityId.value)}`,
    );
    if (!ok) {
      state.value = 'error';
      error.value = errorMessage(payload, `Error ${status}`);
      return;
    }
    data.value = payload;
    state.value = 'ready';
  } catch (err) {
    state.value = 'error';
    error.value = err instanceof Error ? err.message : String(err);
  }
}

async function actJoin() {
  if (busy.value) return;
  busy.value = true;
  try {
    const { ok, data: payload } = await api.post<{ error?: string; needs_team?: boolean }>(
      `/api/special-activities/${encodeURIComponent(activityId.value)}/join`,
      {},
    );
    if (!ok) error.value = errorMessage(payload, 'No se pudo entrar');
    await load();
  } finally {
    busy.value = false;
  }
}

async function joinTeam(teamId: string) {
  if (busy.value) return;
  busy.value = true;
  try {
    const { ok, status, data: payload } = await api.post<{ error?: string }>(
      `/api/special-activities/${encodeURIComponent(activityId.value)}/join-team`,
      { team_id: teamId },
    );
    if (!ok) error.value = errorMessage(payload, `Error ${status}`);
    await load();
  } finally {
    busy.value = false;
  }
}

async function openCreateTeam() {
  teamName.value = '';
  studentSearch.value = '';
  selectedStudents.value = [];
  createError.value = '';
  createOpen.value = true;
  try {
    const { ok, data: payload } = await api.get<{ students?: SectionStudent[] }>(
      `/api/special-activities/${encodeURIComponent(activityId.value)}/students`,
    );
    if (ok) students.value = payload.students ?? [];
  } catch {
    students.value = [];
  }
}

function toggleStudent(dni: string, joined: boolean) {
  if (joined && dni !== myDni.value) return;
  const index = selectedStudents.value.indexOf(dni);
  if (index >= 0) {
    selectedStudents.value.splice(index, 1);
    return;
  }
  if (maxStudents.value > 0 && selectedStudents.value.length >= maxStudents.value) return;
  selectedStudents.value.push(dni);
}

async function createTeam() {
  if (busy.value) return;
  createError.value = '';
  const members = new Set([myDni.value, ...selectedStudents.value]);
  if (maxStudents.value > 0 && members.size > maxStudents.value) {
    createError.value = `El grupo admite máximo ${maxStudents.value} estudiantes.`;
    return;
  }
  busy.value = true;
  try {
    const { ok, status, data: payload } = await api.post<{ error?: string }>(
      `/api/special-activities/${encodeURIComponent(activityId.value)}/teams`,
      { name: teamName.value, member_dnis: [...members] },
    );
    if (!ok) {
      createError.value = errorMessage(payload, `Error ${status}`);
      return;
    }
    createOpen.value = false;
    await load();
  } finally {
    busy.value = false;
  }
}

function selectOption(index: number) {
  if (!canAnswer.value || data.value?.me?.answered || data.value?.activity.revealed || timeExpired.value) return;
  pendingChoice.value = index;
}

async function confirmAnswer() {
  if (pendingChoice.value === null || busy.value) return;
  if (timeExpired.value) {
    pendingChoice.value = null;
    return;
  }
  const choice = pendingChoice.value;
  pendingChoice.value = null;
  busy.value = true;
  try {
    const { ok, status, data: payload } = await api.post<{ error?: string }>(
      `/api/special-activities/${encodeURIComponent(activityId.value)}/answer`,
      { question_index: data.value?.question?.index ?? 0, choice },
    );
    if (!ok) error.value = errorMessage(payload, `Error ${status}`);
    await load();
  } finally {
    busy.value = false;
  }
}

onMounted(async () => {
  await load();
  if (data.value?.activity.status === 'open' && !data.value.me) {
    await actJoin();
  }
  timer = setInterval(() => {
    if (!busy.value && !createOpen.value && pendingChoice.value === null) void load();
  }, 2000);
  ticker = setInterval(() => {
    nowMs.value = Date.now();
  }, 1000);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
  if (ticker) clearInterval(ticker);
});
</script>

<style scoped>
.sp-shell {
  --sp-ok: #10b981;
  --sp-bad: #ef4444;
  margin: 0 20px 60px;
  padding: 24px;
  border: 1px solid var(--glass-border);
  border-radius: 18px;
  background: var(--glass-bg);
  box-shadow: var(--glass-shadow);
  animation: sp-fade-in 0.4s var(--ease-smooth, ease) both;
}
.sp-head { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
.sp-kicker { font-size: .78rem; text-transform: uppercase; letter-spacing: .08em; color: var(--accent-color); margin-bottom: 4px; }
.sp-title { font-size: clamp(1.3rem, 2.6vw, 2rem); margin: 0 0 4px; color: var(--text-primary); }
.sp-subtitle { color: var(--text-secondary); font-size: .9rem; }
.sp-status {
  align-self: flex-start;
  padding: 6px 12px;
  border-radius: 999px;
  font-size: .8rem;
  font-weight: 700;
  color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 16%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent-color) 30%, transparent);
}
.sp-status.is-running {
  color: color-mix(in srgb, var(--sp-ok) 70%, var(--text-primary));
  background: color-mix(in srgb, var(--sp-ok) 16%, transparent);
  border-color: color-mix(in srgb, var(--sp-ok) 32%, transparent);
}
.sp-section-title { font-size: 1.2rem; margin: 0 0 4px; color: var(--text-primary); }
.sp-section-sub { color: var(--text-secondary); font-size: .9rem; margin-bottom: 16px; }
.sp-lobby { display: flex; flex-direction: column; animation: sp-rise 0.35s var(--ease-smooth, ease) both; }
.sp-lobby-actions { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 16px; }
.sp-teams-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; }
.sp-team-card {
  border: 1px solid var(--glass-border);
  border-radius: 14px;
  padding: 16px;
  background: var(--glass-bg);
  transition: transform 0.18s var(--ease-smooth, ease), border-color 0.18s ease;
  animation: sp-rise 0.35s var(--ease-smooth, ease) both;
}
.sp-team-card:nth-child(1) { animation-delay: 0.03s; }
.sp-team-card:nth-child(2) { animation-delay: 0.06s; }
.sp-team-card:nth-child(3) { animation-delay: 0.09s; }
.sp-team-card:nth-child(4) { animation-delay: 0.12s; }
.sp-team-card:hover { transform: translate3d(0, -2px, 0); border-color: color-mix(in srgb, var(--accent-color) 40%, var(--glass-border)); }
.sp-team-card h3 { margin: 0 0 4px; color: var(--text-primary); }
.sp-team-meta { font-size: .8rem; color: var(--text-secondary); margin-bottom: 6px; }
.sp-team-names { font-size: .8rem; color: var(--text-secondary); min-height: 32px; }
.sp-team-join { width: 100%; margin-top: 8px; }
.sp-waiting { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 8px; padding: 40px 10px; animation: sp-fade-in 0.4s ease both; }
.sp-waiting-icon { font-size: 3rem; animation: sp-float 3.2s ease-in-out infinite; }
.sp-joined-count { color: var(--text-secondary); font-size: .85rem; }
.sp-empty { color: var(--text-secondary); font-size: .88rem; }
.sp-progress-track { height: 10px; border-radius: 999px; background: var(--secondary-container); overflow: hidden; }
.sp-progress-fill { height: 100%; background: var(--accent-gradient); transition: width 0.35s var(--ease-smooth, ease); }
.sp-progress-meta { display: flex; justify-content: space-between; margin: 8px 0 18px; font-size: .85rem; color: var(--text-secondary); flex-wrap: wrap; gap: 6px; }
.sp-countdown { font-weight: 800; color: var(--accent-color); }
.sp-countdown.is-over { color: var(--sp-bad); }
.sp-question { animation: sp-rise 0.35s var(--ease-smooth, ease) both; }
.sp-question-label { font-size: .8rem; text-transform: uppercase; letter-spacing: .08em; color: var(--accent-color); margin-bottom: 8px; }
.sp-question-text { font-size: clamp(1.25rem, 2.8vw, 2rem); line-height: 1.25; margin: 0 0 20px; color: var(--text-primary); }
.sp-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.sp-option {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px;
  border-radius: 14px;
  border: 2px solid var(--glass-border);
  background: var(--glass-bg);
  color: var(--text-primary);
  font-size: 1rem;
  text-align: left;
  cursor: pointer;
  transition: transform 0.18s var(--ease-smooth, ease), border-color 0.18s ease, opacity 0.18s ease;
  animation: sp-rise 0.32s var(--ease-smooth, ease) both;
}
.sp-option:nth-child(1) { animation-delay: 0.03s; }
.sp-option:nth-child(2) { animation-delay: 0.06s; }
.sp-option:nth-child(3) { animation-delay: 0.09s; }
.sp-option:nth-child(4) { animation-delay: 0.12s; }
.sp-option:hover:not(:disabled) { transform: translate3d(0, -2px, 0); border-color: color-mix(in srgb, var(--accent-color) 45%, var(--glass-border)); }
.sp-option.selected { border-color: var(--accent-color); background: color-mix(in srgb, var(--accent-color) 12%, var(--glass-bg)); }
.sp-option.correct { border-color: var(--sp-ok); background: color-mix(in srgb, var(--sp-ok) 16%, var(--glass-bg)); }
.sp-option.wrong { border-color: var(--sp-bad); background: color-mix(in srgb, var(--sp-bad) 14%, var(--glass-bg)); }
.sp-option.dim { opacity: .55; }
.sp-option:disabled { cursor: default; }
.sp-option-letter { width: 32px; height: 32px; flex: 0 0 32px; border-radius: 50%; background: var(--accent-gradient); color: #fff; display: grid; place-items: center; font-weight: 800; }
.sp-option-text { flex: 1; }
.sp-option-tag { font-size: .7rem; font-weight: 800; text-transform: uppercase; color: color-mix(in srgb, var(--sp-ok) 70%, var(--text-primary)); }
.sp-option-tag.wrong { color: color-mix(in srgb, var(--sp-bad) 75%, var(--text-primary)); }
.sp-explanation {
  margin-top: 16px;
  padding: 14px 16px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--accent-color) 10%, var(--glass-bg));
  border: 1px solid color-mix(in srgb, var(--accent-color) 22%, transparent);
  color: var(--text-primary);
  animation: sp-rise 0.3s var(--ease-smooth, ease) both;
}
.sp-waiting-box {
  margin-top: 18px;
  padding: 14px 16px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--accent-color) 9%, var(--glass-bg));
  border: 1px solid color-mix(in srgb, var(--accent-color) 20%, transparent);
  color: var(--text-primary);
  font-size: .92rem;
}
.sp-modal { position: fixed; inset: 0; background: color-mix(in srgb, #000 50%, transparent); display: flex; align-items: center; justify-content: center; padding: 16px; z-index: 3000; animation: sp-fade-in 0.2s ease both; }
.sp-modal-card {
  position: relative;
  width: 100%;
  max-width: 520px;
  max-height: 88vh;
  overflow-y: auto;
  background: var(--glass-bg);
  border-radius: 18px;
  padding: 22px;
  border: 1px solid var(--glass-border);
  box-shadow: var(--glass-shadow);
  animation: sp-modal-in 0.25s var(--ease-smooth, ease) both;
}
.sp-modal-card h2 { margin: 0 0 6px; color: var(--text-primary); }
.sp-modal-sub { color: var(--text-secondary); font-size: .88rem; margin-bottom: 14px; }
.sp-modal-close { position: absolute; top: 10px; right: 14px; background: none; border: none; font-size: 1.6rem; cursor: pointer; color: var(--text-secondary); }
.sp-label { display: block; font-size: .82rem; font-weight: 700; margin: 12px 0 6px; color: var(--text-primary); }
.sp-input { width: 100%; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--glass-border); background: var(--glass-bg); color: var(--text-primary); }
.sp-student-list { margin-top: 10px; max-height: 240px; overflow-y: auto; border: 1px solid var(--glass-border); border-radius: 10px; }
.sp-student { display: flex; align-items: center; gap: 10px; padding: 9px 12px; border-bottom: 1px solid var(--glass-border); font-size: .88rem; }
.sp-student:last-child { border-bottom: none; }
.sp-student-name { flex: 1; color: var(--text-primary); }
.sp-student-dni { color: var(--text-secondary); font-size: .78rem; }
.sp-student-tag { font-size: .68rem; color: var(--accent-color); }
.sp-confirm { text-align: center; }
.sp-confirm-text { color: var(--text-secondary); margin-bottom: 4px; }
.sp-confirm-answer { font-size: 1.35rem; font-weight: 800; color: var(--accent-color); margin-bottom: 10px; }
.sp-modal-actions { display: flex; gap: 10px; justify-content: flex-end; margin-top: 18px; flex-wrap: wrap; }
.sp-error { color: var(--error-color, #dc2626); font-size: .85rem; margin-top: 8px; }
@keyframes sp-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes sp-rise {
  from { opacity: 0; transform: translate3d(0, 12px, 0); }
  to { opacity: 1; transform: translate3d(0, 0, 0); }
}
@keyframes sp-modal-in {
  from { opacity: 0; transform: translate3d(0, 10px, 0) scale(0.98); }
  to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
}
@keyframes sp-float {
  0%, 100% { transform: translate3d(0, 0, 0); }
  50% { transform: translate3d(0, -6px, 0); }
}
@media (max-width: 760px) {
  .sp-shell { margin: 0 10px 40px; padding: 16px; }
  .sp-options { grid-template-columns: 1fr; }
}
:global(.reduce-motion) .sp-shell,
:global(.reduce-motion) .sp-lobby,
:global(.reduce-motion) .sp-team-card,
:global(.reduce-motion) .sp-waiting,
:global(.reduce-motion) .sp-waiting-icon,
:global(.reduce-motion) .sp-question,
:global(.reduce-motion) .sp-option,
:global(.reduce-motion) .sp-explanation,
:global(.reduce-motion) .sp-modal,
:global(.reduce-motion) .sp-modal-card {
  animation: none !important;
}
@media (prefers-reduced-motion: reduce) {
  .sp-shell, .sp-lobby, .sp-team-card, .sp-waiting, .sp-waiting-icon,
  .sp-question, .sp-option, .sp-explanation, .sp-modal, .sp-modal-card {
    animation: none !important;
  }
}
</style>
