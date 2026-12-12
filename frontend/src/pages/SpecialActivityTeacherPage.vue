<template>
  <div
    ref="pageEl"
    class="sa-fs-root"
    :class="{ 'is-fullscreen': isFullscreen }"
  >
    <header class="header">
      <MenuToggle />
      <div class="header-title">Actividad Especial · Docente</div>
    </header>

    <main class="sa-page">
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
                  <span v-if="countdownLabel" class="sa-countdown" :class="{ 'is-over': remainingSeconds === 0 }">{{ countdownLabel }}</span>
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
                <button class="btn-secondary sa-big-btn sa-ctrl-left" :disabled="busy" @click="confirmFinish">
                  🏁 Finalizar
                </button>
                <button
                  class="btn-secondary sa-big-btn sa-ctrl-center"
                  :disabled="busy || data.activity.revealed || !canAdvance"
                  @click="act('reveal')"
                >
                  👁 Revelar respuesta
                </button>
                <button
                  class="btn-primary sa-big-btn sa-ctrl-right"
                  :disabled="busy || !data.activity.revealed || !canAdvance"
                  @click="act('next')"
                >
                  {{ isLastQuestion ? '🏁 Terminar actividad' : 'Siguiente pregunta →' }}
                </button>
              </div>
              <p v-if="timeExpired && !data.all_answered && !data.activity.revealed" class="sa-hint">Se agotó el tiempo: puedes revelar y continuar aunque falten respuestas.</p>
              <p v-else-if="!data.activity.revealed && !canAdvance" class="sa-hint">El botón "Revelar" se habilita cuando todos los estudiantes o grupos hayan respondido o cuando se agote el tiempo.</p>
              <p v-else-if="!data.activity.revealed" class="sa-hint">Revela la respuesta correcta para habilitar "Siguiente pregunta".</p>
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
              <h3>Preguntas y participantes</h3>
              <p class="sa-side-meta">{{ data.teams.length }} {{ data.activity.mode === 'group' ? 'grupos' : 'estudiantes' }} · {{ data.answered_count }} respondieron</p>
              <div class="sa-qnav" aria-label="Progreso de preguntas">
                <span
                  v-for="n in data.activity.question_count"
                  :key="n"
                  class="sa-qdot"
                  :class="{ current: n - 1 === data.activity.current_index, done: n - 1 < data.activity.current_index }"
                >{{ n }}</span>
              </div>
              <ul class="sa-team-list">
                <li v-for="team in data.teams" :key="team.id" class="sa-team">
                  <div class="sa-team-head">
                    <strong>{{ team.name }}</strong>
                    <span class="sa-team-badge" :class="{ done: team.answered }">{{ team.answered ? 'Respondió' : 'Esperando' }}</span>
                  </div>
                  <ul class="sa-member-list">
                    <li v-for="m in team.members" :key="m.dni || m.name" class="sa-member">
                      <span class="sa-member-name">{{ m.name }}</span>
                      <button
                        v-if="m.dni"
                        type="button"
                        class="sa-member-remove"
                        :disabled="busy || removingDni === m.dni"
                        title="Quitar de la actividad"
                        aria-label="Quitar de la actividad"
                        @click="confirmRemove(m.dni, m.name)"
                      >×</button>
                    </li>
                    <li v-if="!team.members.length" class="sa-team-members">Sin integrantes</li>
                  </ul>
                </li>
                <li v-if="!data.teams.length" class="sa-team-empty">Aún no hay estudiantes conectados.</li>
              </ul>
            </div>
          </aside>
        </div>
      </section>
    </template>

    <p
      v-if="data?.activity.status === 'running'"
      class="sa-fs-hint"
      aria-hidden="true"
    >
      <kbd>F</kbd> {{ isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa' }}
    </p>
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import MenuToggle from '@/components/MenuToggle.vue';
import { api, errorMessage } from '@/lib/api';
import { dialog } from '@/lib/dialog';

interface ActivityInfo {
  id: string;
  assignment_id: string;
  title: string;
  mode: 'individual' | 'group';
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
  answered: boolean;
  members: { name: string; dni?: string }[];
}

interface StateResponse {
  activity: ActivityInfo;
  question: QuestionInfo | null;
  question_deadline: number | null;
  time_expired?: boolean;
  can_advance?: boolean;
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
const removingDni = ref('');
const pageEl = ref<HTMLElement | null>(null);
const isFullscreen = ref(false);
const nowMs = ref(Date.now());
let timer: ReturnType<typeof setInterval> | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;

async function toggleFullscreen() {
  const el = pageEl.value;
  if (!el) return;
  if (document.fullscreenElement) {
    await document.exitFullscreen();
    return;
  }
  try {
    await el.requestFullscreen({ navigationUI: 'hide' });
    try {
      await (navigator as any).keyboard?.lock?.(['Escape']);
    } catch {
      // Keyboard Lock no disponible: Escape puede salir igualmente.
    }
  } catch (error) {
    console.warn('Pantalla completa no disponible', error);
  }
}

function onFullscreenChange() {
  const active = document.fullscreenElement === pageEl.value;
  isFullscreen.value = active;
  if (!active) {
    try {
      (navigator as any).keyboard?.unlock?.();
    } catch {
      // sin Keyboard Lock
    }
  }
}

function onKeyDown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  ) {
    return;
  }
  if (data.value?.activity.status !== 'running') return;

  if (event.key === 'f' || event.key === 'F') {
    event.preventDefault();
    void toggleFullscreen();
    return;
  }
  if (event.key === 'Escape' && isFullscreen.value) {
    event.preventDefault();
  }
}

function exitFullscreenIfNeeded() {
  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => undefined);
  }
}

const statusLabel = computed(() => {
  const status = data.value?.activity.status;
  return status === 'open' ? 'Sala de espera' : status === 'running' ? 'En vivo' : 'Finalizada';
});
const progressPercent = computed(() => {
  const current = data.value;
  if (!current) return 0;
  return Math.min(100, Math.round(((current.question?.index ?? 0) / Math.max(1, current.activity.question_count)) * 100));
});
const remainingSeconds = computed(() => {
  const deadline = data.value?.question_deadline ?? null;
  if (!deadline) return null;
  return Math.max(0, Math.ceil(deadline - nowMs.value / 1000));
});
const countdownLabel = computed(() => {
  const value = remainingSeconds.value;
  if (value === null) return '';
  return value === 0 ? '⏱ Tiempo agotado' : `⏱ ${value}s`;
});
const timeExpired = computed(() => remainingSeconds.value === 0);
const canAdvance = computed(() => !!data.value?.all_answered || timeExpired.value);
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

async function confirmFinish() {
  if (busy.value) return;
  const confirmed = await dialog.confirm(
    '¿Finalizar la actividad ahora? Se calcularán las notas y no se podrán responder más preguntas.',
    { title: 'Finalizar actividad', tone: 'danger', confirmText: 'Sí, finalizar', cancelText: 'Cancelar' },
  );
  if (confirmed) await act('finish');
}

async function confirmRemove(dni: string, name: string) {
  if (busy.value || removingDni.value) return;
  const confirmed = await dialog.confirm(
    `¿Quitar a ${name} de la actividad especial? Dejará de participar y no se registrará su respuesta.`,
    { title: 'Quitar participante', tone: 'danger', confirmText: 'Sí, quitar', cancelText: 'Cancelar' },
  );
  if (!confirmed) return;
  removingDni.value = dni;
  try {
    const { ok, status, data: payload } = await api.post<{ error?: string }>(
      `/api/special-activities/${encodeURIComponent(activityId.value)}/remove-participant`,
      { user_dni: dni },
    );
    if (!ok) {
      error.value = errorMessage(payload, `Error ${status}`);
      return;
    }
    await load();
  } finally {
    removingDni.value = '';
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
  document.addEventListener('fullscreenchange', onFullscreenChange);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('popstate', exitFullscreenIfNeeded);
  timer = setInterval(() => {
    if (!busy.value) void load();
  }, 2000);
  ticker = setInterval(() => {
    nowMs.value = Date.now();
  }, 1000);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
  if (ticker) clearInterval(ticker);
  document.removeEventListener('fullscreenchange', onFullscreenChange);
  window.removeEventListener('keydown', onKeyDown);
  window.removeEventListener('popstate', exitFullscreenIfNeeded);
  try {
    (navigator as any).keyboard?.unlock?.();
  } catch {
    // sin Keyboard Lock
  }
  exitFullscreenIfNeeded();
});
</script>

<style scoped>
.sa-fs-root { min-height: 100dvh; }
.sa-fs-root > .header { margin-left: 0 !important; }
.sa-page { padding: 0 0 28px; }
@media (min-width: 1101px) {
  .sa-fs-root {
    padding-left: calc(var(--sidebar-w) + 20px);
    padding-right: 20px;
    transition: padding-left 0.4s cubic-bezier(0.05, 0.7, 0.1, 1);
  }
  :global(.mobile-sidebar.collapsed) ~ .sa-fs-root {
    padding-left: calc(var(--sidebar-w-collapsed) + 20px);
  }
}
@media (max-width: 1100px) {
  .sa-fs-root { padding: 0 16px; }
}
.sa-fs-hint {
  position: fixed;
  right: 18px;
  bottom: 14px;
  z-index: 5;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 6px 12px;
  border-radius: 999px;
  font-size: .78rem;
  font-weight: 600;
  color: var(--text-secondary);
  background: var(--glass-bg);
  border: 1px solid var(--glass-border);
  box-shadow: var(--glass-shadow);
  pointer-events: none;
  opacity: .92;
}
.sa-fs-hint kbd {
  display: inline-grid;
  place-items: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 5px;
  font-family: inherit;
  font-size: .74rem;
  font-weight: 800;
  color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent-color) 28%, transparent);
}
.sa-fs-root.is-fullscreen,
.sa-fs-root:fullscreen,
.sa-fs-root:-webkit-full-screen {
  box-sizing: border-box;
  width: 100%;
  max-width: none !important;
  min-height: 100dvh;
  margin: 0 !important;
  padding: 0 !important;
  background-color: var(--bg-primary);
  background-image: var(--bg-gradient);
  overflow-y: auto;
}
.sa-fs-root.is-fullscreen .sa-page,
.sa-fs-root:fullscreen .sa-page,
.sa-fs-root:-webkit-full-screen .sa-page { padding: 0 28px 18px; }
.sa-fs-root.is-fullscreen > .header,
.sa-fs-root:fullscreen > .header,
.sa-fs-root:-webkit-full-screen > .header {
  margin-left: 0 !important;
  padding: 0 28px;
}
.sa-fs-root.is-fullscreen .sa-head,
.sa-fs-root:fullscreen .sa-head,
.sa-fs-root:-webkit-full-screen .sa-head,
.sa-fs-root.is-fullscreen .sa-progress,
.sa-fs-root:fullscreen .sa-progress,
.sa-fs-root:-webkit-full-screen .sa-progress,
.sa-fs-root.is-fullscreen .sa-side,
.sa-fs-root:fullscreen .sa-side,
.sa-fs-root:-webkit-full-screen .sa-side { display: none; }
.sa-fs-root.is-fullscreen .sa-grid,
.sa-fs-root:fullscreen .sa-grid,
.sa-fs-root:-webkit-full-screen .sa-grid { grid-template-columns: minmax(0, 1fr); gap: 0; }
.sa-fs-root.is-fullscreen .sa-stage,
.sa-fs-root:fullscreen .sa-stage,
.sa-fs-root:-webkit-full-screen .sa-stage { min-height: calc(100dvh - 150px); padding: 12px 0 0; }
.sa-fs-root.is-fullscreen .sa-question-text,
.sa-fs-root:fullscreen .sa-question-text,
.sa-fs-root:-webkit-full-screen .sa-question-text { font-size: clamp(2.2rem, 5vw, 4.6rem); max-width: 32ch; }
.sa-fs-root.is-fullscreen .sa-option,
.sa-fs-root:fullscreen .sa-option,
.sa-fs-root:-webkit-full-screen .sa-option { font-size: clamp(1.25rem, 2.2vw, 2rem); padding: 30px 26px; }
.sa-fs-root.is-fullscreen .sa-option-letter,
.sa-fs-root:fullscreen .sa-option-letter,
.sa-fs-root:-webkit-full-screen .sa-option-letter { width: 52px; height: 52px; flex-basis: 52px; font-size: 1.3rem; }
.sa-fs-root.is-fullscreen .sa-controls,
.sa-fs-root:fullscreen .sa-controls,
.sa-fs-root:-webkit-full-screen .sa-controls { max-width: 1200px; width: 100%; margin-left: auto; margin-right: auto; }
@media (max-width: 720px) {
  .sa-fs-root.is-fullscreen .sa-page,
  .sa-fs-root:fullscreen .sa-page,
  .sa-fs-root:-webkit-full-screen .sa-page { padding: 0 12px 12px; }
  .sa-fs-root.is-fullscreen > .header,
  .sa-fs-root:fullscreen > .header,
  .sa-fs-root:-webkit-full-screen > .header { padding: 0 12px; }
  .sa-fs-root.is-fullscreen .sa-stage,
  .sa-fs-root:fullscreen .sa-stage,
  .sa-fs-root:-webkit-full-screen .sa-stage { min-height: auto; }
}
.sa-shell {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  --sa-ok: #10b981;
  --sa-bad: #ef4444;
  margin: 0 0 24px;
  padding: 0 4px;
  border: none;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  animation: sa-fade-in 0.4s var(--ease-smooth, ease) both;
}
.sa-head { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
.sa-kicker { font-size: .78rem; text-transform: uppercase; letter-spacing: .08em; color: var(--accent-color); margin-bottom: 4px; }
.sa-title { font-size: clamp(1.4rem, 3vw, 2.2rem); margin: 0 0 4px; color: var(--text-primary); }
.sa-subtitle { color: var(--text-secondary); font-size: .92rem; }
.sa-head-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.sa-status {
  padding: 6px 12px;
  border-radius: 999px;
  font-size: .8rem;
  font-weight: 700;
  color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 16%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent-color) 30%, transparent);
}
.sa-status.is-running {
  color: color-mix(in srgb, var(--sa-ok) 70%, var(--text-primary));
  background: color-mix(in srgb, var(--sa-ok) 16%, transparent);
  border-color: color-mix(in srgb, var(--sa-ok) 32%, transparent);
}
.sa-status.is-finished { color: var(--text-secondary); background: var(--secondary-container); border-color: var(--glass-border); }
.sa-grid { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 28px; align-items: stretch; min-width: 0; }
.sa-stage {
  min-width: 0;
  min-height: calc(100vh - 230px);
  min-height: calc(100dvh - 230px);
  background: transparent;
  border: none;
  border-radius: 0;
  padding: 0 0 8px;
  display: flex;
  flex-direction: column;
  animation: sa-rise 0.4s var(--ease-smooth, ease) both;
}
.sa-progress-track { height: 12px; border-radius: 999px; background: var(--secondary-container); overflow: hidden; }
.sa-progress-fill {
  height: 100%;
  background: var(--accent-gradient);
  transition: width 0.35s var(--ease-smooth, ease);
}
.sa-progress-meta { display: flex; justify-content: space-between; margin: 10px 0 22px; font-size: .9rem; color: var(--text-secondary); }
.sa-question { animation: sa-rise 0.35s var(--ease-smooth, ease) both; }
.sa-question-label { font-size: .85rem; text-transform: uppercase; letter-spacing: .1em; color: var(--accent-color); margin-bottom: 10px; }
.sa-question-text { font-size: clamp(1.9rem, 4.4vw, 3.8rem); font-weight: 700; line-height: 1.15; margin: 0 0 30px; color: var(--text-primary); max-width: 28ch; overflow-wrap: anywhere; }
.sa-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
.sa-option {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 26px 22px;
  border-radius: 16px;
  border: 2px solid var(--glass-border);
  background: var(--glass-bg);
  font-size: clamp(1.15rem, 1.9vw, 1.7rem);
  transition: transform 0.18s var(--ease-smooth, ease), border-color 0.18s ease, opacity 0.18s ease;
  animation: sa-rise 0.35s var(--ease-smooth, ease) both;
}
.sa-option:nth-child(1) { animation-delay: 0.04s; }
.sa-option:nth-child(2) { animation-delay: 0.08s; }
.sa-option:nth-child(3) { animation-delay: 0.12s; }
.sa-option:nth-child(4) { animation-delay: 0.16s; }
.sa-option.correct {
  border-color: var(--sa-ok);
  background: color-mix(in srgb, var(--sa-ok) 16%, var(--glass-bg));
}
.sa-option.dim { opacity: .5; }
.sa-option-letter {
  width: 44px;
  height: 44px;
  flex: 0 0 44px;
  border-radius: 50%;
  background: var(--accent-gradient);
  color: #fff;
  display: grid;
  place-items: center;
  font-size: 1.1rem;
  font-weight: 800;
}
.sa-option-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.sa-option-tag { font-size: .78rem; font-weight: 800; color: color-mix(in srgb, var(--sa-ok) 70%, var(--text-primary)); text-transform: uppercase; }
.sa-explanation {
  margin-top: 18px;
  padding: 16px 18px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--accent-color) 10%, var(--glass-bg));
  border: 1px solid color-mix(in srgb, var(--accent-color) 22%, transparent);
  color: var(--text-primary);
  font-size: 1.02rem;
  animation: sa-rise 0.3s var(--ease-smooth, ease) both;
}
.sa-controls {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: center;
  gap: 14px;
  margin-top: auto;
  padding-top: 28px;
}
.sa-ctrl-left,
.sa-ctrl-center,
.sa-ctrl-right { justify-self: stretch; width: 100%; }
.sa-big-btn { width: 100%; font-size: 1.02rem; padding: 16px 20px; min-height: 52px; }
.sa-hint { margin-top: 10px; font-size: .82rem; color: var(--text-secondary); }
.sa-wait { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; gap: 10px; animation: sa-fade-in 0.4s ease both; }
.sa-wait-icon { font-size: 3rem; animation: sa-float 3.2s ease-in-out infinite; }
.sa-wait-count { color: var(--text-secondary); }
.sa-side { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.sa-side-card {
  border: 1px solid var(--glass-border);
  border-radius: 14px;
  padding: 16px;
  background: var(--glass-bg);
  animation: sa-rise 0.4s var(--ease-smooth, ease) both;
}
.sa-side-card:nth-child(2) { animation-delay: 0.06s; }
.sa-side-card h3 { margin: 0 0 6px; font-size: 1rem; color: var(--text-primary); }
.sa-side-meta { color: var(--text-secondary); font-size: .82rem; margin-bottom: 12px; }
.sa-qnav { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
.sa-qdot {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: .72rem;
  font-weight: 700;
  color: var(--text-secondary);
  background: var(--secondary-container);
  border: 1px solid var(--glass-border);
  transition: transform 0.18s var(--ease-smooth, ease), background 0.18s ease;
}
.sa-qdot.done { color: var(--accent-color); background: color-mix(in srgb, var(--accent-color) 14%, var(--glass-bg)); }
.sa-qdot.current { color: #fff; background: var(--accent-gradient); transform: scale(1.08); }
.sa-team-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; max-height: 380px; overflow-y: auto; }
.sa-team { border: 1px solid var(--glass-border); border-radius: 10px; padding: 10px; transition: border-color 0.2s ease; }
.sa-team-head { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
.sa-team-badge { font-size: .7rem; padding: 3px 8px; border-radius: 999px; background: var(--secondary-container); color: var(--text-secondary); }
.sa-team-badge.done { color: color-mix(in srgb, var(--sa-ok) 70%, var(--text-primary)); font-weight: 700; background: color-mix(in srgb, var(--sa-ok) 14%, var(--glass-bg)); }
.sa-team-members { margin: 6px 0 0; font-size: .78rem; color: var(--text-secondary); }
.sa-member-list { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.sa-member { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: .78rem; color: var(--text-secondary); }
.sa-member-name { min-width: 0; overflow-wrap: anywhere; }
.sa-member-remove {
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 1px solid color-mix(in srgb, var(--sa-bad) 40%, var(--glass-border));
  background: transparent;
  color: var(--sa-bad);
  font-size: 1rem;
  line-height: 1;
  cursor: pointer;
  transition: background 0.16s ease, color 0.16s ease;
}
.sa-member-remove:hover:not(:disabled) { background: var(--sa-bad); color: #fff; }
.sa-member-remove:disabled { opacity: .5; cursor: default; }
.sa-countdown { font-weight: 800; color: var(--accent-color); }
.sa-countdown.is-over { color: var(--sa-bad); }
.sa-team-empty { color: var(--text-secondary); font-size: .85rem; }
.sa-block-btn { width: 100%; margin-top: 8px; }
@keyframes sa-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes sa-rise {
  from { opacity: 0; transform: translate3d(0, 12px, 0); }
  to { opacity: 1; transform: translate3d(0, 0, 0); }
}
@keyframes sa-float {
  0%, 100% { transform: translate3d(0, 0, 0); }
  50% { transform: translate3d(0, -6px, 0); }
}
@media (max-width: 1024px) {
  .sa-grid { grid-template-columns: minmax(0, 1fr); gap: 20px; }
  .sa-stage { min-height: auto; }
  .sa-side { flex-direction: row; flex-wrap: wrap; }
  .sa-side-card { flex: 1 1 280px; }
}
@media (max-width: 720px) {
  .sa-head { flex-direction: column; align-items: flex-start; }
  .sa-head-actions { width: 100%; }
  .sa-options { grid-template-columns: 1fr; }
  .sa-controls { grid-template-columns: 1fr; padding-top: 20px; }
  .sa-ctrl-left, .sa-ctrl-center, .sa-ctrl-right { justify-self: stretch; }
  .sa-big-btn { width: 100%; }
  .sa-side { flex-direction: column; }
  .sa-side-card { flex: 1 1 auto; }
  .sa-question-text { font-size: clamp(1.5rem, 7vw, 2.6rem); max-width: none; }
}
@media (max-width: 600px) {
  .sa-page { padding-top: 10px; padding-bottom: 20px; }
  .sa-shell { margin: 0 0 16px; padding: 0; }
  .sa-stage { padding: 0 0 8px; }
  .sa-question-text { font-size: clamp(1.45rem, 8vw, 2.2rem); margin-bottom: 20px; }
  .sa-options { gap: 12px; }
  .sa-option { padding: 16px 14px; gap: 12px; }
  .sa-option-letter { width: 38px; height: 38px; flex: 0 0 38px; font-size: 1rem; }
  .sa-progress-meta { flex-wrap: wrap; gap: 4px; font-size: .82rem; }
  .sa-controls { gap: 10px; }
  .sa-big-btn { min-height: 48px; padding: 14px 16px; }
  .sa-team-list { max-height: 260px; }
}
@media (max-width: 380px) {
  .sa-question-text { font-size: 1.35rem; }
  .sa-option { font-size: 1rem; }
  .sa-qdot { width: 23px; height: 23px; font-size: .68rem; }
}
:global(.reduce-motion) .sa-shell,
:global(.reduce-motion) .sa-stage,
:global(.reduce-motion) .sa-question,
:global(.reduce-motion) .sa-option,
:global(.reduce-motion) .sa-explanation,
:global(.reduce-motion) .sa-side-card,
:global(.reduce-motion) .sa-wait,
:global(.reduce-motion) .sa-wait-icon {
  animation: none !important;
}
@media (prefers-reduced-motion: reduce) {
  .sa-shell, .sa-stage, .sa-question, .sa-option, .sa-explanation,
  .sa-side-card, .sa-wait, .sa-wait-icon {
    animation: none !important;
  }
}
</style>
