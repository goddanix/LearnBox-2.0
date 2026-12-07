"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArchiveRestoreIcon } from "lucide-react";
import { DeletedTab } from "@/components/archive/deleted-tab";
import { SidebarToggle } from "@/components/sidebar";
import { STUDY_CHANGED } from "@/components/settings/study-section";
import { postJson, studyApi } from "@/components/study/api";
import { examLabel } from "@/components/today/course-style";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ArchivedCardRow, ArchivedCards, ArchivedCourseRow, ArchivedCourses, ArchivedExamRow, ArchivedExams, ChatListItem, DeletedGroup, DeletedList, LectureSource, StudyCourseSummary } from "@/src/core";

type Tab = "courses" | "exams" | "lessons" | "pdfs" | "cards" | "deleted";
const TABS: ReadonlyArray<readonly [Tab, string]> = [
	["courses", "Courses"],
	["exams", "Exams"],
	["lessons", "Lessons"],
	["pdfs", "PDFs"],
	["cards", "Cards"],
	["deleted", "Deleted"],
];
const noun = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const day = (iso: string | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" }) : "");

/**
 * The Archive screen: what the learner put away, in tabs — courses (2026-12), exams, lessons, PDFs and cards — each newest first with the course, the day it
 * went in and "Restore". An exam comes back with exactly what went with it (2026-12). A lesson can also be opened. Deleted things wait in the
 * last tab, Deleted (components/archive/deleted-tab.tsx), until they are restored or deleted for good.
 */
export function ArchiveView() {
	const [tab, setTab] = useState<Tab>("lessons");
	const [lessons, setLessons] = useState<ChatListItem[] | null>(null);
	const [cards, setCards] = useState<ArchivedCardRow[] | null>(null);
	const [exams, setExams] = useState<ArchivedExamRow[] | null>(null);
	const [archivedCourses, setArchivedCourses] = useState<ArchivedCourseRow[] | null>(null);
	const [pdfs, setPdfs] = useState<LectureSource[] | null>(null);
	const [deleted, setDeleted] = useState<DeletedGroup[] | null>(null);
	const [courses, setCourses] = useState<StudyCourseSummary[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [busyId, setBusyId] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			const [chatList, cardList, courseList, examList, pdfList, archivedCourseList, deletedList] = await Promise.all([
				studyApi<{ chats?: ChatListItem[] }>("/api/chats?archived=only"),
				studyApi<ArchivedCards>("/api/archive/cards"),
				studyApi<{ courses?: StudyCourseSummary[] }>("/api/study/courses?archived=include"),
				studyApi<ArchivedExams>("/api/archive/exams"),
				studyApi<{ sources: LectureSource[] }>("/api/archive/pdfs"),
				studyApi<ArchivedCourses>("/api/archive/courses"),
				studyApi<DeletedList>("/api/deleted"),
			]);
			setLessons([...(chatList.chats ?? [])].sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? "")));
			setCards(cardList.cards);
			setExams(examList.exams);
			setPdfs(pdfList.sources);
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

	const courseNames = useMemo(() => new Map(courses.map((c) => [c.id, c.name])), [courses]);

	/** One thing brought back: the list is read again and the other screens hear of it. */
	const restore = async (id: string, run: () => Promise<unknown>) => {
		setBusyId(id);
		try {
			await run();
			window.dispatchEvent(new Event(STUDY_CHANGED));
			await load();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusyId(null);
		}
	};
	const restoreLesson = (chat: ChatListItem) =>
		restore(chat.id, () => studyApi(`/api/chats/${encodeURIComponent(chat.id)}/archive`, { ...postJson({ archived: false }), method: "PUT" }));
	const restoreCard = (card: ArchivedCardRow) => restore(card.id, () => studyApi("/api/cards/bulk", postJson({ action: "unarchive", ids: [card.id] })));
	const restoreExam = (exam: ArchivedExamRow) =>
		restore(exam.id, () =>
			studyApi(`/api/study/courses/${encodeURIComponent(exam.courseId)}/exams/${encodeURIComponent(exam.id)}/archive`, { ...postJson({ archived: false }), method: "PUT" }),
		);
	const restoreCourse = (course: ArchivedCourseRow) =>
		restore(course.id, () => studyApi(`/api/study/courses/${encodeURIComponent(course.id)}/archive`, { ...postJson({ archived: false }), method: "PUT" }));
	const restorePdf = (pdf: LectureSource) => restore(pdf.id, () => studyApi(`/api/library/${encodeURIComponent(pdf.id)}/archive`, { ...postJson({ archived: false }), method: "PUT" }));
	const counts: Record<Tab, number | undefined> = { courses: archivedCourses?.length, exams: exams?.length, lessons: lessons?.length, pdfs: pdfs?.length, cards: cards?.length, deleted: deleted?.length };

	return (
		<div className="flex h-dvh flex-col" data-testid="archive-view">
			<header className="flex items-center gap-2 border-b px-3 py-2">
				<SidebarToggle />
				<h1 className="shrink-0 text-sm font-medium uppercase tracking-widest">Archive</h1>
				<div role="tablist" aria-label="What is in the archive" className="ml-4 flex gap-1">
					{TABS.map(([t, label]) => {
						const count = counts[t];
						return (
							<button
								key={t}
								type="button"
								role="tab"
								aria-selected={tab === t}
								data-testid={`archive-tab-${t}`}
								onClick={() => setTab(t)}
								className={cn(
									"rounded-md px-3 py-1 text-sm transition-colors hover:bg-accent",
									tab === t ? "bg-accent text-foreground" : "text-muted-foreground",
								)}
							>
								{label}
								{count !== undefined && <span className="ml-1.5 tabular-nums text-muted-foreground/70">{count}</span>}
							</button>
						);
					})}
				</div>
			</header>
			{error && (
				<p role="alert" data-testid="archive-error" className="border-b border-destructive/40 bg-destructive/10 px-4 py-1.5 text-xs text-red-400">
					{error}
				</p>
			)}
			<div className="min-h-0 flex-1 overflow-y-auto">
				{tab === "courses" ? (
					archivedCourses === null ? (
						<p className="p-6 text-sm text-muted-foreground">Loading…</p>
					) : archivedCourses.length === 0 ? (
						<p className="p-6 text-sm text-muted-foreground" data-testid="archive-empty-courses">
							No courses in the archive. Archive a course from its page or by right-clicking it in the sidebar.
						</p>
					) : (
						<ul className="divide-y" data-testid="archive-courses">
							{archivedCourses.map((course) => (
								<li key={course.id} data-testid="archive-course" className="flex items-center gap-3 px-4 py-2.5">
									<div className="min-w-0 flex-1">
										<div className="truncate text-sm" data-testid="archive-course-name">
											{course.name}
										</div>
										<div className="truncate text-xs text-muted-foreground" data-testid="archive-course-detail">
											{`Archived ${day(course.archivedAt)} · ${noun(course.cards, "card", "cards")} · ${noun(course.lessons, "lesson", "lessons")} · ${noun(course.pdfs, "PDF", "PDFs")}`}
										</div>
									</div>
									<Button asChild variant="ghost" size="sm">
										<Link href={`/course/${encodeURIComponent(course.id)}`} data-testid="archive-course-open">
											Open
										</Link>
									</Button>
									<Button variant="outline" size="sm" disabled={busyId !== null} onClick={() => void restoreCourse(course)} data-testid="archive-course-restore">
										<ArchiveRestoreIcon className="size-4" /> Restore course
									</Button>
								</li>
							))}
						</ul>
					)
				) : tab === "deleted" ? (
					<DeletedTab groups={deleted} onChanged={load} />
				) : tab === "exams" ? (
					exams === null ? (
						<p className="p-6 text-sm text-muted-foreground">Loading…</p>
					) : exams.length === 0 ? (
						<p className="p-6 text-sm text-muted-foreground" data-testid="archive-empty-exams">
							No exams in the archive. From the day after an exam, Today asks whether to archive it; the course page can archive one earlier.
						</p>
					) : (
						<ul className="divide-y" data-testid="archive-exams">
							{exams.map((exam) => (
								<li key={exam.id} data-testid="archive-exam" className="flex items-center gap-3 px-4 py-2.5">
									<div className="min-w-0 flex-1">
										<div className="truncate text-sm" data-testid="archive-exam-name">
											{exam.name}
										</div>
										<div className="truncate text-xs text-muted-foreground" data-testid="archive-exam-detail">
											{[
												exam.course,
												examLabel(exam.date),
												`Archived ${day(exam.archivedAt)}`,
												`with ${noun(exam.cards, "card", "cards")}, ${noun(exam.lessons, "lesson", "lessons")} and ${noun(exam.pdfs, "PDF", "PDFs")}`,
											].join(" · ")}
										</div>
									</div>
									<Button variant="outline" size="sm" disabled={busyId !== null} onClick={() => void restoreExam(exam)} data-testid="archive-exam-restore">
										<ArchiveRestoreIcon className="size-4" /> Restore
									</Button>
								</li>
							))}
						</ul>
					)
				) : tab === "pdfs" ? (
					pdfs === null ? (
						<p className="p-6 text-sm text-muted-foreground">Loading…</p>
					) : pdfs.length === 0 ? (
						<p className="p-6 text-sm text-muted-foreground" data-testid="archive-empty-pdfs">
							No PDFs in the archive. Choose Archive on a PDF in the Library or on its course page to put it away without deleting it.
						</p>
					) : (
						<ul className="divide-y" data-testid="archive-pdfs">
							{pdfs.map((pdf) => (
								<li key={pdf.id} data-testid="archive-pdf" className="flex items-center gap-3 px-4 py-2.5">
									<div className="min-w-0 flex-1">
										<div className="truncate text-sm" data-testid="archive-pdf-title">
											{pdf.title}
										</div>
										<div className="truncate text-xs text-muted-foreground">
											{[pdf.courseId ? (courseNames.get(pdf.courseId) ?? pdf.courseId) : "", `Archived ${day(pdf.archivedAt)}`].filter(Boolean).join(" · ")}
										</div>
									</div>
									<Button variant="outline" size="sm" disabled={busyId !== null} onClick={() => void restorePdf(pdf)} data-testid="archive-pdf-restore">
										<ArchiveRestoreIcon className="size-4" /> Restore
									</Button>
								</li>
							))}
						</ul>
					)
				) : tab === "lessons" ? (
					lessons === null ? (
						<p className="p-6 text-sm text-muted-foreground">Loading…</p>
					) : lessons.length === 0 ? (
						<p className="p-6 text-sm text-muted-foreground" data-testid="archive-empty-lessons">
							No lessons in the archive. Right-click a lesson in the sidebar and choose Archive to put it away without deleting it.
						</p>
					) : (
						<ul className="divide-y" data-testid="archive-lessons">
							{lessons.map((chat) => (
								<li key={chat.id} data-testid="archive-lesson" className="flex items-center gap-3 px-4 py-2.5">
									<div className="min-w-0 flex-1">
										<div className="truncate text-sm" data-testid="archive-lesson-title">
											{chat.title}
										</div>
										<div className="truncate text-xs text-muted-foreground">
											{[chat.courseId ? (courseNames.get(chat.courseId) ?? chat.courseId) : "", `Archived ${day(chat.archivedAt)}`].filter(Boolean).join(" · ")}
										</div>
									</div>
									<Button asChild variant="ghost" size="sm">
										<Link href={`/chat/${encodeURIComponent(chat.id)}`} data-testid="archive-lesson-open">
											Open
										</Link>
									</Button>
									<Button variant="outline" size="sm" disabled={busyId !== null} onClick={() => void restoreLesson(chat)} data-testid="archive-lesson-restore">
										<ArchiveRestoreIcon className="size-4" /> Restore
									</Button>
								</li>
							))}
						</ul>
					)
				) : cards === null ? (
					<p className="p-6 text-sm text-muted-foreground">Loading…</p>
				) : cards.length === 0 ? (
					<p className="p-6 text-sm text-muted-foreground" data-testid="archive-empty-cards">
						No cards in the archive. Select cards on the Cards screen and choose Archive to put them away without deleting them.
					</p>
				) : (
					<ul className="divide-y" data-testid="archive-cards">
						{cards.map((card) => (
							<li key={card.id} data-testid="archive-card" className="flex items-center gap-3 px-4 py-2.5">
								<div className="min-w-0 flex-1">
									<div className="truncate text-sm" data-testid="archive-card-question">
										{card.question || "(empty)"}
									</div>
									<div className="truncate text-xs text-muted-foreground">
										{[card.course, card.subdeck, `Archived ${day(card.archivedAt)}`].filter(Boolean).join(" · ")}
									</div>
								</div>
								<Button variant="outline" size="sm" disabled={busyId !== null} onClick={() => void restoreCard(card)} data-testid="archive-card-restore">
									<ArchiveRestoreIcon className="size-4" /> Restore
								</Button>
							</li>
						))}
					</ul>
				)}
			</div>
		</div>
	);
}
