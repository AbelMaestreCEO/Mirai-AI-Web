<template>
  <div class="sa-panel">
    <div class="course-detail-header" style="margin-bottom: 24px; padding: 24px;">
      <div class="course-detail-icon">⚡</div>
      <div class="course-detail-info">
        <h2 class="course-detail-title" style="font-size:1.3rem;">Actividades especiales</h2>
        <p class="course-detail-description">
          Quizzes en vivo para clases presenciales. Siempre deben estar enlazados a una tarea
          y puedes controlar pregunta por pregunta desde el modo proyector.
        </p>
      </div>
      <button class="btn-primary" style="margin-left:auto;" @click="formOpen = !formOpen">
        {{ formOpen ? 'Cancelar' : '➕ Nueva actividad' }}
      </button>
    </div>

    <div v-if="sectionOptions.length" class="sa-section-filter">
      <label for="sa-section-select">Sección</label>
      <select id="sa-section-select" v-model="activeSectionId">
        <option v-for="sec in sectionOptions" :key="sec.id" :value="String(sec.id)">{{ sec.name }}</option>
      </select>
    </div>

    <div v-if="!activeSectionId" class="empty-state">
      <span class="empty-state-icon">🏫</span>
      <h3>Selecciona una sección</h3>
      <p>Crea o abre una sección de esta clase para programar actividades especiales.</p>
    </div>

    <template v-else>
      <form v-if="formOpen" class="sa-form" @submit.prevent="create">
        <div v-if="activeSection" class="sa-section-summary">
          <div class="sa-section-summary-title">
            <span class="sa-section-summary-name">{{ activeSection.name }}</span>
            <span v-if="activeSection.course_title" class="sa-section-summary-course">{{ activeSection.course_title }}</span>
          </div>
          <div class="sa-section-summary-meta">
            <span>Inicio: {{ formatDate(activeSection.start_date) }}</span>
            <span v-if="activeSection.classroom">Aula: {{ activeSection.classroom }}</span>
            <span>{{ Number(activeSection.student_count) || 0 }} estudiante{{ Number(activeSection.student_count) === 1 ? '' : 's' }}</span>
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>Título</label>
            <input v-model="form.title" type="text" maxlength="120" placeholder="Ej: Repaso en vivo de fracciones">
          </div>
          <div class="form-group">
            <label>Tarea enlazada *</label>
            <select v-model="form.assignmentId" required>
              <option value="">Selecciona una tarea…</option>
              <option v-for="task in compatibleOptions" :key="task.id" :value="String(task.id)">
                {{ task.title }} ({{ task.max_score }} pts)
              </option>
            </select>
            <small v-if="!compatibleOptions.length" class="sa-help">
              No hay tareas de esta sección ni del curso. Crea una tarea sin sección o para esta sección.
            </small>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label>Modalidad</label>
            <select v-model="form.mode">
              <option value="individual">Individual</option>
              <option value="group">Grupal (por grupos/salas)</option>
            </select>
          </div>
          <div class="form-group">
            <label>Número de preguntas *</label>
            <input v-model.number="form.questionCount" type="number" min="1" max="15" required>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label>Segundos por pregunta *</label>
            <input v-model.number="form.timePerQuestion" type="number" min="0" max="600" required>
            <small class="sa-help">Tiempo para responder cada pregunta antes de que se deshabilite. Escribe 0 para no poner límite.</small>
          </div>
        </div>

        <div v-if="form.mode === 'group'" class="form-row">
          <div class="form-group">
            <label>Máximo de estudiantes por grupo</label>
            <input v-model.number="form.maxStudents" type="number" min="0" max="80" placeholder="0 = sin límite">
            <small class="sa-help">Escribe 0 para no poner límite.</small>
          </div>
          <div class="form-group sa-check-group">
            <label class="sa-check">
              <input v-model="form.allowGroups" type="checkbox">
              Permitir que los estudiantes creen sus propios grupos
            </label>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label>Vale nota</label>
            <select v-model="form.isGraded">
              <option :value="true">Sí, cuenta para la nota</option>
              <option :value="false">No, es práctica formativa</option>
            </select>
          </div>
          <div class="form-group">
            <label>Puntos que vale</label>
            <input v-model.number="form.points" type="number" min="0" max="100" step="0.5" :disabled="!form.isGraded">
          </div>
        </div>

        <p v-if="createError" class="sa-error">{{ createError }}</p>
        <button class="btn-primary" type="submit" :disabled="saving">
          {{ saving ? 'Generando preguntas con IA…' : '✨ Crear y generar preguntas' }}
        </button>
      </form>

      <div class="sa-list-head">
        <h3 class="lessons-section-title">Actividades de esta sección</h3>
        <button class="btn-secondary" type="button" @click="load">🔄 Actualizar</button>
      </div>

      <p v-if="loading" class="sa-muted">Cargando actividades…</p>
      <p v-else-if="loadError" class="sa-error">{{ loadError }}</p>
      <p v-else-if="!activities.length" class="sa-muted">Todavía no hay actividades especiales en esta sección.</p>

      <div v-else class="sa-cards">
        <article v-for="activity in activities" :key="activity.id" class="sa-card">
          <header class="sa-card-head">
            <div>
              <h4>{{ activity.title }}</h4>
              <p class="sa-card-meta">
                {{ activity.mode === 'group' ? 'Grupal' : 'Individual' }}
                · {{ activity.question_count }} preguntas
                · {{ activity.time_per_question > 0 ? `${activity.time_per_question}s c/u` : 'Sin límite de tiempo' }}
                · {{ activity.is_graded ? `${activity.points} pts` : 'Formativa' }}
              </p>
            </div>
            <span class="sa-badge" :class="`is-${activity.status}`">{{ statusLabel(activity.status) }}</span>
          </header>
          <p class="sa-card-participants">{{ activity.participant_count }} participantes</p>
          <div class="sa-card-actions">
            <button v-if="activity.status !== 'finished'" class="btn-primary" type="button" @click="openTeacher(activity)">
              🖥 Abrir modo proyector
            </button>
            <button v-else class="btn-secondary" type="button" @click="openTeacher(activity)">
              Ver resumen
            </button>
            <button class="btn-secondary sa-close-btn" type="button" :disabled="closingId === activity.id" @click="closeActivity(activity)">
              {{ closingId === activity.id ? 'Cerrando…' : '🚪 Cerrar actividad' }}
            </button>
          </div>
        </article>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api, errorMessage } from '@/lib/api';
import { dialog } from '@/lib/dialog';

interface AssignmentOption {
  id: string | number;
  title: string;
  max_score?: number | string | null;
  section_id?: string | number | null;
}

interface SectionOption {
  id: string | number;
  name: string;
  course_title?: string | null;
  start_date?: string | null;
  classroom?: string | null;
  student_count?: number | string | null;
}

interface ActivityItem {
  id: string;
  title: string;
  mode: 'individual' | 'group';
  question_count: number;
  time_per_question: number;
  points: number;
  is_graded: boolean;
  status: 'open' | 'running' | 'finished';
  participant_count: number;
}

const props = defineProps<{
  sectionId: string;
  sections?: SectionOption[];
  assignmentOptions: AssignmentOption[];
  defaultPoints?: number;
}>();

const router = useRouter();
const activities = ref<ActivityItem[]>([]);
const loading = ref(false);
const loadError = ref('');
const formOpen = ref(false);
const saving = ref(false);
const createError = ref('');
const closingId = ref('');

const sectionOptions = computed<SectionOption[]>(() => props.sections ?? []);
const activeSectionId = ref(props.sectionId);
const activeSection = computed(() =>
  sectionOptions.value.find((sec) => String(sec.id) === activeSectionId.value) ?? null,
);

function formatDate(value?: string | null): string {
  if (!value) return 'Sin fecha';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('es', { day: '2-digit', month: 'short', year: 'numeric' });
}

const form = reactive({
  title: '',
  assignmentId: '',
  mode: 'individual' as 'individual' | 'group',
  questionCount: 10,
  timePerQuestion: 30,
  maxStudents: 0,
  allowGroups: false,
  isGraded: true,
  points: 20,
});

// Solo tareas compatibles con la sección actual: las de todo el curso
// (sin sección) o las creadas para esta misma sección. Evita el 400 del
// backend cuando se elige una tarea que pertenece a otra sección.
const compatibleOptions = computed(() =>
  props.assignmentOptions.filter((task) => {
    const taskSection = task.section_id == null ? '' : String(task.section_id);
    return !taskSection || taskSection === activeSectionId.value;
  }),
);

function statusLabel(status: string): string {
  if (status === 'open') return 'Sala abierta';
  if (status === 'running') return 'En vivo';
  return 'Finalizada';
}

async function load() {
  if (!activeSectionId.value) {
    activities.value = [];
    return;
  }
  loading.value = true;
  loadError.value = '';
  try {
    const { ok, status, data } = await api.get<{ activities?: ActivityItem[]; error?: string }>(
      `/api/special-activities?section_id=${encodeURIComponent(activeSectionId.value)}`,
    );
    if (!ok) {
      loadError.value = errorMessage(data, `Error ${status}`);
      return;
    }
    activities.value = data.activities ?? [];
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

async function create() {
  createError.value = '';
  if (!form.assignmentId) {
    createError.value = 'Selecciona la tarea a la que se enlaza la actividad.';
    return;
  }
  saving.value = true;
  try {
    const { ok, status, data } = await api.post<{ activity?: ActivityItem; error?: string }>(
      '/api/special-activities',
      {
        section_id: activeSectionId.value,
        assignment_id: form.assignmentId,
        title: form.title || undefined,
        mode: form.mode,
        question_count: form.questionCount,
        time_per_question: form.timePerQuestion,
        max_students: form.maxStudents,
        allow_groups: form.allowGroups,
        is_graded: form.isGraded,
        points: form.points,
      },
    );
    if (!ok) {
      createError.value = errorMessage(data, `Error ${status}`);
      return;
    }
    formOpen.value = false;
    form.title = '';
    form.assignmentId = '';
    await load();
  } catch (err) {
    createError.value = err instanceof Error ? err.message : String(err);
  } finally {
    saving.value = false;
  }
}

function openTeacher(activity: ActivityItem) {
  void router.push({ name: 'special_activity_teacher', params: { id: activity.id } });
}

async function closeActivity(activity: ActivityItem) {
  const confirmed = await dialog.confirm(
    `¿Cerrar completamente "${activity.title}"? Se eliminarán la actividad, sus preguntas, respuestas y participantes. Esta acción no se puede deshacer.`,
  );
  if (!confirmed) return;
  closingId.value = activity.id;
  loadError.value = '';
  try {
    const { ok, status, data } = await api.delete<{ error?: string }>(`/api/special-activities/${encodeURIComponent(activity.id)}`);
    if (!ok) {
      loadError.value = errorMessage(data, `Error ${status}`);
      return;
    }
    activities.value = activities.value.filter((a) => a.id !== activity.id);
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err);
  } finally {
    closingId.value = '';
  }
}

watch(() => props.sectionId, (value) => {
  if (value) activeSectionId.value = value;
});

watch(sectionOptions, (list) => {
  if (!list.some((sec) => String(sec.id) === activeSectionId.value)) {
    activeSectionId.value = list[0] ? String(list[0].id) : '';
  }
}, { immediate: true });

watch(activeSectionId, () => {
  form.assignmentId = '';
  void load();
}, { immediate: true });

watch(compatibleOptions, (options) => {
  if (form.assignmentId && !options.some((task) => String(task.id) === form.assignmentId)) {
    form.assignmentId = '';
  }
});
</script>

<style scoped>
.sa-panel { --sa-ok: #10b981; padding: 0 20px 60px; }
.sa-form {
  border: 1px solid var(--glass-border);
  border-radius: 14px;
  padding: 20px;
  background: var(--glass-bg);
  box-shadow: var(--glass-shadow);
  margin-bottom: 24px;
  animation: sat-rise 0.35s var(--ease-smooth, ease) both;
}
.sa-section-summary {
  margin-bottom: 18px;
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--accent-color) 26%, var(--glass-border));
  background: color-mix(in srgb, var(--accent-color) 9%, var(--glass-bg));
}
.sa-section-summary-title { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; }
.sa-section-summary-name { font-weight: 800; color: var(--text-primary); }
.sa-section-summary-course { font-size: .8rem; color: var(--text-secondary); }
.sa-section-summary-meta { display: flex; gap: 16px; flex-wrap: wrap; font-size: .82rem; color: var(--text-secondary); }
.sa-form .form-row { display: flex; gap: 16px; flex-wrap: wrap; }
.sa-form .form-group { flex: 1; min-width: 220px; display: flex; flex-direction: column; gap: 6px; }
.sa-form label { font-size: .85rem; font-weight: 700; color: var(--text-primary); }
.sa-form input, .sa-form select {
  padding: 10px 12px; border-radius: 10px; border: 1px solid var(--glass-border);
  background: var(--glass-bg); color: var(--text-primary);
  transition: border-color 0.18s ease;
}
.sa-form input:focus, .sa-form select:focus {
  border-color: var(--accent-color);
  outline: none;
}
.sa-check-group { justify-content: flex-end; }
.sa-check { display: flex; align-items: center; gap: 8px; font-weight: 500; }
.sa-help { font-size: .75rem; color: var(--text-secondary); }
.sa-error { color: var(--error-color, #dc2626); font-size: .86rem; margin: 8px 0; }
.sa-muted { color: var(--text-secondary); font-size: .9rem; }
.sa-list-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 12px; }
.sa-section-filter {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 18px;
}
.sa-section-filter label { font-size: .85rem; font-weight: 700; color: var(--text-primary); }
.sa-section-filter select {
  padding: 9px 12px; border-radius: 10px; border: 1px solid var(--glass-border);
  background: var(--glass-bg); color: var(--text-primary); min-width: 200px;
}
.sa-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 14px; }
.sa-card {
  border: 1px solid var(--glass-border);
  border-radius: 14px;
  padding: 16px;
  background: var(--glass-bg);
  transition: transform 0.18s var(--ease-smooth, ease), border-color 0.18s ease;
  animation: sat-rise 0.35s var(--ease-smooth, ease) both;
}
.sa-card:hover { transform: translate3d(0, -2px, 0); border-color: color-mix(in srgb, var(--accent-color) 40%, var(--glass-border)); }
.sa-card-head { display: flex; justify-content: space-between; gap: 10px; align-items: flex-start; }
.sa-card-head h4 { margin: 0 0 4px; color: var(--text-primary); }
.sa-card-meta { font-size: .8rem; color: var(--text-secondary); }
.sa-badge {
  font-size: .7rem;
  font-weight: 800;
  padding: 4px 9px;
  border-radius: 999px;
  white-space: nowrap;
  color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 15%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent-color) 28%, transparent);
}
.sa-badge.is-running {
  color: color-mix(in srgb, var(--sa-ok) 70%, var(--text-primary));
  background: color-mix(in srgb, var(--sa-ok) 15%, transparent);
  border-color: color-mix(in srgb, var(--sa-ok) 30%, transparent);
}
.sa-badge.is-finished { color: var(--text-secondary); background: var(--secondary-container); border-color: var(--glass-border); }
.sa-card-participants { font-size: .82rem; color: var(--text-secondary); margin: 10px 0; }
.sa-card-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.sa-card-actions .btn-primary, .sa-card-actions .btn-secondary { flex: 1; }
.sa-card-actions .sa-close-btn {
  flex-basis: 100%;
  color: var(--error-color, #dc2626);
  border-color: color-mix(in srgb, var(--error-color, #dc2626) 35%, var(--glass-border));
}
.sa-card-actions .sa-close-btn:disabled { opacity: .6; cursor: default; }
@keyframes sat-rise {
  from { opacity: 0; transform: translate3d(0, 10px, 0); }
  to { opacity: 1; transform: translate3d(0, 0, 0); }
}
@media (max-width: 640px) {
  .sa-panel { padding: 0 10px 40px; }
}
:global(.reduce-motion) .sa-form,
:global(.reduce-motion) .sa-card {
  animation: none !important;
}
@media (prefers-reduced-motion: reduce) {
  .sa-form, .sa-card { animation: none !important; }
}
</style>
