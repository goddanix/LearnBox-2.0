import { CardPageView } from "@/components/cards/card-page-view";

export const dynamic = "force-dynamic";

/**
 * Page view (Learnbox 2.0, 2026-11): one PDF page of a Create job with the boxes of its cards and the cards beside it.
 * `?job=<job id>&page=<n>` — the Cards screen links here from a card that was made from a PDF page.
 */
export default async function CardPageViewPage({ searchParams }: { searchParams: Promise<{ job?: string; page?: string }> }) {
	const { job, page } = await searchParams;
	const n = Number(page);
	if (typeof job !== "string" || job === "" || !Number.isInteger(n) || n < 1) {
		return <p className="p-6 text-sm text-muted-foreground">Open a card that was made from a PDF page and choose “Open page view”.</p>;
	}
	return <CardPageView jobId={job} initialPage={n} />;
}
