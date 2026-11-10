"use client";

import { useState } from "react";
import { PlusIcon } from "lucide-react";
import { STUDY_CHANGED } from "@/components/settings/study-section.tsx";
import { studyApi as api, postJson } from "@/components/study/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { StudyCourse } from "@/src/core";

/**
 * A name and "Add course" (Learnbox 2.0, 2026-11): the one place a course is made from the new layout — the sidebar's
 * "+ Course" and the Today page's empty state use it. The exam date, buffer and colour are set on the course's own page,
 * which `onCreated` usually opens. The study screens hear about the new course through the study-changed event.
 */
export function NewCourseForm({ onCreated, autoFocus = false }: { onCreated: (course: StudyCourse) => void; autoFocus?: boolean }) {
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function add() {
		const clean = name.trim();
		if (!clean) return;
		setBusy(true);
		setError(null);
		try {
			const { course } = await api<{ course: StudyCourse }>("/api/study/courses", postJson({ name: clean }));
			setName("");
			window.dispatchEvent(new Event(STUDY_CHANGED));
			onCreated(course);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<form
			className="flex flex-col gap-1.5"
			data-testid="new-course-form"
			onSubmit={(e) => {
				e.preventDefault();
				void add();
			}}
		>
			<div className="flex items-center gap-2">
				<Input
					type="text"
					value={name}
					onChange={(e) => setName(e.target.value)}
					placeholder="e.g. Cardiology"
					maxLength={80}
					autoFocus={autoFocus}
					aria-label="Name of the new course"
					data-testid="new-course-name"
				/>
				<Button type="submit" size="sm" variant="outline" disabled={busy || !name.trim()} data-testid="new-course-add">
					<PlusIcon /> Add
				</Button>
			</div>
			{error && (
				<p className="text-xs text-red-400" role="alert" data-testid="new-course-error">
					{error}
				</p>
			)}
		</form>
	);
}
