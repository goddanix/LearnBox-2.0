"use client";

import { useState } from "react";
import Link from "next/link";
import { CheckIcon, ChevronRightIcon, PencilIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { patchJson, studyApi as api } from "@/components/study/api";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { inactiveAfter } from "@/src/core";
import type { StudySubdeck, SubdeckChange } from "@/src/core";

/**
 * A course's subdecks with a check box each (Learnbox 2.0, 2026-11): a subdeck that is switched off
 * leaves the review queue, the new-cards plan, the weak spots and the widget — its cards and
 * history stay, and the phone keeps its own choice. The choice is saved per course, on the Mac.
 * Shared by the Study start page and the Courses panel; `onChanged` asks the parent to reload (the
 * counts of the course change with the switches).
 *
 * Collapsed it shows the count ("Subdecks · 6 · 1 off"), so a switched-off subdeck is never hidden.
 */
export function SubdeckList({
	courseId,
	subdecks,
	onChanged,
	defaultOpen = false,
	withLessons = false,
	noLessonLinks = false,
}: {
	courseId: string;
	subdecks: readonly StudySubdeck[];
	onChanged: () => void;
	defaultOpen?: boolean;
	/** The course page (2026-11): a "Lesson" button, rename (and delete, while empty) on every subdeck, and a "New subdeck" field under the list. */
	withLessons?: boolean;
	/** The course is in the archive (2026-12): no "Lesson" link, nothing new to start there. */
	noLessonLinks?: boolean;
}) {
	const [open, setOpen] = useState(defaultOpen);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [newName, setNewName] = useState("");
	const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null);
	if (subdecks.length === 0 && !withLessons) return null;
	const off = subdecks.filter((s) => !s.active).length;

	async function apply(change: SubdeckChange) {
		setBusy(true);
		setError(null);
		try {
			await api(`/api/study/courses/${encodeURIComponent(courseId)}`, patchJson({ inactiveTopics: inactiveAfter(subdecks, change) }));
			onChanged();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	/** One PATCH with a subdeck change (rename / delete); the server's refusal (a name that exists, a subdeck with cards) is shown as it is. */
	async function change(body: object, done?: () => void) {
		setBusy(true);
		setError(null);
		try {
			await api(`/api/study/courses/${encodeURIComponent(courseId)}`, patchJson(body));
			done?.();
			onChanged();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	async function addSubdeck() {
		const name = newName.trim();
		if (!name) return;
		setBusy(true);
		setError(null);
		try {
			await api(`/api/study/courses/${encodeURIComponent(courseId)}`, patchJson({ addSubdeck: name }));
			setNewName("");
			onChanged();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="flex flex-col gap-1 border-t px-4 py-2 text-xs" data-testid="subdeck-list">
			<div className="flex items-center gap-2">
				<button
					type="button"
					data-testid="subdeck-toggle-open"
					aria-expanded={open}
					onClick={() => setOpen((v) => !v)}
					className="flex items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground"
				>
					<ChevronRightIcon aria-hidden="true" className={cn("size-3 transition-transform", open && "rotate-90")} />
					Subdecks · {subdecks.length}
					{off > 0 && (
						<span data-testid="subdeck-off-count" className="text-amber-400">
							{" "}
							· {off} off
						</span>
					)}
				</button>
				{open && off > 0 && (
					<button
						type="button"
						data-testid="subdeck-all"
						disabled={busy}
						onClick={() => void apply({ kind: "all" })}
						className="ml-auto text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
					>
						Switch all on
					</button>
				)}
			</div>
			{open && (
				<>
					<ul className="flex flex-col gap-0.5">
						{subdecks.map((s) => (
							<li key={s.name} data-testid="subdeck-row" data-active={s.active ? "true" : "false"} className="flex items-center gap-2">
								{renaming?.from === s.name ? (
									<form
										className="flex min-w-0 flex-1 items-center gap-1.5"
										data-testid="subdeck-rename"
										onSubmit={(e) => {
											e.preventDefault();
											const to = renaming.to.trim();
											if (!to || to === s.name) return setRenaming(null);
											void change({ renameSubdeck: { from: s.name, to } }, () => setRenaming(null));
										}}
									>
										<Input type="text" value={renaming.to} onChange={(e) => setRenaming({ from: s.name, to: e.target.value })} maxLength={80} aria-label={`New name of ${s.name}`} autoFocus className="h-7 text-xs" data-testid="subdeck-rename-input" />
										<button type="submit" disabled={busy} title="Save the name" aria-label="Save the name" data-testid="subdeck-rename-save" className="shrink-0 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40">
											<CheckIcon aria-hidden="true" className="size-3.5" />
										</button>
										<button type="button" title="Cancel" aria-label="Cancel" data-testid="subdeck-rename-cancel" onClick={() => setRenaming(null)} className="shrink-0 text-muted-foreground transition-colors hover:text-foreground">
											<XIcon aria-hidden="true" className="size-3.5" />
										</button>
									</form>
								) : (
								<label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
									<input
										type="checkbox"
										data-testid="subdeck-check"
										checked={s.active}
										disabled={busy}
										onChange={() => void apply({ kind: "toggle", name: s.name })}
										className="shrink-0"
									/>
									<span className={cn("min-w-0 flex-1 truncate", s.active ? "text-foreground/80" : "text-muted-foreground line-through")}>{s.name}</span>
								</label>
								)}
								<span className="shrink-0 tabular-nums text-muted-foreground">
									{s.total} {s.total === 1 ? "card" : "cards"}
									{s.unseen > 0 && ` · ${s.unseen} new`}
								</span>
								{withLessons && !noLessonLinks && (
									<Link
										href={`/chat/new?course=${encodeURIComponent(courseId)}&subdeck=${encodeURIComponent(s.name)}`}
										data-testid="subdeck-lesson"
										title="Start a lesson on this subdeck"
										className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
									>
										Lesson
									</Link>
								)}
								{withLessons && renaming?.from !== s.name && (
									<button
										type="button"
										data-testid="subdeck-rename-open"
										disabled={busy}
										title="Rename this subdeck (its cards and its switch move with it)"
										aria-label={`Rename ${s.name}`}
										onClick={() => setRenaming({ from: s.name, to: s.name })}
										className="shrink-0 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
									>
										<PencilIcon aria-hidden="true" className="size-3" />
									</button>
								)}
								{withLessons && s.total === 0 && (
									<button
										type="button"
										data-testid="subdeck-delete"
										disabled={busy}
										title="Delete this empty subdeck"
										aria-label={`Delete ${s.name}`}
										onClick={() => void change({ deleteSubdeck: s.name })}
										className="shrink-0 text-muted-foreground transition-colors hover:text-red-400 disabled:opacity-40"
									>
										<Trash2Icon aria-hidden="true" className="size-3" />
									</button>
								)}
								<button
									type="button"
									data-testid="subdeck-only"
									disabled={busy || (s.active && off === subdecks.length - 1)}
									title="Learn only this subdeck"
									onClick={() => void apply({ kind: "only", name: s.name })}
									className="shrink-0 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
								>
									Only
								</button>
							</li>
						))}
					</ul>
					{withLessons && (
						<form
							className="flex items-center gap-2 pt-1"
							data-testid="subdeck-new"
							onSubmit={(e) => {
								e.preventDefault();
								void addSubdeck();
							}}
						>
							<Input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New subdeck" maxLength={80} aria-label="Name of the new subdeck" className="h-7 text-xs" data-testid="subdeck-new-name" />
							<button type="submit" disabled={busy || !newName.trim()} data-testid="subdeck-new-add" className="flex shrink-0 items-center gap-1 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40">
								<PlusIcon aria-hidden="true" className="size-3" /> Add
							</button>
						</form>
					)}
					<span className="text-muted-foreground/70">Switched-off subdecks keep their cards; they are just left out of what you learn here. Your phone has its own choice.</span>
				</>
			)}
			{error && (
				<span className="text-red-400" role="alert" data-testid="subdeck-error">
					{error}
				</span>
			)}
		</div>
	);
}
