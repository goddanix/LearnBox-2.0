import { QuizView } from "@/components/quiz/quiz-view";

export const dynamic = "force-dynamic";

/** One practice quiz run: the questions one by one, then the score (Learnbox 2.0, 2026-11, workflow slice 3). */
export default async function QuizPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return <QuizView runId={id} />;
}
