/**
 * Runs once when the Next server starts. Courses that still carry a date get it changed into an exam, once (2026-12,
 * src/server/exam-migration.ts). Phone access (Learnbox 2.0, Slice 10): if the learner left it switched on,
 * bring the gateway up with the app. Node runtime only — the gateway is a plain TCP listener.
 */
export async function register(): Promise<void> {
	if (process.env.NEXT_RUNTIME !== "nodejs") return;
	const { migrateStoredCourseDates } = await import("./src/server/exam-migration.ts");
	await migrateStoredCourseDates();
	const { mobile } = await import("./src/server/mobile.ts");
	await mobile()
		.resume()
		.catch((e: unknown) => console.warn(`[mobile] gateway did not start: ${e instanceof Error ? e.message : String(e)}`));
}
