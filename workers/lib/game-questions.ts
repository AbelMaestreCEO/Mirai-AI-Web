/* ============================================
   MIRAI AI - Banco de preguntas del Ludo (IA)
   Una sola generación por tarea, cacheada en D1 y compartida por todas sus
   salas. Así el gasto de DeepSeek no crece por sala ni por ciclo
   (multijugador.md §5.3 y recomendación de costo).

   Formato de cada pregunta en `game_question_bank.payload`:
     { "question": "...", "options": ["A","B","C","D"], "answer": 0 }
   Las opciones se barajan de nuevo en cada entrega y la respuesta correcta
   nunca sale del servidor antes de resolver.
   ============================================ */
import { callAI } from './ai';
import { AI_MODEL_NORMAL } from './ai-models';
import { balancedPositions, buildDistractorInstructions, moveCorrectOption, validateOptions } from './question-quality';

export type Difficulty = 'easy' | 'medium' | 'hard';

export interface BankQuestion {
  id: string;
  difficulty: Difficulty;
  question: string;
  options: string[];
  answer: number;
  explanation: string;
  concept: string;
}

const EASY_TARGET = 24;
const MEDIUM_TARGET = 18;
const HARD_TARGET = 12;
const EASY_BATCH = 20;
const MEDIUM_BATCH = 12;
const HARD_BATCH = 10;

interface GeneratedQuestion {
  question: string;
  options: string[];
  answer: number;
  explanation: string;
  concept: string;
}

function systemPrompt(): string {
  return [
    'Eres un generador de preguntas de quiz para estudiantes de secundaria.',
    'Las preguntas deben ser claras, breves, en español y apropiadas para menores.',
    'Cada pregunta tiene exactamente 4 opciones y una sola correcta.',
    'Las opciones incorrectas deben ser distractores cercanos y verosímiles, no respuestas obvias.',
    'Añade "explanation": 1-2 frases que expliquen por qué la opción correcta lo es (máximo 30 palabras).',
    'Añade "concept": el concepto o tema evaluado, en 2-5 palabras.',
    'Responde SOLO con un arreglo JSON, sin markdown ni explicaciones.',
    'Formato: [{"question":"...","options":["...","...","...","..."],"answer":0,"explanation":"...","concept":"..."}]',
    '"answer" es el índice (0-3) de la opción correcta.',
  ].join('\n');
}

function userPrompt(topic: string, difficulty: Difficulty, count: number): string {
  const level =
    difficulty === 'easy'
      ? 'fáciles: conceptos básicos del tema, respuesta directa'
      : difficulty === 'medium'
        ? 'de nivel medio: comprensión y aplicación directa'
        : 'difíciles: requieren razonar o aplicar el concepto';
  return [
    `Tema: ${topic}`,
    `Genera exactamente ${count} preguntas ${level}.`,
    buildDistractorInstructions(difficulty),
    'No repitas preguntas ni uses la misma respuesta correcta en todas.',
    'Devuelve únicamente el arreglo JSON.',
  ].join('\n');
}

function extractJsonArray(text: string): unknown {
  const fenced = text.replace(/```(?:json)?/gi, '').trim();
  const start = fenced.indexOf('[');
  const end = fenced.lastIndexOf(']');
  if (start === -1 || end <= start) throw new Error('La IA no devolvió un arreglo JSON');
  return JSON.parse(fenced.slice(start, end + 1));
}

function normalizeQuestions(raw: unknown): GeneratedQuestion[] {
  if (!Array.isArray(raw)) return [];
  const out: GeneratedQuestion[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const value = item as Record<string, unknown>;
    const question = String(value.question ?? '').trim();
    const options = Array.isArray(value.options)
      ? value.options.map((o) => String(o).trim()).filter(Boolean)
      : [];
    const answer = Number(value.answer);
    if (!question || options.length !== 4 || !Number.isInteger(answer) || answer < 0 || answer > 3) {
      continue;
    }
    const candidate: GeneratedQuestion = {
      question: question.slice(0, 300),
      options: options.map((o) => o.slice(0, 160)),
      answer,
      explanation: String(value.explanation ?? '').trim().slice(0, 240),
      concept: String(value.concept ?? '').trim().slice(0, 80),
    };
    const check = validateOptions({
      question: candidate.question,
      options: candidate.options,
      answer: candidate.answer,
    });
    if (!check.ok) {
      console.warn('Pregunta descartada por opciones poco cercanas —', check.reasons.join('; '));
      continue;
    }
    out.push(candidate);
  }
  return out;
}

async function hashQuestion(question: string): Promise<string> {
  const data = new TextEncoder().encode(question.toLowerCase().replace(/\s+/g, ' ').trim());
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

async function generateBatch(
  env: Env,
  topic: string,
  difficulty: Difficulty,
  count: number,
  existing: Set<string>
): Promise<GeneratedQuestion[]> {
  const avoid =
    existing.size > 0
      ? `\nNo repitas ni parafrasees estas preguntas ya usadas:\n- ${[...existing].slice(0, 40).join('\n- ')}`
      : '';

  const maxTokens = difficulty === 'easy' ? 3200 : difficulty === 'medium' ? 2600 : 2200;

  const request = async (extra: string) => {
    const text = await callAI(
      AI_MODEL_NORMAL,
      [
        { role: 'system', content: systemPrompt() },
        { role: 'user', content: userPrompt(topic, difficulty, count) + avoid + extra },
      ],
      { temperature: 0.8, max_tokens: maxTokens },
      env
    );
    return normalizeQuestions(extractJsonArray(text));
  };

  let questions = await request('');
  if (questions.length < count) {
    // Reintento único reforzando la cercanía de las opciones.
    const retry = await request(
      '\nRehaz cada pregunta asegurando que las 4 opciones sean MUY parecidas entre sí en forma, longitud y cercanía, y que la correcta no destaque.'
    );
    if (retry.length > questions.length) questions = retry;
  }
  return questions;
}

async function countQuestions(env: Env, assignmentId: string, difficulty: Difficulty): Promise<number> {
  const row = await env.MIRAI_AI_DB.prepare(
    'SELECT COUNT(*) AS n FROM game_question_bank WHERE assignment_id = ? AND difficulty = ?'
  )
    .bind(assignmentId, difficulty)
    .first<any>();
  return Number(row?.n ?? 0);
}

async function existingStems(env: Env, assignmentId: string): Promise<Set<string>> {
  const rows = await env.MIRAI_AI_DB.prepare(
    'SELECT payload FROM game_question_bank WHERE assignment_id = ? LIMIT 200'
  )
    .bind(assignmentId)
    .all<any>();
  const stems = new Set<string>();
  for (const row of rows.results ?? []) {
    try {
      const payload = JSON.parse(row.payload);
      if (payload?.question) stems.add(String(payload.question));
    } catch {
      // payload corrupto: se ignora
    }
  }
  return stems;
}

async function storeQuestions(
  env: Env,
  assignmentId: string,
  topic: string,
  difficulty: Difficulty,
  questions: GeneratedQuestion[]
): Promise<number> {
  let stored = 0;
  for (const q of questions) {
    const qhash = await hashQuestion(q.question);
    const result = await env.MIRAI_AI_DB.prepare(
      `INSERT OR IGNORE INTO game_question_bank
         (id, assignment_id, topic, payload, difficulty, qhash)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
      .bind(crypto.randomUUID(), assignmentId, topic, JSON.stringify(q), difficulty, qhash)
      .run();
    if ((result.meta?.changes ?? 0) > 0) stored++;
  }
  return stored;
}

/**
 * Genera un lote exacto de preguntas (1-15) para una actividad especial en
 * vivo. No las guarda en el banco global: la actividad conserva su propio set.
 */
export async function generateSpecialQuestions(
  env: Env,
  topic: string,
  count: number,
): Promise<GeneratedQuestion[]> {
  const total = Math.min(15, Math.max(1, Math.round(count)));
  const batch = await generateBatch(env, topic, 'medium', total, new Set());
  const questions = batch.slice(0, total);
  const positions = balancedPositions(questions.length);
  return questions.map((q, index) => {
    const moved = moveCorrectOption(q.options, q.answer, positions[index] ?? index % 4);
    return { ...q, options: moved.options, answer: moved.answer };
  });
}

/**
 * Garantiza que la tarea tenga banco suficiente. Solo llama a la IA si falta.
 * Devuelve los totales disponibles; si la IA falla, devuelve lo que ya hubiera.
 */
export async function ensureQuestionBank(
  env: Env,
  assignmentId: string,
  topic: string
): Promise<{ easy: number; medium: number; hard: number }> {
  let easy = await countQuestions(env, assignmentId, 'easy');
  let medium = await countQuestions(env, assignmentId, 'medium');
  let hard = await countQuestions(env, assignmentId, 'hard');

  if (easy >= EASY_TARGET && medium >= MEDIUM_TARGET && hard >= HARD_TARGET) {
    return { easy, medium, hard };
  }

  const stems = await existingStems(env, assignmentId);

  if (easy < EASY_TARGET) {
    try {
      const batch = await generateBatch(env, topic, 'easy', EASY_BATCH, stems);
      easy += await storeQuestions(env, assignmentId, topic, 'easy', batch);
    } catch (error: any) {
      console.warn('Banco de preguntas fáciles no generado —', error.message);
    }
  }

  if (medium < MEDIUM_TARGET) {
    try {
      const batch = await generateBatch(env, topic, 'medium', MEDIUM_BATCH, stems);
      medium += await storeQuestions(env, assignmentId, topic, 'medium', batch);
    } catch (error: any) {
      console.warn('Banco de preguntas medias no generado —', error.message);
    }
  }

  if (hard < HARD_TARGET) {
    try {
      const batch = await generateBatch(env, topic, 'hard', HARD_BATCH, stems);
      hard += await storeQuestions(env, assignmentId, topic, 'hard', batch);
    } catch (error: any) {
      console.warn('Banco de preguntas difíciles no generado —', error.message);
    }
  }

  return { easy, medium, hard };
}
