// Lo que `wrangler types` no puede ver y por eso no está en
// worker-configuration.d.ts (ese archivo se regenera: no lo edites a mano).
//
// - Los secretos (`wrangler secret put`): no están en wrangler.toml y no hay
//   .dev.vars en el repo. Si se añade uno nuevo, se declara aquí.
// - La forma del RPC de Mirai Assistant: wrangler solo sabe que MIRAI es un
//   Service, no qué métodos expone PersonajeRPC. Contrato completo en Mirai
//   Assistant: shared/asistente/personaje.ts.

// Migraciones de esquema perezosas de router.ts: se ejecutan una vez por isolate.
declare var _migratedSubmissionType: boolean | undefined;
declare var _migratedReportsSection: boolean | undefined;
declare var _migratedMessagesReasoning: boolean | undefined;
declare var _migratedMessagesImages: boolean | undefined;
declare var _migratedClassroomTables: boolean | undefined;
declare var _migratedAssignmentPublishing: boolean | undefined;
declare var _migratedMembershipTimestamps: boolean | undefined;

interface MiraiPersonaje {
  identidad: string;
  conducta: string;
  conocimiento?: string;
}

interface Env {
  DEEPSEEK_API_KEY: string;
  PRUNA_API_KEY: string;
  EXA_API_KEY: string;
  FIRECRAWL_API_KEY: string;
  GOOGLE_MAPS_KEY: string;
  VAPID_PRIVATE_KEY: string;
  VAPID_SUBJECT?: string;

  MIRAI: Fetcher & { personaje(): Promise<MiraiPersonaje> };

  // Añadido a mano: `wrangler types` lo genera en worker-configuration.d.ts,
  // pero ese archivo se regenera. Ver wrangler.toml (GAME_ROOM / GameRoom).
  GAME_ROOM: DurableObjectNamespace;
  UNO_ROOM: DurableObjectNamespace;
  SCRABBLE_ROOM: DurableObjectNamespace;
}
