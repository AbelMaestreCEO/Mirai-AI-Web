-- Actividades especiales: quizzes en vivo (presenciales) con 4 respuestas.
-- El profesor las activa desde el Panel Docente, enlazadas siempre a una tarea.
-- Los grupos ("salas") son equipos con un líder que selecciona a sus integrantes.
-- Las respuestas se guardan por equipo; la nota se integra a la tarea.
--
-- Aplicar:
--   npx wrangler d1 execute mirai-ai-db --remote --file=db/special-activity.sql

CREATE TABLE IF NOT EXISTS special_activities (
    id             TEXT PRIMARY KEY,
    section_id     TEXT NOT NULL,
    course_id      TEXT NOT NULL,
    assignment_id  TEXT NOT NULL,
    professor_dni  TEXT NOT NULL,
    title          TEXT NOT NULL,
    mode           TEXT NOT NULL DEFAULT 'individual', -- individual | group
    max_students   INTEGER NOT NULL DEFAULT 0,         -- 0 = sin límite (por equipo)
    allow_groups   INTEGER NOT NULL DEFAULT 0,
    question_count INTEGER NOT NULL,
    points         REAL NOT NULL DEFAULT 0,
    is_graded      INTEGER NOT NULL DEFAULT 1,
    status         TEXT NOT NULL DEFAULT 'open',       -- open | running | finished
    current_index  INTEGER NOT NULL DEFAULT 0,
    revealed       INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT NOT NULL DEFAULT (datetime('now')),
    started_at     TEXT,
    finished_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_special_activities_section
    ON special_activities(section_id, status);
CREATE INDEX IF NOT EXISTS idx_special_activities_assignment
    ON special_activities(assignment_id, status);
CREATE INDEX IF NOT EXISTS idx_special_activities_professor
    ON special_activities(professor_dni);

CREATE TABLE IF NOT EXISTS special_activity_questions (
    id          TEXT PRIMARY KEY,
    activity_id TEXT NOT NULL,
    position    INTEGER NOT NULL,
    payload     TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (activity_id, position)
);

CREATE TABLE IF NOT EXISTS special_activity_teams (
    id           TEXT PRIMARY KEY,
    activity_id  TEXT NOT NULL,
    name         TEXT NOT NULL,
    leader_dni   TEXT NOT NULL,
    max_students INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_special_activity_teams_activity
    ON special_activity_teams(activity_id);

CREATE TABLE IF NOT EXISTS special_activity_participants (
    activity_id TEXT NOT NULL,
    user_dni    TEXT NOT NULL,
    team_id     TEXT,
    is_leader   INTEGER NOT NULL DEFAULT 0,
    joined_at   TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (activity_id, user_dni)
);

CREATE INDEX IF NOT EXISTS idx_special_activity_participants_team
    ON special_activity_participants(activity_id, team_id);

CREATE TABLE IF NOT EXISTS special_activity_answers (
    activity_id    TEXT NOT NULL,
    team_id        TEXT NOT NULL,
    question_index INTEGER NOT NULL,
    choice         INTEGER NOT NULL,
    answered_by    TEXT NOT NULL,
    answered_at    TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (activity_id, team_id, question_index)
);

CREATE TABLE IF NOT EXISTS special_activity_results (
    activity_id TEXT NOT NULL,
    user_dni    TEXT NOT NULL,
    team_id     TEXT NOT NULL,
    correct     INTEGER NOT NULL DEFAULT 0,
    total       INTEGER NOT NULL DEFAULT 0,
    score       REAL NOT NULL DEFAULT 0,
    max_score   REAL NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (activity_id, user_dni)
);
