"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArchiveRestoreIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { DeletedGroups, type DeletedItem, matchOf } from "@/components/archive/deleted-tab";
import { StartedAsNewNotice, useRestoreProgress } from "@/components/archive/restore-progress";
import { SidebarToggle } from "@/components/sidebar";
import { STUDY_CHANGED } from "@/components/settings/study-section";
import { postJson, studyApi } from "@/components/study/api";
import { ConfirmDialog } from "@/components/create/confirm-dialog";
import { COURSE_STYLE, examLabel } from "@/components/today/course-style";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { archiveCardsQuery, COURSE_COLORS, quizTitle, runScoreText } from "@/src/core";
import type { ArchivedCardRow, ArchivedCards, ArchivedCourseRow, ArchivedCourses, ArchivedExamRow, ArchivedExams, ArchivedQuizRow, CardBulkResult, ChatListItem, CourseColor, DeletedGroup, DeletedList, LectureSource, RestoreProgress, StudyCourseSummary } from "@/src/core";

const noun = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const day = (iso: string | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" }) : "");

const colorOf = (c: string | undefined): CourseColor | undefined => (COURSE_COLORS as readonly string[]).includes(c ?? "") ? (c as CourseColor) : undefined;

/** The archived cards of one subdeck of a course. `subdeck` is "" for the cards with none. */
interface SubdeckCards {
	subdeck: string;
	cards: ArchivedCardRow[];
}

/** One course's part of the archive (or "No course"): what of it is in the archive, kind by kind. */
interface Block {
	key: string;
	courseId: string | null;
	name: string;
	color?: CourseColor;
	/** Set when the whole course is in the archive. */
	archived?: ArchivedCourseRow;
	exams: ArchivedExamRow[];
	lessons: ChatListItem[];
	quizzes: ArchivedQuizRow[];
	pdfs: LectureSource[];
	subdecks: SubdeckCards[];
	/** What of the course waits in Deleted, one group per deletion, the newest first. */
	deleted: DeletedGroup[];
}

/** A block as the search leaves it: `whole` when nothing is filtered out (no search, or the course's name matches). */
interface Shown {
	block: Block;
	whole: boolean;
	subdecks: Array<SubdeckCards & { matched: ArchivedCardRow[] }>;
	deleted: DeletedItem[];
}

const allOf = (b: Block): Shown => ({
	block: b,
	whole: true,
	subdecks: b.subdecks.map((s) => ({ ...s, matched: s.cards })),
	deleted: b.deleted.map((g) => ({ group: g, cards: g.cards, partial: false })),
});

const itemsIn = (b: Block) => b.exams.length + b.lessons.length + b.quizzes.length + b.pdfs.length + b.subdecks.length + b.deleted.length;

const has = (text: string, value: string | undefined) => (value ?? "").toLowerCase().includes(text);

/**
 * The Archive screen (Learnbox 2.0, reworked 2026-12): what the learner put away, course by course. A search on top; then one block per
 * course — the courses in the sidebar's order, then the courses in the archive (the one put away last first), then "No course" — each with
 * its exams, lessons, practice quizzes, PDFs and cards (by subdeck) in the archive, and what of it waits in Deleted. A course in the archive is restored as a
 * whole from its block. Only courses with something in the archive or in Deleted show, and an empty kind is left out.
 *
 * The search keeps what matches: a course whose name matches stays whole; otherwise only the exams, lessons, quizzes and PDFs whose names match (a quiz's name is its scope and day), the
 * cards whose fields hold the text ("3 of 216 cards match" — the server reads them the way the Cards search does, so "Open in Cards"
 * shows exactly those, and Restore then brings back only those), and the deleted lessons, PDFs and cards whose title or question holds it
 * (a partial group's buttons act on its matching cards only). Deleting for good happens only in Deleted, and asks first.
 */
export function ArchiveView() {
	const [lessons, setLessons] = useState<ChatListItem[] | null>(null);
	const [cards, setCards] = useState<ArchivedCardRow[] | null>(null);
	const [exams, setExams] = useState<ArchivedExamRow[] | null>(null);
	const [archivedCourses, setArchivedCourses] = useState<ArchivedCourseRow[] | null>(null);
	const [pdfs, setPdfs] = useState<LectureSource[] | null>(null);
	const [quizzes, setQuizzes] = useState<ArchivedQuizRow[] | null>(null);
	const [deleted, setDeleted] = useState<DeletedGroup[] | null>(null);
	const [courses, setCourses] = useState<StudyCourseSummary[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [busyId, setBusyId] = useState<string | null>(null);
	/** Cards that were just brought back as new (their ids): the line with the Undo. */
	const [startedAsNew, setStartedAsNew] = useState<string[] | null>(null);
	const { choose, dialog: progressDialog } = useRestoreProgress();
	/** The delete the learner asked for and has not confirmed yet: what the dialog names, and what a confirm does. */
	const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string; run: () => Promise<unknown> } | null>(null);
	const [line, setLine] = useState("");
	/** The cards that hold the searched text, for that text (the server answers a little after the typing). */
	const [matches, setMatches] = useState<{ text: string; ids: Set<string> } | null>(null);

	const load = useCallback(async () => {
		try {
			const [chatList, cardList, courseList, examList, pdfList, archivedCourseList, deletedList, quizList] = await Promise.all([
				studyApi<{ chats?: ChatListItem[] }>("/api/chats?archived=only"),
				studyApi<ArchivedCards>("/api/archive/cards"),
				studyApi<{ courses?: StudyCourseSummary[] }>("/api/study/courses?archived=include"),
				studyApi<ArchivedExams>("/api/archive/exams"),
				studyApi<{ sources: LectureSource[] }>("/api/archive/pdfs"),
				studyApi<ArchivedCourses>("/api/archive/courses"),
				studyApi<DeletedList>("/api/deleted"),
				studyApi<{ quizzes: ArchivedQuizRow[] }>("/api/archive/quizzes"),
			]);
			setLessons([...(chatList.chats ?? [])].sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? "")));
			setCards(cardList.cards);
			setExams(examList.exams);
			setPdfs(pdfList.sources);
			setQuizzes(quizList.quizzes);
			setArchivedCourses(archivedCourseList.courses);
			setDeleted(deletedList.groups);
			setCourses(courseList.courses ?? []);
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, []);
	useEffect(() => {
		void load();
	}, [load]);

	const text = line.trim().toLowerCase();
	const searchText = line.trim();

	// the cards that hold the text: asked of the server once the typing pauses, and again after a restore (the list changed)
	useEffect(() => {
		if (searchText === "") {
			setMatches(null);
			return;
		}
		let live = true;
		const timer = setTimeout(() => {
			void studyApi<ArchivedCards>(`/api/archive/cards?match=${encodeURIComponent(searchText)}`)
				.then((out) => {
					if (live) setMatches({ text: searchText, ids: new Set(out.matches ?? []) });
				})
				.catch((e: unknown) => {
					if (live) setError(e instanceof Error ? e.message : String(e));
				});
		}, 250);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [searchText, cards]);

	/** Everything in the archive, course by course, in the screen's order. */
	const blocks = useMemo((): Block[] | null => {
		if (lessons === null || cards === null || exams === null || pdfs === null || quizzes === null || archivedCourses === null || deleted === null) return null;
		const byId = new Map<string, Block>();
		const order: Block[] = [];
		const add = (block: Block) => {
			byId.set(block.courseId ?? "", block);
			order.push(block);
			return block;
		};
		const empty = (courseId: string | null, name: string, color?: CourseColor): Block => ({ key: courseId ?? "\u0000none", courseId, name, color, exams: [], lessons: [], quizzes: [], pdfs: [], subdecks: [], deleted: [] });
		// the courses in the sidebar's order, then the archived ones (the list comes newest first)
		for (const c of courses) if (!c.archivedAt) add(empty(c.id, c.name, colorOf(c.color)));
		for (const a of archivedCourses) add({ ...empty(a.id, a.name, colorOf(a.color)), archived: a });
		const names = new Map(courses.map((c) => [c.id, c.name]));
		const late: Block[] = [];
		const blockOf = (courseId: string | undefined | null, fallback?: string): Block => {
			const id = courseId ?? "";
			const found = byId.get(id);
			if (found) return found;
			// a course that is gone (its things still show, under its id) or no course at all
			const block = empty(id === "" ? null : id, id === "" ? "No course" : (names.get(id) ?? fallback ?? id));
			byId.set(id, block);
			late.push(block);
			return block;
		};
		for (const e of exams) blockOf(e.courseId, e.course).exams.push(e);
		for (const l of lessons) blockOf(l.courseId).lessons.push(l);
		for (const q of quizzes) blockOf(q.courseId).quizzes.push(q);
		for (const p of pdfs) blockOf(p.courseId).pdfs.push(p);
		for (const card of cards) {
			const block = blockOf(card.courseId, card.course);
			let group = block.subdecks.find((s) => s.subdeck === card.subdeck);
			if (!group) {
				group = { subdeck: card.subdeck, cards: [] };
				block.subdecks.push(group);
			}
			group.cards.push(card);
		}
		for (const g of deleted) blockOf(g.courseId, g.course).deleted.push(g);
		for (const b of [...order, ...late]) b.subdecks.sort((x, y) => (x.subdeck === "" ? 1 : y.subdeck === "" ? -1 : x.subdeck.localeCompare(y.subdeck)));
		// "No course" goes last; courses with nothing in the archive are left out (a course in the archive always shows)
		const none = late.filter((b) => b.courseId === null);
		return [...order, ...late.filter((b) => b.courseId !== null), ...none].filter((b) => b.archived || itemsIn(b) > 0);
	}, [lessons, cards, exams, pdfs, quizzes, archivedCourses, deleted, courses]);

	/** What the search leaves of each block (all of it with no search). The cards' matches are the server's, for the current text. */
	const shown = useMemo((): Shown[] | null => {
		if (blocks === null) return null;
		if (text === "") return blocks.map(allOf);
		// until the server answers for new text, the last answer stands (no flicker while typing)
		const ids = matches?.ids ?? new Set<string>();
		return blocks
			.map((b) => {
				if (b.courseId !== null && has(text, b.name)) return allOf(b);
				const filtered: Block = {
					...b,
					exams: b.exams.filter((e) => has(text, e.name)),
					lessons: b.lessons.filter((l) => has(text, l.title)),
					quizzes: b.quizzes.filter((q) => has(text, quizTitle(q.scope, q.createdAt))),
					pdfs: b.pdfs.filter((p) => has(text, p.title)),
				};
				const subdecks = b.subdecks.map((s) => ({ ...s, matched: s.cards.filter((c) => ids.has(c.id)) })).filter((s) => s.matched.length > 0);
				const gone: DeletedItem[] = [];
				for (const g of b.deleted) {
					if (g.lessons.some((l) => has(text, l.title)) || g.quizzes.some((q) => has(text, q.title)) || g.pdfs.some((p) => has(text, p.title))) {
						gone.push({ group: g, cards: g.cards, partial: false });
						continue;
					}
					const hit = g.cards.filter((c) => has(text, c.question));
					if (hit.length > 0) gone.push({ group: g, cards: hit, partial: hit.length < g.cards.length });
				}
				return { block: filtered, whole: false, subdecks, deleted: gone };
			})
			.filter((s) => s.whole || s.block.exams.length + s.block.lessons.length + s.block.quizzes.length + s.block.pdfs.length + s.subdecks.length + s.deleted.length > 0);
	}, [blocks, text, searchText, matches]);

	/** One thing brought back: the lists are read again and the other screens hear of it. A run that answers `null` did nothing (the learner cancelled). */
	const restore = async (id: string, run: () => Promise<unknown>) => {
		setBusyId(id);
		setStartedAsNew(null);
		try {
			if ((await run()) === null) return;
			window.dispatchEvent(new Event(STUDY_CHANGED));
			await load();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusyId(null);
		}
	};
	const put = (url: string, progress?: RestoreProgress) => studyApi<{ reset?: string[] }>(url, { ...postJson({ archived: false, ...(progress ? { progress } : {}) }), method: "PUT" });
	/** Cards come back with or without their progress (2026-12): asks first when any of them has been studied; `null` = cancelled. Notes the ids that started as new. */
	const withProgress = async <T,>(target: Parameters<typeof choose>[0], subject: Parameters<typeof choose>[1], run: (progress: RestoreProgress) => Promise<T>, resetOf: (out: T, progress: RestoreProgress) => string[]): Promise<T | null> => {
		const progress = await choose(target, subject);
		if (progress === null) return null;
		const out = await run(progress);
		const reset = resetOf(out, progress);
		if (reset.length > 0) setStartedAsNew(reset);
		return out;
	};
	const restoreLesson = (chat: ChatListItem) => restore(chat.id, () => put(`/api/chats/${encodeURIComponent(chat.id)}/archive`));
	const restoreExam = (exam: ArchivedExamRow) =>
		restore(exam.id, () =>
			withProgress({ courseId: exam.courseId, examId: exam.id }, { kind: "exam", name: exam.name }, (progress) => put(`/api/study/courses/${encodeURIComponent(exam.courseId)}/exams/${encodeURIComponent(exam.id)}/archive`, progress), (out) => out.reset ?? []),
		);
	const restoreCourse = (course: ArchivedCourseRow) =>
		restore(course.id, () => withProgress({ courseId: course.id }, { kind: "course", name: course.name }, (progress) => put(`/api/study/courses/${encodeURIComponent(course.id)}/archive`, progress), (out) => out.reset ?? []));
	const restoreQuiz = (quiz: ArchivedQuizRow) => restore(quiz.id, () => put(`/api/study/quiz/${encodeURIComponent(quiz.id)}/archive`));
	const restorePdf = (pdf: LectureSource) => restore(pdf.id, () => put(`/api/library/${encodeURIComponent(pdf.id)}/archive`));
	const restoreCards = (key: string, ids: string[]) =>
		restore(key, () =>
			withProgress({ cardIds: ids }, { kind: "cards" }, (progress) => studyApi<CardBulkResult>("/api/cards/bulk", postJson({ action: "unarchive", ids, progress })), (out) => (out.reset && out.changed > 0 ? ids : [])),
		);

	// Delete (2026-12): from the archive to Deleted, never for good; always asks first. Cards go through the Cards screen's bulk delete, with their own cause.
	const askDelete = (id: string, name: string, run: () => Promise<unknown>, title = `Delete ${name}?`) => setPendingDelete({ id, title, run });
	const putDeleted = (url: string) => studyApi<unknown>(url, { ...postJson({ deleted: true }), method: "PUT" });
	const deleteLesson = (chat: ChatListItem) => askDelete(chat.id, chat.title, () => putDeleted(`/api/chats/${encodeURIComponent(chat.id)}/deleted`));
	const deleteQuiz = (quiz: ArchivedQuizRow) => askDelete(quiz.id, quizTitle(quiz.scope, quiz.createdAt), () => putDeleted(`/api/study/quiz/${encodeURIComponent(quiz.id)}/deleted`));
	const deletePdf = (pdf: LectureSource) => askDelete(pdf.id, pdf.title, () => putDeleted(`/api/library/${encodeURIComponent(pdf.id)}/deleted`));
	const deleteCards = (key: string, subdeck: string, ids: string[], all: boolean) => {
		const name = subdeck === "" ? "No subdeck" : subdeck;
		askDelete(key, name, () => studyApi<CardBulkResult>("/api/cards/bulk", postJson({ action: "delete", ids, cause: "archive" })), all ? undefined : `Delete ${noun(ids.length, "card", "cards")} of ${name}?`);
	};
	const confirmDelete = () => {
		const pending = pendingDelete;
		setPendingDelete(null);
		if (pending) void restore(pending.id, pending.run);
	};

	const summary = useMemo(() => {
		if (text === "" || shown === null) return null;
		const sum = (f: (s: Shown) => number) => shown.reduce((n, s) => n + f(s), 0);
		const parts: Array<[number, string, string]> = [
			[shown.filter((s) => s.block.courseId !== null).length, "course", "courses"],
			[sum((s) => s.block.exams.length), "exam", "exams"],
			[sum((s) => s.block.lessons.length), "lesson", "lessons"],
			[sum((s) => s.block.quizzes.length), "quiz", "quizzes"],
			[sum((s) => s.block.pdfs.length), "PDF", "PDFs"],
			[sum((s) => s.subdecks.reduce((n, d) => n + d.matched.length, 0)), "card", "cards"],
			[sum((s) => s.deleted.reduce((n, d) => n + d.cards.length + d.group.lessons.length + d.group.pdfs.length + d.group.quizzes.length, 0)), "deleted item", "deleted items"],
		];
		return parts.filter(([n]) => n > 0).map(([n, one, many]) => noun(n, one, many)).join(" · ");
	}, [shown, text]);

	return (
		<div className="flex h-dvh flex-col" data-testid="archive-view">
			<header className="flex items-center gap-2 border-b px-3 py-2">
				<SidebarToggle />
				<h1 className="shrink-0 text-sm font-medium uppercase tracking-widest">Archive</h1>
				<div className="relative ml-4 w-full max-w-md">
					<SearchIcon aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
					<Input
						type="text"
						value={line}
						onChange={(e) => setLine(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Escape" && line !== "") {
								e.stopPropagation();
								setLine("");
							}
						}}
						placeholder="Search the archive…"
						aria-label="Search the archive"
						data-testid="archive-search"
						className="h-8 pl-8 text-sm"
					/>
				</div>
			</header>
			{startedAsNew && <StartedAsNewNotice ids={startedAsNew} testid="archive-notice" onUndone={() => void load()} onClose={() => setStartedAsNew(null)} />}
			{error && (
				<p role="alert" data-testid="archive-error" className="border-b border-destructive/40 bg-destructive/10 px-4 py-1.5 text-xs text-red-400">
					{error}
				</p>
			)}
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex max-w-4xl flex-col gap-4 p-4">
					{shown === null ? (
						<p className="p-2 text-sm text-muted-foreground">Loading…</p>
					) : blocks !== null && blocks.length === 0 ? (
						<p className="p-2 text-sm text-muted-foreground" data-testid="archive-empty">
							The archive is empty. Courses, exams, lessons, PDFs and cards you archive show up here, course by course.
						</p>
					) : shown.length === 0 ? (
						<p className="p-2 text-sm text-muted-foreground" data-testid="archive-no-match">
							Nothing in the archive matches “{line.trim()}”.
						</p>
					) : (
						<>
							{summary && (
								<p className="px-1 text-xs text-muted-foreground" data-testid="archive-summary">
									{summary}
								</p>
							)}
							{shown.map(({ block, whole, subdecks, deleted: gone }) => (
								<section key={block.key} data-testid="archive-block" data-course={block.courseId ?? ""} className="overflow-hidden rounded-xl border bg-card">
									<BlockHead block={block} busy={busyId !== null} onRestore={(c) => void restoreCourse(c)} />
									{block.exams.length > 0 && (
										<Section label="Exams">
											{block.exams.map((exam) => (
												<Row
													key={exam.id}
													testid="archive-exam"
													title={exam.name}
													titleTestid="archive-exam-name"
													detail={[examLabel(exam.date), `Archived ${day(exam.archivedAt)}`, `with ${noun(exam.cards, "card", "cards")}, ${noun(exam.lessons, "lesson", "lessons")} and ${noun(exam.pdfs, "PDF", "PDFs")}`].join(" · ")}
													detailTestid="archive-exam-detail"
												>
													<RestoreButton busy={busyId !== null} onClick={() => void restoreExam(exam)} testid="archive-exam-restore" />
												</Row>
											))}
										</Section>
									)}
									{block.lessons.length > 0 && (
										<Section label="Lessons">
											{block.lessons.map((chat) => (
												<Row key={chat.id} testid="archive-lesson" title={chat.title} titleTestid="archive-lesson-title" detail={`Archived ${day(chat.archivedAt)}`}>
													<Button asChild variant="ghost" size="sm">
														<Link href={`/chat/${encodeURIComponent(chat.id)}`} data-testid="archive-lesson-open">
															Open
														</Link>
													</Button>
													<RestoreButton busy={busyId !== null} onClick={() => void restoreLesson(chat)} testid="archive-lesson-restore" />
													<DeleteButton busy={busyId !== null} onClick={() => deleteLesson(chat)} testid="archive-lesson-delete" />
												</Row>
											))}
										</Section>
									)}
									{block.quizzes.length > 0 && (
										<Section label="Quizzes">
											{block.quizzes.map((quiz) => (
												<Row key={quiz.id} testid="archive-quiz" title={quizTitle(quiz.scope, quiz.createdAt)} titleTestid="archive-quiz-title" detail={`${runScoreText(quiz)} · Archived ${day(quiz.archivedAt)}`} detailTestid="archive-quiz-detail">
													<Button asChild variant="ghost" size="sm">
														<Link href={`/quiz/${encodeURIComponent(quiz.id)}`} data-testid="archive-quiz-open">
															Open
														</Link>
													</Button>
													<RestoreButton busy={busyId !== null} onClick={() => void restoreQuiz(quiz)} testid="archive-quiz-restore" />
													<DeleteButton busy={busyId !== null} onClick={() => deleteQuiz(quiz)} testid="archive-quiz-delete" />
												</Row>
											))}
										</Section>
									)}
									{block.pdfs.length > 0 && (
										<Section label="PDFs">
											{block.pdfs.map((pdf) => (
												<Row key={pdf.id} testid="archive-pdf" title={pdf.title} titleTestid="archive-pdf-title" detail={`Archived ${day(pdf.archivedAt)}`}>
													<RestoreButton busy={busyId !== null} onClick={() => void restorePdf(pdf)} testid="archive-pdf-restore" />
													<DeleteButton busy={busyId !== null} onClick={() => deletePdf(pdf)} testid="archive-pdf-delete" />
												</Row>
											))}
										</Section>
									)}
									{subdecks.length > 0 && (
										<Section label="Cards">
											{subdecks.map((s) => {
												const all = s.cards.length;
												return (
													<Row
														key={s.subdeck}
														testid="archive-subdeck"
														title={s.subdeck === "" ? "No subdeck" : s.subdeck}
														titleTestid="archive-subdeck-name"
														detail={whole ? noun(all, "card", "cards") : matchOf(s.matched.length, all)}
														detailTestid="archive-subdeck-detail"
													>
														<Button asChild variant="ghost" size="sm">
															<Link href={`/cards?q=${encodeURIComponent(archiveCardsQuery(block.name, s.subdeck, whole ? "" : searchText))}`} data-testid="archive-subdeck-open">
																Open in Cards
															</Link>
														</Button>
														<RestoreButton
															busy={busyId !== null}
															onClick={() => void restoreCards(`${block.key}/${s.subdeck}`, s.matched.map((c) => c.id))}
															testid="archive-subdeck-restore"
															label={whole ? "Restore" : `Restore ${s.matched.length}`}
														/>
														<DeleteButton
															busy={busyId !== null}
															onClick={() => deleteCards(`${block.key}/${s.subdeck}`, s.subdeck, s.matched.map((c) => c.id), whole)}
															testid="archive-subdeck-delete"
															label={whole ? "Delete" : `Delete ${s.matched.length}`}
														/>
													</Row>
												);
											})}
										</Section>
									)}
									{gone.length > 0 && (
										<Section label="Deleted">
											<DeletedGroups items={gone} onChanged={load} searchText={searchText} />
										</Section>
									)}
								</section>
							))}
						</>
					)}
				</div>
			</div>
			{progressDialog}
			{pendingDelete && (
				<ConfirmDialog testid="archive-delete-confirm" title={pendingDelete.title} confirmLabel="Delete" busyLabel="Deleting…" destructive busy={false} onClose={() => setPendingDelete(null)} onConfirm={confirmDelete}>
					<p>It moves to Deleted; you can restore it or delete it for good there.</p>
				</ConfirmDialog>
			)}
		</div>
	);
}

/** A block's head: the course (a link to its page) — and for a course in the archive, when it went in, what it holds, Open and Restore course. */
function BlockHead({ block, busy, onRestore }: { block: Block; busy: boolean; onRestore: (course: ArchivedCourseRow) => void }) {
	const dot = block.color ? COURSE_STYLE[block.color].dot : "bg-muted-foreground/40";
	const a = block.archived;
	return (
		<header className={cn("flex items-center gap-3 border-b px-4 py-2.5", a && "bg-amber-400/5")}>
			<div className="min-w-0 flex-1">
				<h2 className="flex items-center gap-2 text-sm font-medium">
					{block.courseId !== null && <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", dot)} />}
					{block.courseId !== null && !a ? (
						<Link href={`/course/${encodeURIComponent(block.courseId)}`} className="truncate hover:underline" data-testid="archive-block-name">
							{block.name}
						</Link>
					) : (
						<span className="truncate" data-testid="archive-block-name">
							{block.name}
						</span>
					)}
					{a && (
						<span className="shrink-0 text-xs font-normal text-muted-foreground" data-testid="archive-course-archived">
							Archived {day(a.archivedAt)}
						</span>
					)}
				</h2>
				{a && (
					<p className="mt-0.5 truncate text-xs text-muted-foreground" data-testid="archive-course-detail">
						{`${noun(a.cards, "card", "cards")} · ${noun(a.lessons, "lesson", "lessons")} · ${noun(a.pdfs, "PDF", "PDFs")}`}
					</p>
				)}
			</div>
			{a && (
				<>
					<Button asChild variant="ghost" size="sm">
						<Link href={`/course/${encodeURIComponent(a.id)}`} data-testid="archive-course-open">
							Open
						</Link>
					</Button>
					<Button variant="outline" size="sm" disabled={busy} onClick={() => onRestore(a)} data-testid="archive-course-restore">
						<ArchiveRestoreIcon className="size-4" /> Restore course
					</Button>
				</>
			)}
		</header>
	);
}

/** One kind inside a block: its name on the left, its rows on the right. */
function Section({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex border-b last:border-b-0" data-testid="archive-section" data-kind={label.toLowerCase()}>
			<div className="w-20 shrink-0 px-4 py-2.5 text-xs uppercase tracking-wider text-muted-foreground">{label}</div>
			<ul className="min-w-0 flex-1 divide-y">{children}</ul>
		</div>
	);
}

function Row({ testid, title, titleTestid, detail, detailTestid, children }: { testid: string; title: string; titleTestid: string; detail: string; detailTestid?: string; children: ReactNode }) {
	return (
		<li data-testid={testid} className="flex items-center gap-3 py-2 pr-4">
			<div className="min-w-0 flex-1">
				<div className="truncate text-sm" data-testid={titleTestid}>
					{title}
				</div>
				<div className="truncate text-xs text-muted-foreground" data-testid={detailTestid}>
					{detail}
				</div>
			</div>
			{children}
		</li>
	);
}

function RestoreButton({ busy, onClick, testid, label = "Restore" }: { busy: boolean; onClick: () => void; testid: string; label?: string }) {
	return (
		<Button variant="outline" size="sm" disabled={busy} onClick={onClick} data-testid={testid}>
			<ArchiveRestoreIcon className="size-4" /> {label}
		</Button>
	);
}

function DeleteButton({ busy, onClick, testid, label = "Delete" }: { busy: boolean; onClick: () => void; testid: string; label?: string }) {
	return (
		<Button variant="outline" size="sm" disabled={busy} onClick={onClick} data-testid={testid}>
			<Trash2Icon className="size-4" /> {label}
		</Button>
	);
}
