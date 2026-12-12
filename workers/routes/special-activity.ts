/* ============================================
   MIRAI AI - Actividades especiales (quiz en vivo presencial)
   - El docente crea una actividad enlazada SIEMPRE a una tarea existente.
   - La IA genera hasta 15 preguntas con 4 opciones.
   - Los estudiantes entran a una "sala de juegos" (equipos/grupos) y responden.
   - El docente controla el avance: revelar respuesta y siguiente pregunta.
   - Al finalizar, la nota se integra a la tarea (promedio).
   - Tiempo real por polling REST (sin WebSocket) para simplificar despliegue.
   ============================================ */
import { rateLimit, requireAuth } from '../lib/auth';
import { generateSpecialQuestions } from '../lib/game-questions';
import { jsonResponse } from '../lib/http';

let tablesReady = false;

const DDL = [
  `CREATE TABLE IF NOT EXISTS special_activities (
    id TEXT PRIMARY KEY, section_id TEXT NOT NULL, course_id TEXT NOT NULL,
    assignment_id TEXT NOT NULL, professor_dni TEXT NOT NULL, title TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'individual', max_students INTEGER NOT NULL DEFAULT 0,
    allow_groups INTEGER NOT NULL DEFAULT 0, question_count INTEGER NOT NULL,
    points REAL NOT NULL DEFAULT 0, is_graded INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'open', current_index INTEGER NOT NULL DEFAULT 0,
    revealed INTEGER NOT NULL DEFAULT 0,
    time_per_question INTEGER NOT NULL DEFAULT 0, question_started_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    started_at TEXT, finished_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_special_activities_section ON special_activities(section_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_special_activities_assignment ON special_activities(assignment_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_special_activities_professor ON special_activities(professor_dni)`,
  `CREATE TABLE IF NOT EXISTS special_activity_questions (
    id TEXT PRIMARY KEY, activity_id TEXT NOT NULL, position INTEGER NOT NULL,
    payload TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (activity_id, position))`,
  `CREATE TABLE IF NOT EXISTS special_activity_teams (
    id TEXT PRIMARY KEY, activity_id TEXT NOT NULL, name TEXT NOT NULL,
    leader_dni TEXT NOT NULL, max_students INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS idx_special_activity_teams_activity ON special_activity_teams(activity_id)`,
  `CREATE TABLE IF NOT EXISTS special_activity_participants (
    activity_id TEXT NOT NULL, user_dni TEXT NOT NULL, team_id TEXT,
    is_leader INTEGER NOT NULL DEFAULT 0, joined_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (activity_id, user_dni))`,
  `CREATE INDEX IF NOT EXISTS idx_special_activity_participants_team
     ON special_activity_participants(activity_id, team_id)`,
  `CREATE TABLE IF NOT EXISTS special_activity_answers (
    activity_id TEXT NOT NULL, team_id TEXT NOT NULL, question_index INTEGER NOT NULL,
    choice INTEGER NOT NULL, answered_by TEXT NOT NULL,
    answered_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (activity_id, team_id, question_index))`,
  `CREATE TABLE IF NOT EXISTS special_activity_results (
    activity_id TEXT NOT NULL, user_dni TEXT NOT NULL, team_id TEXT NOT NULL,
    correct INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
    score REAL NOT NULL DEFAULT 0, max_score REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (activity_id, user_dni))`,
  `CREATE TABLE IF NOT EXISTS task_mode_results (
    assignment_id TEXT NOT NULL, user_dni TEXT NOT NULL, mode TEXT NOT NULL,
    score REAL, max_score REAL, status TEXT DEFAULT 'completed', ref TEXT,
    feedback TEXT, created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (assignment_id, user_dni, mode))`,
  `CREATE TABLE IF NOT EXISTS task_grade_claims (
    assignment_id TEXT NOT NULL, user_dni TEXT NOT NULL, attempts INTEGER DEFAULT 0,
    status TEXT DEFAULT 'pending', final_score REAL, last_feedback TEXT,
    updated_at TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (assignment_id, user_dni))`,
];

const MIGRATIONS = [
  `ALTER TABLE special_activities ADD COLUMN time_per_question INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE special_activities ADD COLUMN question_started_at TEXT`,
];

async function ensureTables(env: Env) {
  if (tablesReady) return;
  for (const sql of DDL) {
    try {
      await env.MIRAI_AI_DB.prepare(sql).run();
    } catch {
      // ya existe
    }
  }
  for (const sql of MIGRATIONS) {
    try {
      await env.MIRAI_AI_DB.prepare(sql).run();
    } catch {
      // la columna ya existe
    }
  }
  tablesReady = true;
}

interface ActivityRow {
  id: string;
  section_id: string;
  course_id: string;
  assignment_id: string;
  professor_dni: string;
  title: string;
  mode: string;
  max_students: number;
  allow_groups: number;
  question_count: number;
  points: number;
  is_graded: number;
  status: string;
  current_index: number;
  revealed: number;
  time_per_question: number;
  question_started_at: string | null;
  started_at: string | null;
  finished_at: string | null;
}

function readJson(request: Request): Promise<any> {
  return request.json().catch(() => null);
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

async function isAdmin(dni: string, env: Env): Promise<boolean> {
  const row = await env.MIRAI_AI_DB.prepare('SELECT role FROM users WHERE dni = ?')
    .bind(dni.toUpperCase())
    .first<any>();
  return row?.role === 'admin';
}

async function isSectionMember(sectionId: string, dni: string, env: Env): Promise<boolean> {
  const row = await env.MIRAI_AI_DB.prepare(
    'SELECT 1 AS ok FROM section_students WHERE section_id = ? AND UPPER(user_dni) = UPPER(?)',
  ).bind(sectionId, dni).first<any>();
  return !!row;
}

async function getActivity(id: string, env: Env): Promise<ActivityRow | null> {
  return env.MIRAI_AI_DB.prepare('SELECT * FROM special_activities WHERE id = ?')
    .bind(id)
    .first<ActivityRow>();
}

async function canManage(activity: ActivityRow, dni: string, env: Env): Promise<boolean> {
  if (activity.professor_dni.toUpperCase() === dni.toUpperCase()) return true;
  return isAdmin(dni, env);
}

async function displayName(dni: string, env: Env): Promise<string> {
  const user = await env.MIRAI_AI_DB.prepare(
    'SELECT first_name, last_name FROM users WHERE dni = ?',
  ).bind(dni.toUpperCase()).first<any>();
  return [user?.first_name, user?.last_name].filter(Boolean).join(' ').trim() || 'Estudiante';
}

async function sectionStudents(activity: ActivityRow, env: Env) {
  const { results } = await env.MIRAI_AI_DB.prepare(
    `SELECT ss.user_dni, u.first_name, u.last_name
       FROM section_students ss
       LEFT JOIN users u ON u.dni = ss.user_dni
      WHERE ss.section_id = ?`,
  ).bind(activity.section_id).all<any>();
  return (results ?? []).map((row) => ({
    dni: String(row.user_dni),
    first_name: String(row.first_name ?? ''),
    last_name: String(row.last_name ?? ''),
    name: [row.first_name, row.last_name].filter(Boolean).join(' ').trim() || String(row.user_dni),
  }));
}

async function participantsOf(activityId: string, env: Env) {
  const { results } = await env.MIRAI_AI_DB.prepare(
    `SELECT p.user_dni, p.team_id, p.is_leader, u.first_name, u.last_name
       FROM special_activity_participants p
       LEFT JOIN users u ON u.dni = p.user_dni
      WHERE p.activity_id = ?`,
  ).bind(activityId).all<any>();
  return (results ?? []).map((row) => ({
    dni: String(row.user_dni),
    team_id: row.team_id ? String(row.team_id) : null,
    is_leader: Number(row.is_leader) === 1,
    name: [row.first_name, row.last_name].filter(Boolean).join(' ').trim() || String(row.user_dni),
  }));
}

async function teamsOf(activityId: string, env: Env) {
  const { results } = await env.MIRAI_AI_DB.prepare(
    'SELECT id, name, leader_dni, max_students FROM special_activity_teams WHERE activity_id = ? ORDER BY created_at',
  ).bind(activityId).all<any>();
  const members = await participantsOf(activityId, env);
  return (results ?? []).map((row) => ({
    id: String(row.id),
    name: String(row.name),
    leader_dni: String(row.leader_dni),
    max_students: Number(row.max_students) || 0,
    members: members.filter((m) => m.team_id === String(row.id)),
  }));
}

async function answersFor(activityId: string, index: number, env: Env) {
  const { results } = await env.MIRAI_AI_DB.prepare(
    'SELECT team_id, choice FROM special_activity_answers WHERE activity_id = ? AND question_index = ?',
  ).bind(activityId, index).all<any>();
  const map = new Map<string, number>();
  for (const row of results ?? []) map.set(String(row.team_id), Number(row.choice));
  return map;
}

function publicActivity(activity: ActivityRow) {
  return {
    id: activity.id,
    section_id: activity.section_id,
    course_id: activity.course_id,
    assignment_id: activity.assignment_id,
    title: activity.title,
    mode: activity.mode,
    max_students: Number(activity.max_students) || 0,
    allow_groups: Number(activity.allow_groups) === 1,
    question_count: Number(activity.question_count) || 0,
    points: Number(activity.points) || 0,
    is_graded: Number(activity.is_graded) === 1,
    status: activity.status,
    current_index: Number(activity.current_index) || 0,
    revealed: Number(activity.revealed) === 1,
    time_per_question: Number(activity.time_per_question) || 0,
  };
}

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ entrada â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

export async function handleSpecialActivityApi(
  request: Request,
  env: Env,
  url: URL,
  path: string,
  corsHeaders: Record<string, string>,
): Promise<Response | null> {
  if (!path.startsWith('/api/special-activities')) return null;
  await ensureTables(env);

  const idMatch = path.match(/^\/api\/special-activities\/([A-Za-z0-9-]{1,64})(?:\/([a-z-]+))?$/);

  if (path === '/api/special-activities') {
    if (request.method === 'POST') return createActivity(request, env, corsHeaders);
    if (request.method === 'GET') return listActivities(request, env, url, corsHeaders);
    return methodNotAllowed(corsHeaders);
  }

  if (path === '/api/special-activities/active' && request.method === 'GET') {
    return activeForStudent(request, env, url, corsHeaders);
  }

  if (idMatch) {
    const [, id, action] = idMatch;
    if (!action && request.method === 'GET') return getActivityState(request, env, id, corsHeaders);
    if (!action && request.method === 'DELETE') return deleteActivity(request, env, id, corsHeaders);
    if (action && request.method === 'POST') {
      switch (action) {
        case 'join': return joinActivity(request, env, id, corsHeaders);
        case 'teams': return createTeam(request, env, id, corsHeaders);
        case 'join-team': return joinTeam(request, env, id, corsHeaders);
        case 'answer': return submitAnswer(request, env, id, corsHeaders);
        case 'start': return startActivity(request, env, id, corsHeaders);
        case 'reveal': return revealAnswer(request, env, id, corsHeaders);
        case 'next': return nextQuestion(request, env, id, corsHeaders);
        case 'finish': return finishActivity(request, env, id, corsHeaders);
        case 'remove-participant': return removeParticipant(request, env, id, corsHeaders);
        default: return methodNotAllowed(corsHeaders);
      }
    }
    if (action === 'students' && request.method === 'GET') {
      return activityStudents(request, env, id, corsHeaders);
    }
  }

  return null;
}

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ docente: crear/listar â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

async function createActivity(request: Request, env: Env, corsHeaders: Record<string, string>) {
  const dni = await requireAuth(request, env);
  if (!dni) return jsonResponse({ error: 'No autorizado. Inicia sesiÃ³n.' }, 401, corsHeaders);
  if (!(await rateLimit(env, `special:create:${dni}`, 6, 600))) {
    return jsonResponse({ error: 'Demasiadas actividades creadas. Espera unos minutos.' }, 429, corsHeaders);
  }

  const body = await readJson(request);
  const sectionId = String(body?.section_id ?? '').trim();
  const assignmentId = String(body?.assignment_id ?? '').trim();
  if (!sectionId || !assignmentId) {
    return jsonResponse({ error: 'La actividad especial debe estar enlazada a una tarea.' }, 400, corsHeaders);
  }

  const section = await env.MIRAI_AI_DB.prepare(
    'SELECT id, course_id, professor_dni FROM sections WHERE id = ?',
  ).bind(sectionId).first<any>();
  if (!section) return jsonResponse({ error: 'Clase no encontrada' }, 404, corsHeaders);
  const owner = String(section.professor_dni ?? '').toUpperCase() === dni.toUpperCase();
  if (!owner && !(await isAdmin(dni, env))) {
    return jsonResponse({ error: 'No eres el docente de esta clase' }, 403, corsHeaders);
  }

  const assignment = await env.MIRAI_AI_DB.prepare(
    'SELECT id, title, section_id, max_score, course_id FROM assignments WHERE id = ?',
  ).bind(assignmentId).first<any>();
  if (!assignment) return jsonResponse({ error: 'Tarea no encontrada' }, 404, corsHeaders);
  if (assignment.section_id && String(assignment.section_id) !== sectionId) {
    return jsonResponse({ error: 'La tarea no pertenece a esta clase' }, 400, corsHeaders);
  }

  const mode = body?.mode === 'group' ? 'group' : 'individual';
  // En modalidad grupal siempre se permiten salas: sin creación de grupos la
  // actividad no tendría cómo formar equipos (el docente no gestiona equipos).
  const allowGroups = mode === 'group' ? 1 : 0;
  const maxStudents = mode === 'group' ? clampInt(body?.max_students, 0, 80, 0) : 0;
  const questionCount = clampInt(body?.question_count, 1, 15, 10);
  const timePerQuestion = clampInt(body?.time_per_question, 0, 600, 30);
  const assignmentMax = Math.max(1, Number(assignment.max_score) || 100);
  const points = Math.max(0, Math.min(assignmentMax, Number(body?.points ?? assignmentMax) || 0));
  const isGraded = body?.is_graded === false ? 0 : 1;
  const title = String(body?.title ?? assignment.title ?? 'Actividad especial').slice(0, 120);

  let generated: any[] = [];
  try {
    generated = await generateSpecialQuestions(env, String(assignment.title ?? 'tema de la clase'), questionCount);
  } catch (error: any) {
    console.warn('Actividad especial: IA no generÃ³ preguntas â€”', error?.message ?? error);
  }
  if (generated.length === 0) {
    return jsonResponse({ error: 'La IA no pudo generar las preguntas. IntÃ©ntalo de nuevo.' }, 502, corsHeaders);
  }

  const id = crypto.randomUUID();
  await env.MIRAI_AI_DB.prepare(
    `INSERT INTO special_activities
       (id, section_id, course_id, assignment_id, professor_dni, title, mode,
        max_students, allow_groups, question_count, points, is_graded, status, time_per_question)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
  ).bind(
    id, sectionId, String(section.course_id ?? assignment.course_id ?? ''),
    assignmentId, dni.toUpperCase(), title, mode, maxStudents, allowGroups,
    generated.length, points, isGraded, timePerQuestion,
  ).run();

  for (let i = 0; i < generated.length; i++) {
    const q = generated[i];
    await env.MIRAI_AI_DB.prepare(
      `INSERT INTO special_activity_questions (id, activity_id, position, payload)
       VALUES (?, ?, ?, ?)`,
    ).bind(crypto.randomUUID(), id, i, JSON.stringify(q)).run();
  }

  const activity = await getActivity(id, env);
  return jsonResponse({ activity: activity ? publicActivity(activity) : null }, 201, corsHeaders);
}

async function listActivities(request: Request, env: Env, url: URL, corsHeaders: Record<string, string>) {
  const dni = await requireAuth(request, env);
  if (!dni) return jsonResponse({ error: 'No autorizado. Inicia sesiÃ³n.' }, 401, corsHeaders);
  const sectionId = url.searchParams.get('section_id');
  if (!sectionId) return jsonResponse({ error: 'section_id requerido' }, 400, corsHeaders);

  const section = await env.MIRAI_AI_DB.prepare('SELECT professor_dni FROM sections WHERE id = ?')
    .bind(sectionId).first<any>();
  if (!section) return jsonResponse({ error: 'Clase no encontrada' }, 404, corsHeaders);
  const owner = String(section.professor_dni ?? '').toUpperCase() === dni.toUpperCase();
  if (!owner && !(await isAdmin(dni, env)) && !(await isSectionMember(sectionId, dni, env))) {
    return jsonResponse({ error: 'No tienes acceso a esta clase' }, 403, corsHeaders);
  }

  const { results } = await env.MIRAI_AI_DB.prepare(
    `SELECT a.*, (SELECT COUNT(*) FROM special_activity_participants p WHERE p.activity_id = a.id) AS participant_count
       FROM special_activities a
      WHERE a.section_id = ?
      ORDER BY a.created_at DESC`,
  ).bind(sectionId).all<any>();
  return jsonResponse({
    activities: (results ?? []).map((row) => ({
      ...publicActivity(row as ActivityRow),
      participant_count: Number(row.participant_count) || 0,
    })),
  }, 200, corsHeaders);
}

async function activeForStudent(request: Request, env: Env, url: URL, corsHeaders: Record<string, string>) {
  const dni = await requireAuth(request, env);
  if (!dni) return jsonResponse({ error: 'No autorizado. Inicia sesiÃ³n.' }, 401, corsHeaders);

  const assignmentId = url.searchParams.get('assignment_id');
  const params: string[] = [];
  let where = `a.status IN ('open', 'running')
    AND a.section_id IN (SELECT section_id FROM section_students WHERE UPPER(user_dni) = UPPER(?))`;
  params.push(dni);
  if (assignmentId) {
    where += ' AND a.assignment_id = ?';
    params.push(assignmentId);
  }

  const { results } = await env.MIRAI_AI_DB.prepare(
    `SELECT a.*, (SELECT COUNT(*) FROM special_activity_participants p WHERE p.activity_id = a.id) AS participant_count
       FROM special_activities a
      WHERE ${where}
      ORDER BY a.created_at DESC`,
  ).bind(...params).all<any>();
  return jsonResponse({
    activities: (results ?? []).map((row) => ({
      ...publicActivity(row as ActivityRow),
      participant_count: Number(row.participant_count) || 0,
    })),
  }, 200, corsHeaders);
}

async function activityStudents(request: Request, env: Env, id: string, corsHeaders: Record<string, string>) {
  const dni = await requireAuth(request, env);
  if (!dni) return jsonResponse({ error: 'No autorizado. Inicia sesiÃ³n.' }, 401, corsHeaders);
  const activity = await getActivity(id, env);
  if (!activity) return jsonResponse({ error: 'Actividad no encontrada' }, 404, corsHeaders);
  if (!(await isSectionMember(activity.section_id, dni, env)) && !(await canManage(activity, dni, env))) {
    return jsonResponse({ error: 'No perteneces a esta clase' }, 403, corsHeaders);
  }
  const students = await sectionStudents(activity, env);
  const participants = await participantsOf(id, env);
  const taken = new Set(participants.map((p) => p.dni.toUpperCase()));
  return jsonResponse({
    students: students.map((s) => ({ ...s, joined: taken.has(s.dni.toUpperCase()) })),
  }, 200, corsHeaders);
}

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ estado (polling) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

async function getActivityState(request: Request, env: Env, id: string, corsHeaders: Record<string, string>) {
  const dni = await requireAuth(request, env);
  if (!dni) return jsonResponse({ error: 'No autorizado. Inicia sesiÃ³n.' }, 401, corsHeaders);
  const activity = await getActivity(id, env);
  if (!activity) return jsonResponse({ error: 'Actividad no encontrada' }, 404, corsHeaders);

  const manager = await canManage(activity, dni, env);
  const member = await isSectionMember(activity.section_id, dni, env);
  if (!manager && !member) return jsonResponse({ error: 'No perteneces a esta clase' }, 403, corsHeaders);

  const questionRow = await env.MIRAI_AI_DB.prepare(
    'SELECT payload FROM special_activity_questions WHERE activity_id = ? AND position = ?',
  ).bind(id, Number(activity.current_index) || 0).first<any>();
  let question: any = null;
  if (questionRow) {
    try {
      const payload = JSON.parse(questionRow.payload);
      const showAnswer = manager || Number(activity.revealed) === 1;
      question = {
        index: Number(activity.current_index) || 0,
        question: String(payload.question ?? ''),
        options: Array.isArray(payload.options) ? payload.options.map((o: unknown) => String(o)) : [],
        answer: showAnswer ? Number(payload.answer ?? 0) : null,
        explanation: showAnswer ? String(payload.explanation ?? '') : '',
        concept: String(payload.concept ?? ''),
      };
    } catch {
      question = null;
    }
  }

  const teams = await teamsOf(id, env);
  const answers = await answersFor(id, Number(activity.current_index) || 0, env);
  const participants = await participantsOf(id, env);

  const me = participants.find((p) => p.dni.toUpperCase() === dni.toUpperCase()) ?? null;
  const myTeam = me?.team_id ? teams.find((t) => t.id === me.team_id) ?? null : null;
  const answeredTeams = teams.filter((t) => answers.has(t.id)).length;
  const allAnswered = teams.length > 0 && answeredTeams === teams.length;
  const limit = Number(activity.time_per_question) || 0;
  const startedAt = Number(activity.question_started_at) || 0;
  const questionDeadline = limit > 0 && startedAt > 0 ? startedAt + limit : null;
  const timeExpired = questionDeadline !== null && Math.floor(Date.now() / 1000) >= questionDeadline;

  return jsonResponse({
    activity: publicActivity(activity),
    question_deadline: questionDeadline,
    time_expired: timeExpired,
    can_advance: allAnswered || timeExpired,
    question,
    teams: teams.map((t) => ({
      id: t.id,
      name: t.name,
      leader_dni: manager ? t.leader_dni : undefined,
      max_students: t.max_students,
      members: t.members.map((m) => ({ dni: manager ? m.dni : undefined, name: m.name, is_leader: m.is_leader })),
      answered: answers.has(t.id),
      member_count: t.members.length,
    })),
    participants_count: participants.length,
    answered_count: answeredTeams,
    all_answered: allAnswered,
    me: me
      ? {
          dni: me.dni,
          team_id: me.team_id,
          is_leader: me.is_leader,
          answered: myTeam ? answers.has(myTeam.id) : false,
          choice: myTeam ? answers.get(myTeam.id) ?? null : null,
        }
      : null,
    manager,
    can_manage: manager,
  }, 200, corsHeaders);
}

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ estudiante: unirse / equipos â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

async function joinActivity(request: Request, env: Env, id: string, corsHeaders: Record<string, string>) {
  const dni = await requireAuth(request, env);
  if (!dni) return jsonResponse({ error: 'No autorizado. Inicia sesiÃ³n.' }, 401, corsHeaders);
  const activity = await getActivity(id, env);
  if (!activity) return jsonResponse({ error: 'Actividad no encontrada' }, 404, corsHeaders);
  if (activity.status === 'finished') return jsonResponse({ error: 'La actividad ya terminÃ³' }, 409, corsHeaders);
  if (!(await isSectionMember(activity.section_id, dni, env))) {
    return jsonResponse({ error: 'No perteneces a esta clase' }, 403, corsHeaders);
  }

  const upper = dni.toUpperCase();
  const existing = await env.MIRAI_AI_DB.prepare(
    'SELECT team_id FROM special_activity_participants WHERE activity_id = ? AND user_dni = ?',
  ).bind(id, upper).first<any>();
  if (existing) return jsonResponse({ ok: true, team_id: existing.team_id }, 200, corsHeaders);

  let teamId: string | null = null;
  if (activity.mode === 'individual') {
    teamId = crypto.randomUUID();
    await env.MIRAI_AI_DB.prepare(
      'INSERT INTO special_activity_teams (id, activity_id, name, leader_dni, max_students) VALUES (?, ?, ?, ?, 1)',
    ).bind(teamId, id, await displayName(upper, env), upper).run();
    await env.MIRAI_AI_DB.prepare(
      'INSERT INTO special_activity_participants (activity_id, user_dni, team_id, is_leader) VALUES (?, ?, ?, 1)',
    ).bind(id, upper, teamId).run();
  } else {
    // En modo grupal el estudiante debe crear un equipo o unirse a uno existente.
    return jsonResponse({ ok: false, needs_team: true, teams: await teamsOf(id, env) }, 200, corsHeaders);
  }

  return jsonResponse({ ok: true, team_id: teamId }, 200, corsHeaders);
}

async function createTeam(request: Request, env: Env, id: string, corsHeaders: Record<string, string>) {
  const dni = await requireAuth(request, env);
  if (!dni) return jsonResponse({ error: 'No autorizado. Inicia sesiÃ³n.' }, 401, corsHeaders);
  const activity = await getActivity(id, env);
  if (!activity) return jsonResponse({ error: 'Actividad no encontrada' }, 404, corsHeaders);
  if (activity.mode !== 'group' || Number(activity.allow_groups) !== 1) {
    return jsonResponse({ error: 'La creaciÃ³n de grupos no estÃ¡ permitida' }, 403, corsHeaders);
  }
  if (activity.status !== 'open') return jsonResponse({ error: 'La actividad ya comenzÃ³' }, 409, corsHeaders);
  if (!(await isSectionMember(activity.section_id, dni, env))) {
    return jsonResponse({ error: 'No perteneces a esta clase' }, 403, corsHeaders);
  }

  const upper = dni.toUpperCase();
  const already = await env.MIRAI_AI_DB.prepare(
    'SELECT 1 AS ok FROM special_activity_participants WHERE activity_id = ? AND user_dni = ?',
  ).bind(id, upper).first<any>();
  if (already) return jsonResponse({ error: 'Ya estÃ¡s en un grupo de esta actividad' }, 409, corsHeaders);

  const body = await readJson(request);
  const name = String(body?.name ?? '').trim().slice(0, 60) || `Sala de ${await displayName(upper, env)}`;
  const requested = Array.isArray(body?.member_dnis)
    ? body.member_dnis.map((v: unknown) => String(v).toUpperCase().trim()).filter(Boolean)
    : [];
  const memberSet = new Set<string>([upper, ...requested]);
  const max = Number(activity.max_students) || 0;
  if (max > 0 && memberSet.size > max) {
    return jsonResponse({ error: `El grupo admite mÃ¡ximo ${max} estudiantes` }, 400, corsHeaders);
  }

  const valid = new Set((await sectionStudents(activity, env)).map((s) => s.dni.toUpperCase()));
  for (const member of memberSet) {
    if (!valid.has(member)) return jsonResponse({ error: `El estudiante ${member} no pertenece a la clase` }, 400, corsHeaders);
    const inOther = await env.MIRAI_AI_DB.prepare(
      'SELECT 1 AS ok FROM special_activity_participants WHERE activity_id = ? AND user_dni = ?',
    ).bind(id, member).first<any>();
    if (inOther) return jsonResponse({ error: `El estudiante ${member} ya estÃ¡ en otro grupo` }, 409, corsHeaders);
  }

  const teamId = crypto.randomUUID();
  await env.MIRAI_AI_DB.prepare(
    'INSERT INTO special_activity_teams (id, activity_id, name, leader_dni, max_students) VALUES (?, ?, ?, ?, ?)',
  ).bind(teamId, id, name, upper, max).run();
  for (const member of memberSet) {
    await env.MIRAI_AI_DB.prepare(
      'INSERT INTO special_activity_participants (activity_id, user_dni, team_id, is_leader) VALUES (?, ?, ?, ?)',
    ).bind(id, member, teamId, member === upper ? 1 : 0).run();
  }
  return jsonResponse({ ok: true, team_id: teamId }, 201, corsHeaders);
}

async function joinTeam(request: Request, env: Env, id: string, corsHeaders: Record<string, string>) {
  const dni = await requireAuth(request, env);
  if (!dni) return jsonResponse({ error: 'No autorizado. Inicia sesiÃ³n.' }, 401, corsHeaders);
  const activity = await getActivity(id, env);
  if (!activity) return jsonResponse({ error: 'Actividad no encontrada' }, 404, corsHeaders);
  if (activity.status !== 'open') return jsonResponse({ error: 'La actividad ya comenzÃ³' }, 409, corsHeaders);
  if (!(await isSectionMember(activity.section_id, dni, env))) {
    return jsonResponse({ error: 'No perteneces a esta clase' }, 403, corsHeaders);
  }
  const upper = dni.toUpperCase();
  const already = await env.MIRAI_AI_DB.prepare(
    'SELECT 1 AS ok FROM special_activity_participants WHERE activity_id = ? AND user_dni = ?',
  ).bind(id, upper).first<any>();
  if (already) return jsonResponse({ error: 'Ya estÃ¡s en un grupo' }, 409, corsHeaders);

  const body = await readJson(request);
  const teamId = String(body?.team_id ?? '');
  const team = await env.MIRAI_AI_DB.prepare(
    'SELECT id, max_students FROM special_activity_teams WHERE id = ? AND activity_id = ?',
  ).bind(teamId, id).first<any>();
  if (!team) return jsonResponse({ error: 'Grupo no encontrado' }, 404, corsHeaders);

  const count = await env.MIRAI_AI_DB.prepare(
    'SELECT COUNT(*) AS n FROM special_activity_participants WHERE activity_id = ? AND team_id = ?',
  ).bind(id, teamId).first<any>();
  const max = Number(team.max_students) || 0;
  if (max > 0 && Number(count?.n ?? 0) >= max) {
    return jsonResponse({ error: 'El grupo estÃ¡ lleno' }, 409, corsHeaders);
  }

  await env.MIRAI_AI_DB.prepare(
    'INSERT INTO special_activity_participants (activity_id, user_dni, team_id, is_leader) VALUES (?, ?, ?, 0)',
  ).bind(id, upper, teamId).run();
  return jsonResponse({ ok: true, team_id: teamId }, 200, corsHeaders);
}

async function submitAnswer(request: Request, env: Env, id: string, corsHeaders: Record<string, string>) {
  const dni = await requireAuth(request, env);
  if (!dni) return jsonResponse({ error: 'No autorizado. Inicia sesiÃ³n.' }, 401, corsHeaders);
  const activity = await getActivity(id, env);
  if (!activity) return jsonResponse({ error: 'Actividad no encontrada' }, 404, corsHeaders);
  if (activity.status !== 'running') return jsonResponse({ error: 'La actividad no estÃ¡ en curso' }, 409, corsHeaders);

  const limit = Number(activity.time_per_question) || 0;
  const startedAt = Number(activity.question_started_at) || 0;
  if (limit > 0 && startedAt > 0) {
    const elapsed = Math.floor(Date.now() / 1000) - startedAt;
    if (elapsed > limit) {
      return jsonResponse({ error: 'Se acabÃ³ el tiempo para responder esta pregunta' }, 409, corsHeaders);
    }
  }

  const upper = dni.toUpperCase();
  const participant = await env.MIRAI_AI_DB.prepare(
    'SELECT team_id, is_leader FROM special_activity_participants WHERE activity_id = ? AND user_dni = ?',
  ).bind(id, upper).first<any>();
  if (!participant?.team_id) return jsonResponse({ error: 'No estÃ¡s en un grupo de esta actividad' }, 403, corsHeaders);
  if (activity.mode === 'group' && Number(participant.is_leader) !== 1) {
    return jsonResponse({ error: 'Solo el lÃ­der del grupo puede responder' }, 403, corsHeaders);
  }

  const body = await readJson(request);
  const index = Number(body?.question_index);
  const choice = Number(body?.choice);
  if (!Number.isInteger(index) || index !== Number(activity.current_index)) {
    return jsonResponse({ error: 'Pregunta no vigente' }, 409, corsHeaders);
  }
  if (!Number.isInteger(choice) || choice < 0 || choice > 3) {
    return jsonResponse({ error: 'OpciÃ³n invÃ¡lida' }, 400, corsHeaders);
  }

  const existing = await env.MIRAI_AI_DB.prepare(
    'SELECT 1 AS ok FROM special_activity_answers WHERE activity_id = ? AND team_id = ? AND question_index = ?',
  ).bind(id, participant.team_id, index).first<any>();
  if (existing) return jsonResponse({ error: 'Tu grupo ya respondiÃ³ esta pregunta' }, 409, corsHeaders);

  await env.MIRAI_AI_DB.prepare(
    `INSERT INTO special_activity_answers (activity_id, team_id, question_index, choice, answered_by)
     VALUES (?, ?, ?, ?, ?)`,
  ).bind(id, participant.team_id, index, choice, upper).run();

  return jsonResponse({ ok: true }, 200, corsHeaders);
}

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ docente: control â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

async function requireManager(
  request: Request,
  env: Env,
  id: string,
  corsHeaders: Record<string, string>,
): Promise<{ error: Response } | { activity: ActivityRow }> {
  const dni = await requireAuth(request, env);
  if (!dni) return { error: jsonResponse({ error: 'No autorizado. Inicia sesiÃ³n.' }, 401, corsHeaders) };
  const activity = await getActivity(id, env);
  if (!activity) return { error: jsonResponse({ error: 'Actividad no encontrada' }, 404, corsHeaders) };
  if (!(await canManage(activity, dni, env))) {
    return { error: jsonResponse({ error: 'Solo el docente puede controlar la actividad' }, 403, corsHeaders) };
  }
  return { activity };
}

async function startActivity(request: Request, env: Env, id: string, corsHeaders: Record<string, string>): Promise<Response> {
  const result = await requireManager(request, env, id, corsHeaders);
  if ('error' in result) return result.error;
  const activity = result.activity!;
  if (activity.status === 'finished') return jsonResponse({ error: 'La actividad ya terminÃ³' }, 409, corsHeaders);

  await env.MIRAI_AI_DB.prepare(
    `UPDATE special_activities
        SET status = 'running', current_index = 0, revealed = 0,
            question_started_at = strftime('%s','now'),
            started_at = COALESCE(started_at, datetime('now'))
      WHERE id = ?`,
  ).bind(id).run();
  return jsonResponse({ ok: true }, 200, corsHeaders);
}

async function revealAnswer(request: Request, env: Env, id: string, corsHeaders: Record<string, string>): Promise<Response> {
  const result = await requireManager(request, env, id, corsHeaders);
  if ('error' in result) return result.error;
  await env.MIRAI_AI_DB.prepare('UPDATE special_activities SET revealed = 1 WHERE id = ?').bind(id).run();
  return jsonResponse({ ok: true }, 200, corsHeaders);
}

async function nextQuestion(request: Request, env: Env, id: string, corsHeaders: Record<string, string>): Promise<Response> {
  const result = await requireManager(request, env, id, corsHeaders);
  if ('error' in result) return result.error;
  const activity = result.activity!;
  if (activity.status !== 'running') return jsonResponse({ error: 'La actividad no estÃ¡ en curso' }, 409, corsHeaders);

  const teams = await teamsOf(id, env);
  const answers = await answersFor(id, Number(activity.current_index) || 0, env);
  if (teams.length === 0) return jsonResponse({ error: 'AÃºn no hay estudiantes en la actividad' }, 409, corsHeaders);
  const limit = Number(activity.time_per_question) || 0;
  const startedAt = Number(activity.question_started_at) || 0;
  const timeExpired = limit > 0 && startedAt > 0 && Math.floor(Date.now() / 1000) >= startedAt + limit;
  if (!timeExpired && teams.some((t) => !answers.has(t.id))) {
    return jsonResponse({ error: 'Faltan estudiantes o grupos por responder' }, 409, corsHeaders);
  }

  const nextIndex = Number(activity.current_index) + 1;
  if (nextIndex >= Number(activity.question_count)) {
    return finishActivity(request, env, id, corsHeaders);
  }

  await env.MIRAI_AI_DB.prepare(
    "UPDATE special_activities SET current_index = ?, revealed = 0, question_started_at = strftime('%s','now') WHERE id = ?",
  ).bind(nextIndex, id).run();
  return jsonResponse({ ok: true, current_index: nextIndex }, 200, corsHeaders);
}

async function finishActivity(request: Request, env: Env, id: string, corsHeaders: Record<string, string>): Promise<Response> {
  const result = await requireManager(request, env, id, corsHeaders);
  if ('error' in result) return result.error;
  const activity = result.activity!;

  const alreadyFinished = activity.status === 'finished';
  await env.MIRAI_AI_DB.prepare(
    "UPDATE special_activities SET status = 'finished', finished_at = COALESCE(finished_at, datetime('now')) WHERE id = ?",
  ).bind(id).run();

  if (!alreadyFinished) {
    await applyActivityGrades(activity, env).catch((error: any) => {
      console.warn('Actividad especial: no se pudieron aplicar las notas â€”', error?.message ?? error);
    });
  }
  return jsonResponse({ ok: true }, 200, corsHeaders);
}

async function removeParticipant(request: Request, env: Env, id: string, corsHeaders: Record<string, string>): Promise<Response> {
  const result = await requireManager(request, env, id, corsHeaders);
  if ('error' in result) return result.error;

  const body = await readJson(request);
  const userDni = String(body?.user_dni ?? '').toUpperCase().trim();
  if (!userDni) return jsonResponse({ error: 'user_dni requerido' }, 400, corsHeaders);

  const participant = await env.MIRAI_AI_DB.prepare(
    'SELECT team_id FROM special_activity_participants WHERE activity_id = ? AND UPPER(user_dni) = ?',
  ).bind(id, userDni).first<any>();
  if (!participant) return jsonResponse({ error: 'Participante no encontrado' }, 404, corsHeaders);
  const teamId = participant.team_id ? String(participant.team_id) : null;

  await env.MIRAI_AI_DB.prepare(
    'DELETE FROM special_activity_participants WHERE activity_id = ? AND UPPER(user_dni) = ?',
  ).bind(id, userDni).run();

  if (teamId) {
    const remaining = await env.MIRAI_AI_DB.prepare(
      'SELECT COUNT(*) AS n FROM special_activity_participants WHERE activity_id = ? AND team_id = ?',
    ).bind(id, teamId).first<any>();

    if (Number(remaining?.n ?? 0) === 0) {
      await env.MIRAI_AI_DB.prepare(
        'DELETE FROM special_activity_answers WHERE activity_id = ? AND team_id = ?',
      ).bind(id, teamId).run();
      await env.MIRAI_AI_DB.prepare(
        'DELETE FROM special_activity_teams WHERE id = ? AND activity_id = ?',
      ).bind(teamId, id).run();
    } else {
      const stillLeader = await env.MIRAI_AI_DB.prepare(
        'SELECT 1 AS ok FROM special_activity_participants WHERE activity_id = ? AND team_id = ? AND is_leader = 1',
      ).bind(id, teamId).first<any>();
      if (!stillLeader) {
        const next = await env.MIRAI_AI_DB.prepare(
          'SELECT user_dni FROM special_activity_participants WHERE activity_id = ? AND team_id = ? ORDER BY joined_at LIMIT 1',
        ).bind(id, teamId).first<any>();
        if (next?.user_dni) {
          await env.MIRAI_AI_DB.prepare(
            'UPDATE special_activity_participants SET is_leader = 1 WHERE activity_id = ? AND user_dni = ?',
          ).bind(id, String(next.user_dni)).run();
          await env.MIRAI_AI_DB.prepare(
            'UPDATE special_activity_teams SET leader_dni = ? WHERE id = ?',
          ).bind(String(next.user_dni), teamId).run();
        }
      }
    }
  }

  return jsonResponse({ ok: true }, 200, corsHeaders);
}

async function deleteActivity(request: Request, env: Env, id: string, corsHeaders: Record<string, string>): Promise<Response> {
  const result = await requireManager(request, env, id, corsHeaders);
  if ('error' in result) return result.error;

  const statements = [
    'DELETE FROM special_activity_answers WHERE activity_id = ?',
    'DELETE FROM special_activity_results WHERE activity_id = ?',
    'DELETE FROM special_activity_participants WHERE activity_id = ?',
    'DELETE FROM special_activity_teams WHERE activity_id = ?',
    'DELETE FROM special_activity_questions WHERE activity_id = ?',
    'DELETE FROM special_activities WHERE id = ?',
  ];
  for (const sql of statements) {
    await env.MIRAI_AI_DB.prepare(sql).bind(id).run();
  }
  return jsonResponse({ ok: true }, 200, corsHeaders);
}

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ notas â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

async function applyActivityGrades(activity: ActivityRow, env: Env) {
  const total = Number(activity.question_count) || 0;
  if (total === 0) return;
  const participants = await participantsOf(activity.id, env);

  const scoreRows = await env.MIRAI_AI_DB.prepare(
    'SELECT question_index, team_id, choice FROM special_activity_answers WHERE activity_id = ?',
  ).bind(activity.id).all<any>();
  const answers = new Map<string, number>();
  for (const row of scoreRows.results ?? []) {
    answers.set(`${row.team_id}::${row.question_index}`, Number(row.choice));
  }

  const questionRows = await env.MIRAI_AI_DB.prepare(
    'SELECT position, payload FROM special_activity_questions WHERE activity_id = ? ORDER BY position',
  ).bind(activity.id).all<any>();
  const correctByIndex = new Map<number, number>();
  for (const row of questionRows.results ?? []) {
    try {
      const payload = JSON.parse(row.payload);
      correctByIndex.set(Number(row.position), Number(payload.answer ?? 0));
    } catch {
      /* payload corrupto */
    }
  }

  const assignment = await env.MIRAI_AI_DB.prepare(
    'SELECT id, max_score, grading_mode FROM assignments WHERE id = ?',
  ).bind(activity.assignment_id).first<any>();
  const assignmentMax = Math.max(1, Number(assignment?.max_score) || 100);
  const formative = assignment?.grading_mode === 'formative' || Number(activity.is_graded) !== 1;
  const activityPoints = Number(activity.points) || 0;

  for (const participant of participants) {
    let correct = 0;
    for (let i = 0; i < total; i++) {
      const chosen = answers.get(`${participant.team_id}::${i}`);
      if (chosen !== undefined && chosen === correctByIndex.get(i)) correct++;
    }
    const ratio = total ? correct / total : 0;
    const rawScore = Math.round(ratio * activityPoints * 100) / 100;

    await env.MIRAI_AI_DB.prepare(
      `INSERT INTO special_activity_results (activity_id, user_dni, team_id, correct, total, score, max_score)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(activity_id, user_dni) DO UPDATE SET
         correct = excluded.correct, total = excluded.total,
         score = excluded.score, max_score = excluded.max_score`,
    ).bind(activity.id, participant.dni, participant.team_id, correct, total, rawScore, activityPoints).run();

    if (formative) continue;
    await integrateIntoTaskGrade(
      env, activity, participant.dni, rawScore, activityPoints, assignmentMax, correct, total,
    ).catch((error: any) => {
      console.warn('Actividad especial: nota no integrada â€”', error?.message ?? error);
    });
  }
}

async function integrateIntoTaskGrade(
  env: Env,
  activity: ActivityRow,
  userDni: string,
  rawScore: number,
  activityPoints: number,
  assignmentMax: number,
  correct: number,
  total: number,
) {
  const owner = userDni.toUpperCase();
  const ref = `special://${activity.id}`;
  const feedback = JSON.stringify({
    title: activity.title,
    correct,
    total,
    points: activityPoints,
    source: 'special_activity',
  });

  await env.MIRAI_AI_DB.prepare(
    `INSERT INTO task_mode_results
       (assignment_id, user_dni, mode, score, max_score, status, ref, feedback, created_at, updated_at)
     VALUES (?, ?, 'special', ?, ?, 'completed', ?, ?, datetime('now'), datetime('now'))
     ON CONFLICT(assignment_id, user_dni, mode) DO UPDATE SET
       score = CASE WHEN excluded.score > COALESCE(score, -1) THEN excluded.score ELSE score END,
       max_score = excluded.max_score, status = 'completed',
       ref = excluded.ref, feedback = excluded.feedback, updated_at = datetime('now')`,
  ).bind(activity.assignment_id, owner, rawScore, activityPoints, ref, feedback).run();

  // Promedio de los modos completados + actividad especial.
  const { results } = await env.MIRAI_AI_DB.prepare(
    `SELECT mode, score, status FROM task_mode_results
      WHERE assignment_id = ? AND UPPER(user_dni) = UPPER(?)`,
  ).bind(activity.assignment_id, owner).all<any>();
  const valid = (results ?? []).filter((r) => r.status === 'completed' && r.score !== null);

  if (valid.length === 0) return;
  const sum = valid.reduce((acc, r) => acc + Number(r.score || 0), 0);
  const average = Math.round((sum / valid.length) * 100) / 100;

  // Mantener el promedio en el reclamo ya aprobado (si existÃ­a).
  try {
    await env.MIRAI_AI_DB.prepare(
      `UPDATE task_grade_claims
          SET final_score = ?, updated_at = datetime('now')
        WHERE assignment_id = ? AND UPPER(user_dni) = UPPER(?) AND status = 'approved'`,
    ).bind(average, activity.assignment_id, owner).run();
  } catch {
    /* tabla opcional */
  }

  const existing = await env.MIRAI_AI_DB.prepare(
    'SELECT id, file_url FROM submissions WHERE assignment_id = ? AND UPPER(user_dni) = UPPER(?)',
  ).bind(activity.assignment_id, owner).first<any>();

  if (existing) {
    const keepFile = String(existing.file_url || '').startsWith('/api/file/');
    await env.MIRAI_AI_DB.prepare(
      `UPDATE submissions
          SET file_url = ?, score = ?, status = 'pending', graded_at = datetime('now'),
              submitted_at = datetime('now'), attempt_type = 'mixed'
        WHERE id = ?`,
    ).bind(keepFile ? existing.file_url : 'special://activity', average, existing.id).run();
  } else {
    await env.MIRAI_AI_DB.prepare(
      `INSERT INTO submissions
         (id, assignment_id, user_dni, file_url, status, score, graded_at, submitted_at, attempt_type)
       VALUES (?, ?, ?, 'special://activity', 'pending', ?, datetime('now'), datetime('now'), 'mixed')`,
    ).bind(crypto.randomUUID(), activity.assignment_id, owner, average).run();
  }
  void assignmentMax;
}

function methodNotAllowed(corsHeaders: Record<string, string>) {
  return jsonResponse({ error: 'MÃ©todo no permitido' }, 405, corsHeaders);
}

