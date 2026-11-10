import { QuizStart } from "@/components/quiz/quiz-start";

export const dynamic = "force-dynamic";

/** The start panel of a practice quiz for a course (Learnbox 2.0, 2026-11, workflow slice 3): what to practice and how many questions. */
export default async function NewQuizPage({ searchParams }: { searchParams: Promise<{ course?: string }> }) {
	const { course } = await searchParams;
	return <QuizStart courseId={course ?? ""} />;
}
