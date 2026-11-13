"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { XIcon } from "lucide-react";
import { useBackdropDismiss } from "@/components/backdrop-dismiss";
import { studyApi as api, postJson } from "@/components/study/api";
import { Button } from "@/components/ui/button";
import { IMPORTANCE_CHOICES } from "@/src/core";
import type { CardCreated, CardFacetCourse, Importance } from "@/src/core";
import { TagInput } from "./tag-input";

const selectClass = "h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";
const areaClass = "w-full resize-y rounded-md border bg-background p-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";
const labelClass = "text-xs uppercase tracking-widest text-muted-foreground";

const cards = (n: number) => `${n} card${n === 1 ? "" : "s"}`;

/**
 * "New card" (Learnbox 2.0, 2026-11): a question/answer card typed in by hand, straight into the collection. The texts are plain text (a
 * line break is a line break, **bold** works); the editor on the right of the Cards screen is where raw HTML is edited. The dialog stays
 * open after Add — course, subdeck, tags and importance are kept, the texts are cleared — so several cards of one topic go in quickly.
 * Esc closes it; with something typed it asks first.
 */
export function NewCardDialog({
	courses,
	defaultCourseId,
	tagSuggestions,
	onCreated,
	onClose,
}: {
	courses: readonly CardFacetCourse[];
	defaultCourseId: string | null;
	tagSuggestions: readonly string[];
	onCreated: (made: CardCreated) => void;
	onClose: () => void;
}) {
	const [courseId, setCourseId] = useState(courses.some((c) => c.id === defaultCourseId) ? (defaultCourseId as string) : (courses[0]?.id ?? ""));
	const [subdeck, setSubdeck] = useState("");
	const [front, setFront] = useState("");
	const [back, setBack] = useState("");
	const [extra, setExtra] = useState("");
	const [reverse, setReverse] = useState(false);
	const [tags, setTags] = useState<string[]>([]);
	const [importance, setImportance] = useState<Importance>("none");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	const [discarding, setDiscarding] = useState(false);
	const frontRef = useRef<HTMLTextAreaElement>(null);
	const subdeckList = useId();

	const typed = front.trim() !== "" || back.trim() !== "" || extra.trim() !== "";
	const ready = front.trim() !== "" && back.trim() !== "" && courseId !== "" && !busy;
	const subdecks = useMemo(() => courses.find((c) => c.id === courseId)?.subdecks.map((s) => s.name) ?? [], [courses, courseId]);

	const close = () => {
		if (busy) return;
		if (typed) setDiscarding(true);
		else onClose();
	};
	const backdropDismiss = useBackdropDismiss(close);

	// Esc: the question "discard what you typed?" is the top layer, then the dialog
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			e.stopPropagation();
			if (discarding) setDiscarding(false);
			else close();
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	});

	useEffect(() => frontRef.current?.focus(), []);

	async function add() {
		if (!ready) return;
		setBusy(true);
		setError(null);
		try {
			const made = await api<CardCreated>("/api/cards/new", postJson({ course: courseId, subdeck: subdeck.trim(), front, back, extra, reverse, tags, importance }));
			const where = [courses.find((c) => c.id === made.courseId)?.name ?? made.courseId, made.subdeck].filter(Boolean).join(" · ");
			setStatus(`Added ${cards(made.ids.length)} to ${where}.`);
			setFront("");
			setBack("");
			setExtra("");
			onCreated(made);
			frontRef.current?.focus();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	return createPortal(
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80" {...backdropDismiss}>
			<div
				role="dialog"
				aria-modal="true"
				aria-label="New card"
				data-testid="cards-new-dialog"
				onClick={(e) => e.stopPropagation()}
				onKeyDown={(e) => {
					if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
						e.preventDefault();
						void add();
					}
				}}
				className="flex max-h-[calc(100dvh-4rem)] w-[40rem] max-w-[calc(100vw-2rem)] flex-col rounded-xl border bg-card shadow-xl"
			>
				<div className="flex items-center gap-3 border-b px-5 py-3">
					<h2 className="text-sm font-semibold">New card</h2>
					<span className="text-xs text-muted-foreground">Plain text — a line break is a line break, **bold** works.</span>
					<button type="button" aria-label="Close" data-testid="cards-new-close" onClick={close} className="ml-auto text-muted-foreground hover:text-foreground">
						<XIcon className="size-4" />
					</button>
				</div>

				<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
					{courses.length === 0 ? (
						<p className="text-sm text-muted-foreground" data-testid="cards-new-nocourse">
							There is no course yet — add a course first, then its cards.
						</p>
					) : (
						<>
							<label className="flex flex-col gap-1">
								<span className={labelClass}>Question</span>
								<textarea ref={frontRef} value={front} onChange={(e) => setFront(e.target.value)} rows={3} data-testid="cards-new-front" className={areaClass} />
							</label>
							<label className="flex flex-col gap-1">
								<span className={labelClass}>Answer</span>
								<textarea value={back} onChange={(e) => setBack(e.target.value)} rows={3} data-testid="cards-new-back" className={areaClass} />
							</label>
							<label className="flex flex-col gap-1">
								<span className={labelClass}>Extra (optional — shown with the answer)</span>
								<textarea value={extra} onChange={(e) => setExtra(e.target.value)} rows={2} data-testid="cards-new-extra" className={areaClass} />
							</label>
							<label className="flex items-center gap-2 text-sm">
								<input type="checkbox" checked={reverse} onChange={(e) => setReverse(e.target.checked)} data-testid="cards-new-reverse" />
								Also ask it the other way round (makes a second card)
							</label>

							<div className="grid grid-cols-2 gap-2">
								<label className="flex flex-col gap-1">
									<span className={labelClass}>Course</span>
									<select
										value={courseId}
										onChange={(e) => {
											setCourseId(e.target.value);
											// the subdecks of one course mean nothing in another
											setSubdeck("");
										}}
										data-testid="cards-new-course"
										className={selectClass}
									>
										{courses.map((c) => (
											<option key={c.id} value={c.id}>
												{c.name}
											</option>
										))}
									</select>
								</label>
								<label className="flex flex-col gap-1">
									<span className={labelClass}>Subdeck</span>
									<input
										type="text"
										value={subdeck}
										list={subdeckList}
										onChange={(e) => setSubdeck(e.target.value)}
										placeholder="None"
										spellCheck={false}
										data-testid="cards-new-subdeck"
										className={selectClass}
									/>
									<datalist id={subdeckList}>
										{subdecks.map((s) => (
											<option key={s} value={s} />
										))}
									</datalist>
								</label>
							</div>

							<div className="flex flex-col gap-1">
								<span className={labelClass}>Tags</span>
								<TagInput tags={tags} onChange={setTags} suggestions={tagSuggestions} />
							</div>

							<label className="flex flex-col gap-1">
								<span className={labelClass}>Importance</span>
								<select value={importance} onChange={(e) => setImportance(e.target.value as Importance)} data-testid="cards-new-importance" className={selectClass}>
									{IMPORTANCE_CHOICES.map((c) => (
										<option key={c.value} value={c.value} title={c.hint}>
											{c.label}
										</option>
									))}
								</select>
							</label>
						</>
					)}

					{error && (
						<p role="alert" data-testid="cards-new-error" className="rounded-md border border-red-500/40 p-2 text-xs text-red-400">
							{error}
						</p>
					)}
				</div>

				<div className="flex items-center gap-2 border-t px-5 py-3">
					{discarding ? (
						<>
							<span className="flex-1 text-xs text-muted-foreground" data-testid="cards-new-discard-ask">
								Discard what you typed?
							</span>
							<Button variant="ghost" size="sm" data-testid="cards-new-keep" onClick={() => setDiscarding(false)}>
								Keep editing
							</Button>
							<Button variant="destructive" size="sm" data-testid="cards-new-discard" onClick={onClose}>
								Discard
							</Button>
						</>
					) : (
						<>
							<span role="status" className="flex-1 text-xs text-muted-foreground" data-testid="cards-new-status">
								{status ?? ""}
							</span>
							<Button variant="ghost" size="sm" data-testid="cards-new-done" onClick={close}>
								Close
							</Button>
							<Button size="sm" disabled={!ready} onClick={() => void add()} data-testid="cards-new-add">
								Add card
							</Button>
						</>
					)}
				</div>
			</div>
		</div>,
		document.body,
	);
}
