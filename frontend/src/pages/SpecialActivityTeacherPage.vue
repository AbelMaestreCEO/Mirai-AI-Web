<template>
  <header class="header">
    <MenuToggle />
    <div class="header-title">Actividad Especial · Docente</div>
  </header>

  <main class="courses-container">
    <div v-if="state === 'loading'" class="empty-state">
      <span class="empty-state-icon">⏳</span>
      <h3>Cargando actividad…</h3>
    </div>

    <div v-else-if="state === 'error'" class="empty-state">
      <span class="empty-state-icon">⚠️</span>
      <h3>No se pudo cargar la actividad</h3>
      <p>{{ error }}</p>
      <button class="btn-primary" @click="load">Reintentar</button>
    </div>

    <template v-else-if="data">
      <section class="sa-shell">
        <header class="sa-head">
          <div>
            <p class="sa-kicker">Actividad en vivo · presencial</p>
            <h1 class="sa-title">{{ data.activity.title }}</h1>
            <p class="sa-subtitle">
              {{ data.activity.mode === 'group' ? 'Grupal' : 'Individual' }}
              · {{ data.activity.question_count }} preguntas
              · {{ data.activity.is_graded ? `${data.activity.points} pts` : 'Sin nota (formativa)' }}
            </p>
          </div>
          <div class="sa-head-actions">
            <span class="sa-status" :class="`is-${data.activity.status}`">{{ statusLabel }}</span>
            <a class="btn-secondary" href="/classroom_admin">Volver al panel</a>
          </div>
        </header>

        <div class="sa-grid">
          <div class="sa-stage">
            <template v-if="data.activity.status === 'open'">
              <div class="sa-wait">
                <div class="sa-wait-icon">🎮</div>
                <h2>Sala de espera</h2>
                <p>Los estudiantes ya pueden entrar y organizarse en grupos. Inicia cuando estén listos.</p>
                <p class="sa-wait-count">{{ data.participants_count }} estudiantes conectados · {{ data.teams.length }} {{ data.activity.mode === 'group' ? 'grupos' : 'estudiantes' }}</p>
                <button class="btn-primary sa-big-btn" :disabled="busy || data.teams.length === 0" @click="act('start')">
                  ▶ Iniciar actividad
                </button>
              </div>
            </template>

            <template v-else-if="data.activity.status === 'running' && data.question">
              <div class="sa-progress">
                <div class="sa-progress-track">
                  <div class="sa-progress-fill" :style="{ width: progressPercent + '%' }"></div>
                </div>
                <div class="sa-progress-meta">
                  <span>Pregunta {{ data.question.index + 1 }} de {{ data.activity.question_count }}</span>
                  <span>{{ data.answered_count }} / {{ data.teams.length }} respondieron</span>
                </div>
              </div>

              <div class="sa-question">
                <p class="sa-question-label">Pregunta</p>
                <h2 class="sa-question-text">{{ data.question.question }}</h2>
              </div>

              <div class="sa-options">
                <div
                  v-for="(option, i) in data.question.options"
                  :key="i"
                  class="sa-option"
                  :class="optionClasses(i)"
                >
                  <span class="sa-option-letter">{{ optionLetter(i) }}</span>
                  <span class="sa-option-text">{{ option }}</span>
                  <span v-if="data.activity.revealed && i === data.question.answer" class="sa-option-tag">Correcta</span>
                </div>
              </div>

              <p v-if="data.activity.revealed && data.question.explanation" class="sa-explanation">
                <strong>¿Por qué?</strong> {{ data.question.explanation }}
              </p>

              <div class="sa-controls">
                <button class="btn-secondary sa-big-btn" :disabled="busy || data.activity.revealed || !data.all_answered" @click="act('reveal')">
                  👁 Revelar respuesta
                </button>
                <button class="btn-primary sa-big-btn" :disabled="busy || !data.all_answered" @click="act('next')">
                  {{ isLastQuestion ? '🏁 Finalizar actividad' : 'Siguiente pregunta →' }}
                </button>
              </div>
              <p v-if="!data.all_answered" class="sa-hint">El botón se habilita cuando todos los estudiantes o grupos hayan respondido.</p>
            </template>

            <template v-else-if="data.activity.status === 'finished'">
              <div class="sa-wait">
                <div class="sa-wait-icon">🏁</div>
                <h2>Actividad finalizada</h2>
                <p v-if="data.activity.is_graded">Las notas se integraron a la tarea enlazada.</p>
                <p v-else>Actividad formativa: no modificó la nota de la tarea.</p>
                <a class="btn-primary sa-big-btn" :href="taskLink">Ver tarea</a>
              </div>
            </template>

            <div v-else class="sa-wait">
              <p>Preparando la siguiente pregunta…</p>
            </div>
          </div>

          <aside class="sa-side">
            <div class="sa-side-card">
              <h3>Participantes</h3>
              <p class="sa-side-meta">{{ data.teams.length }} {{ data.activity.mode === 'group' ? 'grupos' : 'estudiantes' }} · {{ data.answered_count }} respondieron</p>
              <ul class="sa-team-list">
                <li v-for="team in data.teams" :key="team.id" class="sa-team">
                  <div class="sa-team-head">
                    <strong>{{ team.name }}</strong>
                    <span class="sa-team-badge" :class="{ done: team.answered }">{{ team.answered ? 'Respondió' : 'Esperando' }}</span>
                  </div>
                  <p class="sa-team-members">{{ team.members.map((m) => m.name).join(', ') || 'Sin integrantes' }}</p>
                </li>
                <li v-if="!data.teams.length" class="sa-team-empty">Aún no hay estudiantes conectados.</li>
              </ul>
            </div>

            <div class="sa-side-card">
              <h3>Controles</h3>
              <button class="btn-secondary sa-block-btn" :disabled="busy || data.activity.status === 'finished'" @click="act('reveal')">Revelar respuesta</button>
              <button class="btn-primary sa-block-btn" :disabled="busy || data.activity.status !== 'running' || !data.all_answered" @click="act('next')">Siguiente pregunta</button>
              <button class="btn-secondary sa-block-btn" :disabled="busy || data.activity.status === 'finished'" @click="act('finish')">Finalizar ahora</button>
            </div>
          </aside>
        </div>
      </section>
    </template>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import MenuToggle from '@/components/MenuToggle.vue';
import { api, errorMessage } from '@/lib/api';

interface ActivityInfo {
  id: string;
  assignment_id: string;
  title: string;
  mode: 'individual' | 'group';
  points: number;
  is_graded: boolean;
  question_count: number;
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
  answered: boolean;
  members: { name: string }[];
}

interface StateResponse {
  activity: ActivityInfo;
  question: QuestionInfo | null;
  teams: TeamInfo[];
  participants_count: number;
  answered_count: number;
  all_answered: boolean;
  error?: string;
}

const route = useRoute();
const activityId = computed(() => String(route.params.id ?? ''));
const data = ref<StateResponse | null>(null);
const state = ref<'loading' | 'ready' | 'error'>('loading');
const error = ref('');
const busy = ref(false);
let timer: ReturnType<typeof setInterval> | null = null;

const statusLabel = computed(() => {
  const status = data.value?.activity.status;
  return status === 'open' ? 'Sala de espera' : status === 'running' ? 'En vivo' : 'Finalizada';
});
const progressPercent = computed(() => {
  const current = data.value;
  if (!current) return 0;
  return Math.min(100, Math.round(((current.question?.index ?? 0) / Math.max(1, current.activity.question_count)) * 100));
});
const isLastQuestion = computed(() => {
  const current = data.value;
  if (!current || !current.question) return false;
  return current.question.index + 1 >= current.activity.question_count;
});
const taskLink = computed(() => `/classroom_details?id=${encodeURIComponent(data.value?.activity.assignment_id ?? '')}`);

function optionLetter(index: number) {
  return String.fromCharCode(65 + index);
}

function optionClasses(index: number) {
  if (!data.value?.activity.revealed || !data.value.question) return {};
  const answer = data.value.question.answer;
  return {
    correct: index === answer,
    dim: index !== answer,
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

async function act(action: 'start' | 'reveal' | 'next' | 'finish') {
  if (busy.value) return;
  busy.value = true;
  try {
    const { ok, status, data: payload } = await api.post<{ error?: string }>(
      `/api/special-activities/${encodeURIComponent(activityId.value)}/${action}`,
      {},
    );
    if (!ok) {
      error.value = errorMessage(payload, `Error ${status}`);
      return;
    }
    await load();
  } finally {
    busy.value = false;
  }
}

onMounted(async () => {
  await load();
  timer = setInterval(() => {
    if (!busy.value) void load();
  }, 2000);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>

<style scoped>
.sa-shell {
  margin: 0 20px 60px;
  padding: 24px;
  border: 1px solid var(--glass-border);
  border-radius: 18px;
  background: var(--glass-bg);
}
.sa-head { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
.sa-kicker { font-size: .78rem; text-transform: uppercase; letter-spacing: .08em; color: var(--text-secondary); margin-bottom: 4px; }
.sa-title { font-size: clamp(1.4rem, 3vw, 2.2rem); margin: 0 0 4px; color: var(--text-primary); }
.sa-subtitle { color: var(--text-secondary); font-size: .92rem; }
.sa-head-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.sa-status { padding: 6px 12px; border-radius: 999px; font-size: .8rem; font-weight: 700; background: var(--secondary-container); }
.sa-status.is-open { color: #b45309; }
.sa-status.is-running { color: #047857; }
.sa-status.is-finished { color: var(--text-secondary); }
.sa-grid { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 20px; align-items: start; }
.sa-stage { min-height: 460px; background: var(--surface-color, rgba(255,255,255,.55)); border: 1px solid var(--glass-border); border-radius: 14px; padding: 22px; display: flex; flex-direction: column; }
.sa-progress-track { height: 10px; border-radius: 999px; background: var(--secondary-container); overflow: hidden; }
.sa-progress-fill { height: 100%; background: var(--primary-color); transition: width .35s ease; }
.sa-progress-meta { display: flex; justify-content: space-between; margin: 8px 0 18px; font-size: .85rem; color: var(--text-secondary); }
.sa-question-label { font-size: .8rem; text-transform: uppercase; letter-spacing: .08em; color: var(--text-secondary); margin-bottom: 8px; }
.sa-question-text { font-size: clamp(1.4rem, 3.2vw, 2.6rem); line-height: 1.2; margin: 0 0 22px; color: var(--text-primary); }
.sa-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.sa-option { display: flex; align-items: center; gap: 12px; padding: 18px; border-radius: 14px; border: 2px solid var(--glass-border); background: var(--glass-bg); font-size: clamp(1rem, 1.6vw, 1.35rem); transition: .2s ease; }
.sa-option.correct { border-color: #10b981; background: rgba(16,185,129,.16); }
.sa-option.dim { opacity: .5; }
.sa-option-letter { width: 34px; height: 34px; flex: 0 0 34px; border-radius: 50%; background: var(--primary-color); color: #fff; display: grid; place-items: center; font-weight: 800; }
.sa-option-text { flex: 1; }
.sa-option-tag { font-size: .72rem; font-weight: 800; color: #047857; text-transform: uppercase; }
.sa-explanation { margin-top: 16px; padding: 14px 16px; border-radius: 12px; background: var(--secondary-container); color: var(--text-primary); }
.sa-controls { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 24px; }
.sa-big-btn { font-size: 1rem; padding: 14px 22px; }
.sa-hint { margin-top: 10px; font-size: .82rem; color: var(--text-secondary); }
.sa-wait { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; gap: 10px; }
.sa-wait-icon { font-size: 3rem; }
.sa-wait-count { color: var(--text-secondary); }
.sa-side { display: flex; flex-direction: column; gap: 16px; }
.sa-side-card { border: 1px solid var(--glass-border); border-radius: 14px; padding: 16px; background: var(--glass-bg); }
.sa-side-card h3 { margin: 0 0 6px; font-size: 1rem; color: var(--text-primary); }
.sa-side-meta { color: var(--text-secondary); font-size: .82rem; margin-bottom: 12px; }
.sa-team-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; max-height: 380px; overflow-y: auto; }
.sa-team { border: 1px solid var(--glass-border); border-radius: 10px; padding: 10px; }
.sa-team-head { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
.sa-team-badge { font-size: .7rem; padding: 3px 8px; border-radius: 999px; background: var(--secondary-container); color: var(--text-secondary); }
.sa-team-badge.done { color: #047857; font-weight: 700; }
.sa-team-members { margin: 6px 0 0; font-size: .78rem; color: var(--text-secondary); }
.sa-team-empty { color: var(--text-secondary); font-size: .85rem; }
.sa-block-btn { width: 100%; margin-top: 8px; }
@media (max-width: 960px) {
  .sa-grid { grid-template-columns: 1fr; }
  .sa-options { grid-template-columns: 1fr; }
}
@media (max-width: 600px) {
  .sa-shell { margin: 0 10px 40px; padding: 16px; }
  .sa-stage { padding: 16px; min-height: auto; }
  .sa-controls { flex-direction: column; }
  .sa-big-btn { width: 100%; }
}
</style>
