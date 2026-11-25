"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileUpIcon, SparklesIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { studyApi as api, postJson } from "@/components/study/api";
import { CardBody } from "@/components/create/draft-card";
import { DuplicatesPanel } from "@/components/create/duplicates-panel";
import type { CourseDraft, CourseTag, CreateCourse, TopicProposal, TopicsFromFile } from "@/src/core";

/**
 * The tools of the subdeck list on the course page (Learnbox 2.0, 2026-11). The old topic list of the Library's Courses tab
 * and the subdecks are ONE list now; these are the things that used to belong to the topic list: take subdeck names from a
 * file, let Claude tidy the list up, limit the PDFs to the list, look at the drafts of the course's PDFs by their label, and
 * look for duplicates across the PDFs. `course` is the course in the Create shape; `onChanged` asks the page to reload.
 */

const put = (body: object): RequestInit => ({ ...postJson(body), method: "PUT" });
const jobMedia = (jobId: string) => (file: string) => `/api/create/jobs/${jobId}/media/${encodeURIComponent(file)}`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Subdeck names from a file or from Claude's tidy-up, and the "only these" switch for the PDFs. */
function ListTools({ course, onChanged }: { course: CreateCourse; onChanged: () => void }) {
	const [note, setNote] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState<"save" | "file" | "tidy" | null>(null);
	const [proposal, setProposal] = useState<TopicProposal | null>(null);
	const fileInput = useRef<HTMLInputElement>(null);

	async function save(body: { topics?: string[]; strict?: boolean }, saved: string) {
		setBusy("save");
		setError(null);
		setNote(null);
		try {
			await api<{ course: CreateCourse }>(`/api/create/courses/${course.id}`, put(body));
			setNote(saved);
			onChanged();
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(null);
		}
	}

	async function fromFile(file: File | undefined) {
		if (!file) return;
		setBusy("file");
		setError(null);
		setNote(null);
		try {
			const form = new FormData();
			form.append("file", file);
			const out = await api<TopicsFromFile>(`/api/create/courses/${course.id}/topics`, { method: "POST", body: form });
			setNote(
				out.matched > 0 || course.topics.length > 0
					? `${out.found} entries in the file: ${out.matched} belong to subdecks you have, ${out.added.length} new${out.added.length > 0 ? ` (${out.added.join(", ")})` : ""}.`
					: `${out.added.length} subdecks taken from the file.`,
			);
			onChanged();
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(null);
			if (fileInput.current) fileInput.current.value = "";
		}
	}

	async function tidy() {
		setBusy("tidy");
		setError(null);
		setNote(null);
		try {
			setProposal(await api<TopicProposal>(`/api/create/courses/${course.id}/topics/consolidate`, postJson({})));
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(null);
		}
	}

	return (
		<div className="flex flex-col gap-2" data-testid="course-topics">
			<label className="flex items-center gap-2 text-sm">
				<input type="checkbox" className="size-4" checked={course.strict} disabled={busy !== null || course.topics.length === 0} onChange={(e) => void save({ strict: e.target.checked }, e.target.checked ? "PDFs now skip pages about anything else." : "PDFs look at the subdecks again, but not only at them.")} data-testid="course-topics-strict" />
				Only these subdecks (PDFs skip pages about anything else)
			</label>
			<div className="flex flex-wrap items-center gap-2">
				<input ref={fileInput} type="file" accept=".txt,.md,.pdf,text/plain,text/markdown,application/pdf" hidden data-testid="course-topics-file" onChange={(e) => void fromFile(e.target.files?.[0])} />
				<Button size="sm" variant="outline" disabled={busy !== null} onClick={() => fileInput.current?.click()} title="A .txt or .md file (a subdeck per line) or a PDF of goals; with subdecks set, new entries are matched to them">
					<FileUpIcon /> {busy === "file" ? "Reading…" : "Subdecks from a file"}
				</Button>
				<Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void tidy()} data-testid="course-topics-tidy" title="Claude sums the list and the lectures up into a few main subdecks — a proposal, nothing changes until you take it">
					<SparklesIcon /> {busy === "tidy" ? "Thinking…" : "Tidy up with Claude"}
				</Button>
			</div>
			{note && (
				<p className="text-xs text-emerald-400" role="status">
					{note}
				</p>
			)}
			{error && (
				<p className="text-sm text-red-400" role="alert">
					{error}
				</p>
			)}
			{proposal && (
				<div className="flex flex-col gap-2 rounded-md border p-2" data-testid="course-proposal">
					<p className="text-xs text-muted-foreground">
						Claude suggests these main subdecks ({proposal.current.length} subdeck{proposal.current.length === 1 ? "" : "s"} now). Taking them sets the subdecks you made without cards; subdecks that have cards stay.
					</p>
					<ul className="flex flex-wrap gap-1.5">
						{proposal.topics.map((t) => (
							<li key={t.name} className="rounded-full border px-2 py-0.5 text-xs" title={t.source === "list" ? "from your list" : "found on the lecture pages"}>
								{t.name}
								{t.source === "lecture" && <span className="text-muted-foreground"> · from lectures</span>}
							</li>
						))}
					</ul>
					<div className="flex gap-2">
						<Button
							size="xs"
							disabled={busy !== null}
							onClick={() => {
								const names = proposal.topics.map((t) => t.name);
								setProposal(null);
								void save({ topics: names }, "Saved — PDFs that used the old list as their focus take the new one.");
							}}
							data-testid="course-proposal-use"
						>
							Take these
						</Button>
						<Button size="xs" variant="ghost" onClick={() => setProposal(null)}>
							Not now
						</Button>
					</div>
				</div>
			)}
		</div>
	);
}

/** The labels (tags) on the drafts of all the course's PDFs, and the drafts of one label. (Claude no longer sorts drafts into subdecks: a run's one subdeck is typed by the learner.) */
function DraftLabels({ course }: { course: CreateCourse }) {
	const [tags, setTags] = useState<CourseTag[] | null>(null);
	const [shown, setShown] = useState<{ tag: string | null; cards: CourseDraft[] } | null>(null);
	const [error, setError] = useState<string | null>(null);

	const loadTags = useCallback(async () => {
		try {
			setTags((await api<{ tags: CourseTag[] }>(`/api/create/courses/${course.id}/tags`)).tags);
		} catch (e) {
			setError(message(e));
		}
	}, [course.id]);
	useEffect(() => {
		void loadTags();
	}, [loadTags, course.drafts]);

	async function show(tag: string | null) {
		if (shown && shown.tag === tag) return setShown(null);
		try {
			const url = `/api/create/courses/${course.id}/cards${tag === null ? "" : `?tag=${encodeURIComponent(tag)}`}`;
			setShown({ tag, cards: (await api<{ cards: CourseDraft[] }>(url)).cards });
		} catch (e) {
			setError(message(e));
		}
	}

	const SHOWN_MAX = 100;
	return (
		<div className="flex flex-col gap-2" data-testid="course-sorting">
			<h3 className="text-sm font-medium">Drafts by label</h3>
			{error && (
				<p className="text-sm text-red-400" role="alert">
					{error}
				</p>
			)}
			{tags?.length === 0 && <p className="text-sm text-muted-foreground">No drafts with labels yet.</p>}
			{tags && tags.length > 0 && (
				<ul className="flex flex-wrap gap-1.5" data-testid="course-tags">
					{tags.map((t) => (
						<li key={t.tag}>
							<button
								type="button"
								onClick={() => void show(t.tag)}
								aria-pressed={shown?.tag === t.tag}
								className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors hover:bg-accent ${shown?.tag === t.tag ? "border-sky-400/70 bg-sky-400/10" : ""}`}
							>
								{t.tag} <span className="text-muted-foreground">{t.selected === t.total ? t.total : `${t.selected}/${t.total}`}</span>
							</button>
						</li>
					))}
				</ul>
			)}
			{shown && (
				<ul className="flex flex-col gap-2" data-testid="course-cards">
					{shown.cards.slice(0, SHOWN_MAX).map((d) => (
						<li key={`${d.jobId}|${d.card.id}`} className="rounded-md border p-2 text-sm">
							<p className="mb-0.5 text-xs text-muted-foreground">
								{d.jobName} · page {d.card.page}
							</p>
							<CardBody c={d.card} mediaUrl={jobMedia(d.jobId)} />
						</li>
					))}
					{shown.cards.length === 0 && <li className="text-sm text-muted-foreground">Nothing here.</li>}
					{shown.cards.length > SHOWN_MAX && <li className="text-xs text-muted-foreground">Showing the first {SHOWN_MAX} of {shown.cards.length}. Open a PDF to see all of its cards.</li>}
				</ul>
			)}
		</div>
	);
}

/**
 * The tools under the subdeck list. They only need PDFs and drafts to be useful: a course without any PDF shows just the
 * list tools (a file of subdeck names, the tidy-up) — the drafts' labels and the duplicate check wait for the first PDF.
 */
export function SubdeckTools({ course, onChanged }: { course: CreateCourse; onChanged: () => void }) {
	const [showDuplicates, setShowDuplicates] = useState(false);
	return (
		<section className="flex flex-col gap-3 rounded-xl border bg-card p-4" aria-label="Subdeck tools" data-testid="course-subdeck-tools">
			<h3 className="text-sm font-medium">Subdeck tools</h3>
			<ListTools course={course} onChanged={onChanged} />
			{course.jobs > 0 && (
				<>
					<div className="border-t" />
					<DraftLabels course={course} />
					<div>
						<Button variant="outline" size="sm" onClick={() => setShowDuplicates((v) => !v)} data-testid="course-dup-toggle">
							{showDuplicates ? "Hide duplicates" : "Look for duplicates across the PDFs"}
						</Button>
					</div>
					{showDuplicates && <DuplicatesPanel scope={{ courseId: course.id }} onChanged={onChanged} />}
				</>
			)}
		</section>
	);
}
