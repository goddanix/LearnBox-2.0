import { CardsView } from "@/components/cards/cards-view";

export const dynamic = "force-dynamic";

/**
 * Cards (Learnbox 2.0, 2026-11): every card of every course and subdeck — searched with Anki's search line, sorted, looked at and
 * edited. `?q=<search line>` opens with that search (the screen keeps the address in step with it).
 */
export default async function CardsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
	const { q } = await searchParams;
	return <CardsView initialQuery={typeof q === "string" ? q : ""} />;
}
