"use client";

import { CalendarIcon } from "lucide-react";
import { examLabel } from "@/components/today/course-style";
import type { StudyExamChoice } from "@/src/core";

/**
 * The exams a PDF or a lesson is for (Learnbox 2.0, 2026-12): one small checkbox per exam of its course, next to its course and subdeck.
 * Ticking one sends the whole new list; the cards made from the PDF or lesson follow. Renders nothing when the course has no exams.
 */
export function ExamPicks({
	choices,
	value,
	disabled = false,
	onChange,
	testid = "exam-picks",
}: {
	choices: readonly StudyExamChoice[];
	value: readonly string[];
	disabled?: boolean;
	onChange: (exams: string[]) => void;
	testid?: string;
}) {
	if (choices.length === 0) return null;
	const toggle = (id: string, on: boolean) => onChange(on ? [...value.filter((v) => v !== id), id] : value.filter((v) => v !== id));
	return (
		<span role="group" aria-label="Exams" data-testid={testid} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
			<CalendarIcon aria-hidden="true" className="size-3.5" />
			{choices.map((e) => (
				<label key={e.id} title={`${e.name} · ${examLabel(e.date)}`} className="flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground">
					<input
						type="checkbox"
						className="size-3.5"
						checked={value.includes(e.id)}
						disabled={disabled}
						onChange={(ev) => toggle(e.id, ev.target.checked)}
						data-testid={`${testid}-box`}
						data-exam={e.id}
					/>
					<span className="max-w-[12rem] truncate">{e.name}</span>
				</label>
			))}
		</span>
	);
}
