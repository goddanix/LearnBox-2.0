"use client";

import { useCallback, useId, useRef, useState } from "react";
import { ArchiveRestoreIcon, ChevronDownIcon, Trash2Icon } from "lucide-react";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { Button } from "@/components/ui/button";
import { examLabel } from "@/components/today/course-style";
import { IMPORTANCE_CHOICES } from "@/src/core";
import type { CardFacetCourse } from "@/src/core";
import { TagInput } from "./tag-input";

const panelClass = "absolute left-0 top-full z-30 mt-1 rounded-lg border bg-popover p-2 text-sm shadow-lg";
const fieldClass = "h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** One button of the bar with the panel it opens: a click outside or Escape closes it (and only it). */
function Pop({ label, testid, disabled, children }: { label: string; testid: string; disabled: boolean; children: (close: () => void) => React.ReactNode }) {
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLDivElement>(null);
	const close = useCallback(() => setOpen(false), []);
	usePopoverDismiss(root, open, close);
	return (
		<div ref={root} className="relative">
			<Button variant="ghost" size="sm" disabled={disabled} aria-expanded={open} aria-haspopup="true" data-testid={testid} onClick={() => setOpen((v) => !v)} className="h-7 gap-1 px-2 text-xs">
				{label}
				<ChevronDownIcon className="size-3" />
			</Button>
			{open && children(close)}
		</div>
	);
}

function MenuItem({ testid, onClick, children }: { testid: string; onClick: () => void; children: React.ReactNode }) {
	return (
		<button type="button" role="menuitem" data-testid={testid} onClick={onClick} className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent">
			{children}
		</button>
	);
}

/**
 * What can be done to the selected cards at once: move them, add or remove tags, add them to exams or take them out (2026-12), pause / resume /
 * bury / archive (the Status menu), set the importance, delete.
 * It only collects the choice; the parent sends it (with the selected ids) and says what happened. Delete asks first (the parent's dialog).
 * It is always there — with nothing selected its buttons are off — so the table does not jump down by a row the moment a card is clicked.
 */
export function CardsBulkBar({
	count,
	courses,
	selectedCourses = [],
	defaultCourseId,
	tagSuggestions,
	busy,
	onRun,
	onDelete,
	deletedCount = 0,
	onRestoreDeleted,
	onPurgeDeleted,
}: {
	count: number;
	courses: readonly CardFacetCourse[];
	/** The courses of the selected cards (their exams are what "Exams" offers). */
	selectedCourses?: readonly CardFacetCourse[];
	defaultCourseId: string | null;
	tagSuggestions: readonly string[];
	busy: boolean;
	onRun: (body: Record<string, unknown>) => void;
	onDelete: () => void;
	/** How many of the selected cards wait in Deleted (2026-12): with any, the bar offers only Restore and Delete for good, for those cards. */
	deletedCount?: number;
	onRestoreDeleted?: () => void;
	onPurgeDeleted?: () => void;
}) {
	const off = busy || count === 0;
	if (deletedCount > 0) {
		return (
			<div role="toolbar" aria-label="Actions on the selected cards" data-testid="cards-bulk" className="flex flex-wrap items-center gap-0.5 border-b px-2 py-1">
				<span className="shrink-0 whitespace-nowrap px-1 text-xs text-muted-foreground">{deletedCount === 1 ? "1 card in Deleted:" : `${deletedCount} cards in Deleted:`}</span>
				<Button variant="ghost" size="sm" disabled={busy} data-testid="cards-bulk-restore-deleted" onClick={onRestoreDeleted} className="h-7 gap-1 px-2 text-xs">
					<ArchiveRestoreIcon className="size-3.5" /> Restore
				</Button>
				<Button variant="ghost" size="sm" disabled={busy} data-testid="cards-bulk-purge" onClick={onPurgeDeleted} className="ml-auto h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive">
					<Trash2Icon className="size-3.5" /> Delete for good
				</Button>
			</div>
		);
	}
	return (
		<div role="toolbar" aria-label="Actions on the selected cards" data-testid="cards-bulk" className="flex flex-wrap items-center gap-0.5 border-b px-2 py-1">
			<span className="shrink-0 whitespace-nowrap px-1 text-xs text-muted-foreground">{count === 0 ? "No cards selected" : count === 1 ? "1 card:" : `${count} cards:`}</span>
			<Pop label="Move" testid="cards-bulk-move" disabled={off}>
				{(close) => <MovePanel courses={courses} defaultCourseId={defaultCourseId} onMove={(course, subdeck) => { close(); onRun({ action: "move", course, subdeck }); }} />}
			</Pop>
			<Pop label="Tags" testid="cards-bulk-tags" disabled={off}>
				{(close) => <TagsPanel suggestions={tagSuggestions} count={count} onRun={(action, tags) => { close(); onRun({ action, tags }); }} />}
			</Pop>
			<Pop label="Exams" testid="cards-bulk-exams" disabled={off}>
				{(close) => <ExamsPanel courses={selectedCourses} count={count} onRun={(action, exams) => { close(); onRun({ action, exams }); }} />}
			</Pop>
			<Pop label="Status" testid="cards-bulk-status" disabled={off}>
				{(close) => (
					<div role="menu" aria-label="Status" className={`${panelClass} w-52 p-1`}>
						<MenuItem testid="cards-bulk-suspend" onClick={() => { close(); onRun({ action: "suspend" }); }}>Pause</MenuItem>
						<MenuItem testid="cards-bulk-unsuspend" onClick={() => { close(); onRun({ action: "unsuspend" }); }}>Resume</MenuItem>
						<MenuItem testid="cards-bulk-bury" onClick={() => { close(); onRun({ action: "bury" }); }}>Bury until tomorrow</MenuItem>
						<MenuItem testid="cards-bulk-unbury" onClick={() => { close(); onRun({ action: "unbury" }); }}>Unbury</MenuItem>
						<div className="my-1 border-t border-border/60" aria-hidden="true" />
						<MenuItem testid="cards-bulk-archive" onClick={() => { close(); onRun({ action: "archive" }); }}>
							<span className="flex-1">Archive</span>
							<span className="text-xs text-muted-foreground">not deleted</span>
						</MenuItem>
						{/* cards found with is:archived (2026-12) come back from here */}
						<MenuItem testid="cards-bulk-unarchive" onClick={() => { close(); onRun({ action: "unarchive" }); }}>
							<span className="flex-1">Restore</span>
							<span className="text-xs text-muted-foreground">from the archive</span>
						</MenuItem>
					</div>
				)}
			</Pop>
			<Pop label="Importance" testid="cards-bulk-importance" disabled={off}>
				{(close) => (
					<div role="menu" aria-label="Importance" className={`${panelClass} w-52 p-1`}>
						{IMPORTANCE_CHOICES.map((c) => (
							<MenuItem key={c.value} testid={`cards-bulk-importance-${c.value}`} onClick={() => { close(); onRun({ action: "importance", importance: c.value }); }}>
								<span className="flex-1">{c.label}</span>
								<span className="text-xs text-muted-foreground">{c.hint.split(" · ")[0]}</span>
							</MenuItem>
						))}
					</div>
				)}
			</Pop>
			<Button variant="ghost" size="sm" disabled={off} data-testid="cards-bulk-delete" onClick={onDelete} className="ml-auto h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive">
				<Trash2Icon className="size-3.5" /> Delete
			</Button>
		</div>
	);
}

function MovePanel({ courses, defaultCourseId, onMove }: { courses: readonly CardFacetCourse[]; defaultCourseId: string | null; onMove: (course: string, subdeck: string) => void }) {
	const [courseId, setCourseId] = useState(courses.some((c) => c.id === defaultCourseId) ? (defaultCourseId as string) : (courses[0]?.id ?? ""));
	const [subdeck, setSubdeck] = useState("");
	const listId = useId();
	const subdecks = courses.find((c) => c.id === courseId)?.subdecks.map((s) => s.name) ?? [];
	return (
		<div role="dialog" aria-label="Move the cards" data-testid="cards-bulk-move-panel" className={`${panelClass} flex w-72 flex-col gap-2`}>
			<label className="flex flex-col gap-1">
				<span className="text-xs uppercase tracking-widest text-muted-foreground">Course</span>
				<select
					value={courseId}
					onChange={(e) => {
						setCourseId(e.target.value);
						setSubdeck("");
					}}
					data-testid="cards-bulk-course"
					className={fieldClass}
				>
					{courses.map((c) => (
						<option key={c.id} value={c.id}>
							{c.name}
						</option>
					))}
				</select>
			</label>
			<label className="flex flex-col gap-1">
				<span className="text-xs uppercase tracking-widest text-muted-foreground">Subdeck</span>
				<input type="text" value={subdeck} list={listId} onChange={(e) => setSubdeck(e.target.value)} placeholder="None" spellCheck={false} data-testid="cards-bulk-subdeck" className={fieldClass} />
				<datalist id={listId}>
					{subdecks.map((s) => (
						<option key={s} value={s} />
					))}
				</datalist>
			</label>
			<Button size="sm" disabled={courseId === ""} data-testid="cards-bulk-move-go" onClick={() => onMove(courseId, subdeck.trim())}>
				Move
			</Button>
		</div>
	);
}

function TagsPanel({ suggestions, count, onRun }: { suggestions: readonly string[]; count: number; onRun: (action: "tags-add" | "tags-remove", tags: string[]) => void }) {
	const [tags, setTags] = useState<string[]>([]);
	const of = count === 1 ? "this card" : `${count} cards`;
	return (
		<div role="dialog" aria-label="Tags of the cards" data-testid="cards-bulk-tags-panel" className={`${panelClass} flex w-80 flex-col gap-2`}>
			<TagInput tags={tags} onChange={setTags} suggestions={suggestions} />
			<div className="flex gap-2">
				<Button size="sm" className="flex-1" disabled={tags.length === 0} data-testid="cards-bulk-tags-add" onClick={() => onRun("tags-add", tags)}>
					Add to {of}
				</Button>
				<Button size="sm" variant="outline" className="flex-1" disabled={tags.length === 0} data-testid="cards-bulk-tags-remove" onClick={() => onRun("tags-remove", tags)}>
					Remove
				</Button>
			</div>
		</div>
	);
}

/** The exams of the selected cards' courses, ticked to add the cards to them or take them out (only their own: those from a PDF or lesson stay). */
function ExamsPanel({ courses, count, onRun }: { courses: readonly CardFacetCourse[]; count: number; onRun: (action: "exams-add" | "exams-remove", exams: string[]) => void }) {
	const [picked, setPicked] = useState<string[]>([]);
	const of = count === 1 ? "this card" : `${count} cards`;
	const withExams = courses.filter((c) => c.exams.length > 0);
	const toggle = (id: string, on: boolean) => setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)));
	return (
		<div role="dialog" aria-label="Exams of the cards" data-testid="cards-bulk-exams-panel" className={`${panelClass} flex w-80 flex-col gap-2`}>
			{withExams.length === 0 && <p className="text-xs text-muted-foreground" data-testid="cards-bulk-exams-none">The courses of these cards have no exams yet. Add one on the course page.</p>}
			{withExams.map((c) => (
				<div key={c.id} className="flex flex-col gap-1">
					{withExams.length > 1 && <span className="text-xs uppercase tracking-widest text-muted-foreground">{c.name}</span>}
					{c.exams.map((e) => (
						<label key={e.id} className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-0.5 hover:bg-accent">
							<input type="checkbox" className="size-4" checked={picked.includes(e.id)} onChange={(ev) => toggle(e.id, ev.target.checked)} data-testid="cards-bulk-exam" data-exam={e.id} />
							<span className="flex-1 truncate">{e.name}</span>
							<span className="text-xs text-muted-foreground">{examLabel(e.date)}</span>
						</label>
					))}
				</div>
			))}
			{withExams.length > 0 && (
				<>
					<div className="flex gap-2">
						<Button size="sm" className="flex-1" disabled={picked.length === 0} data-testid="cards-bulk-exams-add" onClick={() => onRun("exams-add", picked)}>
							Add {of}
						</Button>
						<Button size="sm" variant="outline" className="flex-1" disabled={picked.length === 0} data-testid="cards-bulk-exams-remove" onClick={() => onRun("exams-remove", picked)}>
							Take out
						</Button>
					</div>
					<p className="text-xs text-muted-foreground">Cards keep the exams of the PDF or lesson they were made from.</p>
				</>
			)}
		</div>
	);
}
