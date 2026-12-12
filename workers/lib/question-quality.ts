/* ============================================
   MIRAI AI - Calidad de preguntas de opción múltiple
   Reglas de distractores cercanos compartidas por todos los generadores
   (banco de juegos Uno/Ludo, actividad especial, quiz de tarea y retos de
   "predice la salida"). El objetivo es que las 4 opciones se parezcan para
   que acertar exija conocimiento y no simple eliminación.
   ============================================ */

export type QuestionDifficulty = 'easy' | 'medium' | 'hard';

export const DISTRACTOR_RULES: string[] = [
  'Las 4 opciones deben parecer igual de correctas a primera vista; solo una es correcta.',
  'Los distractores deben ser errores típicos o confusiones plausibles del tema, nunca opciones absurdas.',
  'Todas las opciones deben compartir el mismo formato, estructura gramatical y nivel de detalle.',
  'Mantén longitudes parecidas (aprox. ±30 %): la opción correcta NUNCA debe ser la más larga ni la más específica.',
  'Si la respuesta es numérica, usa números del mismo orden de magnitud, con las mismas unidades y formato; los distractores deben ser valores próximos, no lejanos.',
  'Si la respuesta es una fecha, nombre o lugar, usa elementos del mismo tipo y época, cercanos pero incorrectos.',
  'Prohibido usar opciones cómicas, contradictorias, obviamente falsas o de relleno.',
  'No uses "todas las anteriores" ni "ninguna de las anteriores" salvo que el tema lo exija.',
  'No des pistas de eliminación: evita absolutos como "siempre" o "nunca" solo en las opciones incorrectas.',
  'Cada distractor debe ser incorrecto pero verosímil y sin ambigüedad; la correcta debe ser la única defendible.',
];

const DIFFICULTY_NOTE: Record<QuestionDifficulty, string> = {
  easy: 'Dificultad fácil: conserva el formato, pero los distractores pueden ser algo más distinguibles.',
  medium: 'Dificultad media: distractores cercanos y plausibles; varias opciones deben tentar al error.',
  hard: 'Dificultad difícil: distractores casi idénticos entre sí; solo el dominio fino del tema permite distinguir la correcta.',
};

export function distractorDifficultyNote(difficulty: QuestionDifficulty = 'medium'): string {
  return DIFFICULTY_NOTE[difficulty] ?? DIFFICULTY_NOTE.medium;
}

export function buildDistractorInstructions(difficulty: QuestionDifficulty = 'medium'): string {
  return [
    'Reglas para las opciones de respuesta:',
    ...DISTRACTOR_RULES.map((rule) => `- ${rule}`),
    `- ${distractorDifficultyNote(difficulty)}`,
  ].join('\n');
}

export function normalizeOption(text: string): string {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const NUMERIC_RE = /^-?\d+(?:[.,]\d+)?$/;

function toNumber(text: string): number | null {
  const cleaned = String(text).replace(/\s/g, '').replace(',', '.');
  if (!NUMERIC_RE.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

export interface OptionValidation {
  ok: boolean;
  reasons: string[];
}

/**
 * Valida estructura y cercanía de las opciones. Los umbrales son conservadores
 * para no descartar preguntas válidas; se usa para descartar/reintentar.
 */
export function validateOptions(input: {
  question?: string;
  options: string[];
  answer: number;
}): OptionValidation {
  const reasons: string[] = [];
  const options = Array.isArray(input.options) ? input.options : [];
  const answer = Number(input.answer);

  if (options.length !== 4) reasons.push('Debe haber exactamente 4 opciones');
  const cleaned = options.map((o) => String(o ?? '').trim());
  if (cleaned.some((o) => !o)) reasons.push('Hay opciones vacías');

  const norm = cleaned.map(normalizeOption);
  if (new Set(norm).size !== norm.length) reasons.push('Hay opciones duplicadas');

  if (!Number.isInteger(answer) || answer < 0 || answer >= cleaned.length) {
    reasons.push('Índice de respuesta fuera de rango');
    return { ok: false, reasons };
  }

  const correct = cleaned[answer] ?? '';
  const correctNorm = norm[answer] ?? '';
  const others = cleaned.filter((_, i) => i !== answer);

  // La correcta no debe delatarse por ser mucho más larga que el resto.
  const otherLens = others.map((o) => o.length).filter((n) => n > 0);
  if (otherLens.length) {
    const sorted = [...otherLens].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const correctLen = correct.length;
    if (correctLen > 40 && correctLen > median * 1.8) {
      reasons.push('La opción correcta es demasiado más larga que las demás');
    }
  }

  // Cercanía numérica: si la correcta es un número, los distractores también.
  const correctNumber = toNumber(correct);
  if (correctNumber !== null) {
    const numericOthers = others
      .map((o) => toNumber(o))
      .filter((v): v is number => v !== null);
    if (numericOthers.length < 2) {
      reasons.push('Si la respuesta es numérica, los distractores también deben serlo');
    } else {
      const maxDiff = Math.max(...numericOthers.map((v) => Math.abs(v - correctNumber)));
      if (Math.abs(correctNumber) > 0 && maxDiff > Math.abs(correctNumber) * 100) {
        reasons.push('Los valores numéricos están a órdenes de magnitud muy distintos');
      }
    }
  }

  if (others.some((o) => normalizeOption(o) === correctNorm)) {
    reasons.push('Un distractor repite la respuesta correcta');
  }

  return { ok: reasons.length === 0, reasons };
}

function randomIndex(max: number): number {
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return max > 0 ? buffer[0] % max : 0;
}

/**
 * Posiciones (0..3) equilibradas y en orden aleatorio para `count` preguntas.
 * Garantiza que la respuesta correcta no se concentre en una sola letra.
 */
export function balancedPositions(count: number): number[] {
  const total = Math.max(0, Math.floor(count));
  if (total === 0) return [];
  const pool: number[] = [];
  for (let i = 0; i < total; i++) pool.push(i % 4);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}

/** Mueve la opción correcta a `target` intercambiándola y remapea el índice. */
export function moveCorrectOption(
  options: string[],
  answer: number,
  target: number
): { options: string[]; answer: number } {
  const len = options.length;
  if (len === 0 || !Number.isInteger(answer) || answer < 0 || answer >= len) {
    return { options: [...options], answer };
  }
  const dest = ((target % len) + len) % len;
  if (dest === answer) return { options: [...options], answer };

  const copy = [...options];
  [copy[answer], copy[dest]] = [copy[dest], copy[answer]];
  return { options: copy, answer: dest };
}
