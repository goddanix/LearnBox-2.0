"use client";

import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { changedFields, FieldsEditor } from "@/components/study/fields-editor";
import { IMPORTANCE_CHOICES, importanceOf } from "@/src/core";
import type { CardDetail, CardFacetCourse, Importance } from "@/src/core";
import { TagInput } from "./tag-input";

/** What the editor sends: only what the learner changed. `course` / `subdeck` as the server reads them (subdeck "" = none). */
export interface CardChanges {
	fields?: Record<string, string>;
	tags?: string[];
	course?: string;
	subdeck?: string;
	importance?: Importance;
	/** The card's own exams, the whole list (those from its PDF or lesson are not its own). */
	exams?: string[];
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The card's own exams (an exam it also has from its PDF or lesson counts as inherited: it cannot be taken out here). */
export const ownExams = (card: CardDetail): string[] => card.exams.filter((e) => !e.inherited).map((e) => e.id);

/** The changes between the saved card and what the learner has typed, or null when there are none. */
export function cardChanges(
	card: CardDetail,
	draft: { fields: Record<string, string>; tags: readonly string[]; courseId: string; subdeck: string; importance: Importance | "mixed"; exams?: readonly string[] },
): CardChanges | null {
	const out: CardChanges = {};
	const fields = changedFields(card.fields, draft.fields);
	if (Object.keys(fields).length > 0) out.fields = fields;
	if (!sameList(card.tags, draft.tags)) out.tags = [...draft.tags];
	const subdeck = draft.subdeck.trim();
	if (draft.courseId !== card.courseId) {
		// a move to another course says its subdeck too (the old name may mean nothing there)
		out.course = draft.courseId;
		out.subdeck = subdeck;
	} else if (subdeck !== card.subdeck) {
		out.subdeck = subdeck;
	}
	if (draft.importance !== "mixed" && draft.importance !== importanceOf(card)) out.importance = draft.importance;
	if (draft.exams !== undefined) {
		// in another course the card leaves its exams anyway: only exams of the new course need saying
		const moved = draft.courseId !== card.courseId;
		if (moved ? draft.exams.length > 0 : !sameList([...ownExams(card)].sort(), [...draft.exams].sort())) out.exams = [...draft.exams];
	}
	return Object.keys(out).length > 0 ? out : null;
}

const selectClass = "h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

/**
 * The right pane's editor for ONE card: its fields (HTML, as stored — an edit also changes the other cards of the same note), tags, course
 * and subdeck, importance, exams (its own ones; those from its PDF or lesson are shown grey and stay). One draft, one Save: only what changed is sent. Escape (or Revert) takes the draft back to the saved card,
 * ⌘/Ctrl+Enter saves. A draft is not kept when another card is selected — the parent mounts this once per card and version.
 */
export function CardEditorPanel({
	card,
	courses,
	tagSuggestions,
	busy,
	error,
	onSave,
}: {
	card: CardDetail;
	courses: readonly CardFacetCourse[];
	tagSuggestions: readonly string[];
	busy: boolean;
	error: string | null;
	onSave: (changes: CardChanges) => void;
}) {
	const [fields, setFields] = useState<Record<string, string>>(card.fields);
	const [tags, setTags] = useState<string[]>(card.tags);
	const [courseId, setCourseId] = useState(card.courseId);
	const [subdeck, setSubdeck] = useState(card.subdeck);
	const [importance, setImportance] = useState<Importance | "mixed">(importanceOf(card));
	const [exams, setExams] = useState<string[]>(ownExams(card));
	const subdeckList = useId();

	const changes = cardChanges(card, { fields, tags, courseId, subdeck, importance, exams });
	const save = () => {
		if (changes && !busy) onSave(changes);
	};
	const revert = () => {
		setFields(card.fields);
		setTags(card.tags);
		setCourseId(card.courseId);
		setSubdeck(card.subdeck);
		setImportance(importanceOf(card));
		setExams(ownExams(card));
	};

	// the course list always has the card's own course, even before the counters have loaded
	const choices = useMemo(() => (courses.some((c) => c.id === card.courseId) ? courses : [{ id: card.courseId, name: card.course, color: "", total: 0, subdecks: [], unfiled: 0, exams: card.examChoices }, ...courses]), [courses, card.courseId, card.course, card.examChoices]);
	const subdecks = choices.find((c) => c.id === courseId)?.subdecks.map((s) => s.name) ?? [];
	// the exams of the course the card is (to be) in; the inherited ones only while it stays in its course
	const inherited = courseId === card.courseId ? card.exams.filter((e) => e.inherited) : [];
	const examOptions = (courseId === card.courseId ? card.examChoices : (choices.find((c) => c.id === courseId)?.exams ?? [])).filter((e) => !inherited.some((i) => i.id === e.id));
	// an own exam that is archived is no choice any more, but the card stays in it until unticked
	const archivedOwn = courseId === card.courseId ? card.exams.filter((e) => !e.inherited && !examOptions.some((o) => o.id === e.id)) : [];

	return (
		<section
			aria-label="Edit the card"
			data-testid="card-editor"
			className="flex flex-col gap-3"
			onKeyDown={(e) => {
				if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
					e.preventDefault();
					save();
				} else if (e.key === "Escape" && changes) {
					// one Esc, one layer: it takes the draft back and goes no further
					e.preventDefault();
					e.stopPropagation();
					revert();
				}
			}}
		>
			<FieldsEditor names={Object.keys(card.fields)} draft={fields} onChange={(name, value) => setFields((f) => ({ ...f, [name]: value }))} testPrefix="card-field" />
			<p className="-mt-1 text-xs text-muted-foreground" data-testid="card-editor-note">
				{card.siblings > 0 ? `Fields also change the ${card.siblings} other card${card.siblings === 1 ? "" : "s"} of this note.` : "Only this card has these fields."}
			</p>

			<div className="flex flex-col gap-1">
				<span className="text-xs uppercase tracking-widest text-muted-foreground">Tags</span>
				<TagInput tags={tags} onChange={setTags} suggestions={tagSuggestions} />
			</div>

			<div className="grid grid-cols-2 gap-2">
				<label className="flex flex-col gap-1">
					<span className="text-xs uppercase tracking-widest text-muted-foreground">Course</span>
					<select
						value={courseId}
						onChange={(e) => {
							setCourseId(e.target.value);
							// the subdeck and the exams of the course the card was in mean nothing in another one
							setSubdeck(e.target.value === card.courseId ? card.subdeck : "");
							setExams(e.target.value === card.courseId ? ownExams(card) : []);
						}}
						data-testid="card-course"
						className={selectClass}
					>
						{choices.map((c) => (
							<option key={c.id} value={c.id}>
								{c.name}
							</option>
						))}
					</select>
				</label>
				<label className="flex flex-col gap-1">
					<span className="text-xs uppercase tracking-widest text-muted-foreground">Subdeck</span>
					<input
						type="text"
						value={subdeck}
						list={subdeckList}
						onChange={(e) => setSubdeck(e.target.value)}
						placeholder="None"
						spellCheck={false}
						data-testid="card-subdeck"
						className={selectClass}
					/>
					<datalist id={subdeckList}>
						{subdecks.map((s) => (
							<option key={s} value={s} />
						))}
					</datalist>
				</label>
			</div>

			<div className="flex flex-col gap-1" role="group" aria-label="Exams" data-testid="card-exams">
				<span className="text-xs uppercase tracking-widest text-muted-foreground">Exams</span>
				{inherited.length + examOptions.length + archivedOwn.length === 0 && <span className="text-xs text-muted-foreground">This course has no exams.</span>}
				{inherited.map((e) => (
					<label key={e.id} className="flex items-center gap-2 text-sm text-muted-foreground" title="From the PDF or lesson the card was made from: change it there" data-testid="card-exam-inherited">
						<input type="checkbox" className="size-4" checked disabled />
						<span className="truncate">{e.name}</span>
						<span className="shrink-0 text-xs">from {e.from}</span>
					</label>
				))}
				{[...archivedOwn, ...examOptions].map((e) => (
					<label key={e.id} className="flex cursor-pointer items-center gap-2 text-sm">
						<input
							type="checkbox"
							className="size-4"
							checked={exams.includes(e.id)}
							onChange={(ev) => setExams((list) => (ev.target.checked ? [...list, e.id] : list.filter((id) => id !== e.id)))}
							data-testid="card-exam"
							data-exam={e.id}
						/>
						<span className="truncate">{e.name}</span>
					</label>
				))}
			</div>

			<label className="flex flex-col gap-1">
				<span className="text-xs uppercase tracking-widest text-muted-foreground">Importance</span>
				<select value={importance} onChange={(e) => setImportance(e.target.value as Importance)} data-testid="card-importance" className={selectClass}>
					{importance === "mixed" && (
						<option value="mixed" disabled>
							{`Mixed — tier ${card.tier ?? "none"}${card.core ? ", core" : ""}`}
						</option>
					)}
					{IMPORTANCE_CHOICES.map((c) => (
						<option key={c.value} value={c.value} title={c.hint}>
							{c.label}
						</option>
					))}
				</select>
			</label>

			{error && (
				<p role="alert" data-testid="card-editor-error" className="rounded-md border border-red-500/40 p-2 text-xs text-red-400">
					{error}
				</p>
			)}
			<div className="sticky bottom-0 -mx-3 -mb-3 flex items-center gap-2 border-t bg-background px-3 py-2">
				<span className="flex-1 text-xs text-muted-foreground" data-testid="card-editor-state">
					{changes ? "Unsaved changes" : ""}
				</span>
				<Button variant="ghost" size="sm" disabled={!changes || busy} onClick={revert} data-testid="card-revert">
					Revert
				</Button>
				<Button size="sm" disabled={!changes || busy} onClick={save} data-testid="card-save">
					Save
				</Button>
			</div>
		</section>
	);
}
