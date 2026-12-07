"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { studyApi as api, postJson } from "@/components/study/api";
import { readRunSubdeck } from "@/src/core";
import type { CardDensity, CardLatinMode, CardMaterialKind, CreateCourse, CreateJobSummary, CreateLanguage, LectureSource } from "@/src/core";

const DENSITIES: { value: CardDensity; label: string }[] = [
	{ value: "brief", label: "Brief — core facts only" },
	{ value: "normal", label: "Normal" },
	{ value: "thorough", label: "Thorough — important details too" },
	{ value: "concept", label: "Concept questions — understanding, few per PDF" },
];

const LANGUAGES: { value: CreateLanguage; label: string }[] = [
	{ value: "en", label: "English" },
	{ value: "de", label: "German" },
	{ value: "auto", label: "As the page" },
];

const LATIN: { value: CardLatinMode; label: string }[] = [
	{ value: "auto", label: "Automatic (by title)" },
	{ value: "on", label: "On" },
	{ value: "off", label: "Off" },
];

const KINDS: { value: CardMaterialKind; label: string }[] = [
	{ value: "lecture", label: "Lecture slides" },
	{ value: "practical", label: "Practical / lab course" },
];

const field = "flex flex-col gap-1 text-xs text-muted-foreground";
const control = "h-9 rounded-md border bg-background px-2 text-sm text-foreground";
const check = "flex items-center gap-2 text-sm text-foreground";

/** Settings for one flashcard job over a library PDF (MedAnki's card settings); "Create cards" makes the job and starts it, "Prepare first" makes it and opens the pages without starting (look through the PDF, skip pages). */
export function NewCardsForm({
	lecture,
	courses = [],
	defaultCourseId,
	onCreated,
	onCancel,
}: {
	lecture: LectureSource;
	/** The courses the PDF can be made for. */
	courses?: Pick<CreateCourse, "id" | "name" | "topics" | "strict" | "exams">[];
	/** The course the form starts with (the PDF's own, or the one a link names). */
	defaultCourseId?: string;
	onCreated: (job: CreateJobSummary) => void;
	onCancel: () => void;
}) {
	const start = courses.find((c) => c.id === defaultCourseId);
	const [courseId, setCourseId] = useState(start?.id ?? "");
	// the exams of the PDF, which the cards of the run inherit when they land in the PDF's course (2026-12)
	const inherited = courseId !== "" && courseId === lecture.courseId ? (courses.find((c) => c.id === courseId)?.exams ?? []).filter((e) => lecture.exams?.includes(e.id)) : [];
	const [density, setDensity] = useState<CardDensity>("normal");
	const [language, setLanguage] = useState<CreateLanguage>("en");
	const [kind, setKind] = useState<CardMaterialKind>("lecture");
	const [latinTerms, setLatinTerms] = useState<CardLatinMode>("auto");
	const [from, setFrom] = useState(1);
	const [to, setTo] = useState(0);
	const [atlas, setAtlas] = useState(false);
	const [gapOnly, setGapOnly] = useState(false);
	// the one subdeck of the run: all its cards go there (typed by the learner; a course does not fill it)
	const [focus, setFocus] = useState("");
	const [focusStrict, setFocusStrict] = useState(false);
	const [vocab, setVocab] = useState(false);
	const [vocabLang, setVocabLang] = useState("Czech");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function submit(autostart: boolean) {
		const typed = readRunSubdeck(focus);
		if (typed.error) {
			setError(typed.error);
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const out = await api<{ job: CreateJobSummary }>(
				"/api/create/jobs",
				postJson({
					kind: "cards",
					lectureId: lecture.id,
					...(autostart ? {} : { autostart: false }),
					...(courseId ? { courseId } : {}),
					settings: {
						density,
						language,
						kind,
						latinTerms,
						pageFrom: from,
						pageTo: to,
						wholeImageCards: atlas || gapOnly,
						gapImagesOnly: gapOnly,
						focusTopics: typed.topics,
						focusStrict: focusStrict && typed.topics.length > 0,
						vocab,
						vocabLang,
					},
				}),
			);
			onCreated(out.job);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
			setBusy(false);
		}
	}

	return (
		<form
			className="flex flex-col gap-3 rounded-lg border bg-card p-4"
			data-testid="new-cards-form"
			onSubmit={(e) => {
				e.preventDefault();
				void submit(true);
			}}
		>
			<h2 className="text-sm">
				Flashcards from <span className="font-medium">{lecture.title}</span>
			</h2>
			<div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
				<label className={`${field} col-span-2 sm:col-span-1`}>
					How many cards
					<select className={control} value={density} onChange={(e) => setDensity(e.target.value as CardDensity)}>
						{DENSITIES.map((d) => (
							<option key={d.value} value={d.value}>
								{d.label}
							</option>
						))}
					</select>
				</label>
				<label className={field}>
					Language
					<select className={control} value={language} onChange={(e) => setLanguage(e.target.value as CreateLanguage)}>
						{LANGUAGES.map((l) => (
							<option key={l.value} value={l.value}>
								{l.label}
							</option>
						))}
					</select>
				</label>
				<label className={field}>
					Material
					<select className={control} value={kind} onChange={(e) => setKind(e.target.value as CardMaterialKind)}>
						{KINDS.map((k) => (
							<option key={k.value} value={k.value}>
								{k.label}
							</option>
						))}
					</select>
				</label>
				<label className={field}>
					From page
					<Input type="number" min={1} max={lecture.pages ?? undefined} value={from} onChange={(e) => setFrom(Number(e.target.value))} />
				</label>
				<label className={field}>
					To page (0 = end)
					<Input type="number" min={0} max={lecture.pages ?? undefined} value={to} onChange={(e) => setTo(Number(e.target.value))} />
				</label>
				<label className={field}>
					Latin terms (with English addition)
					<select className={control} value={latinTerms} onChange={(e) => setLatinTerms(e.target.value as CardLatinMode)}>
						{LATIN.map((l) => (
							<option key={l.value} value={l.value}>
								{l.label}
							</option>
						))}
					</select>
				</label>
			</div>

			{courses.length > 0 && (
				<label className={field}>
					Course (optional)
					<select className={control} value={courseId} onChange={(e) => setCourseId(e.target.value)} data-testid="cards-course">
						<option value="">No course</option>
						{courses.map((c) => (
							<option key={c.id} value={c.id}>
								{c.name}
								{c.topics.length > 0 ? ` (${c.topics.length} subdecks)` : ""}
							</option>
						))}
					</select>
				</label>
			)}
			{inherited.length > 0 && (
				<p className="text-xs text-muted-foreground" data-testid="cards-exams">
					Exams (from this PDF): <span className="text-foreground">{inherited.map((e) => e.name).join(", ")}</span> — the cards belong to them too
				</p>
			)}
			<label className={field}>
				Subdeck (optional) — all cards of this PDF go into it; one topic
				<Input value={focus} onChange={(e) => setFocus(e.target.value)} placeholder="e.g. Skull" data-testid="cards-focus" />
			</label>
			{focus.trim() && (
				<label className={check}>
					<input type="checkbox" className="size-4" checked={focusStrict} onChange={(e) => setFocusStrict(e.target.checked)} />
					Only this subdeck (skip pages about anything else)
				</label>
			)}

			<label className={check}>
				<input type="checkbox" className="size-4" checked={atlas || gapOnly} disabled={gapOnly} onChange={(e) => setAtlas(e.target.checked)} data-testid="cards-atlas" />
				Atlas mode — one gap-text card per labelled figure instead of one card per label
			</label>
			<label className={check}>
				<input
					type="checkbox"
					className="size-4"
					checked={gapOnly}
					onChange={(e) => {
						setGapOnly(e.target.checked);
						if (e.target.checked) setVocab(false); // a vocabulary sheet has no figures
					}}
					data-testid="cards-gap-only"
				/>
				Only gap images — just the gap card of each labelled figure (no question cards; pages without a labelled figure are skipped)
			</label>
			<label className={check}>
				<input
					type="checkbox"
					className="size-4"
					checked={vocab}
					onChange={(e) => {
						setVocab(e.target.checked);
						if (e.target.checked) setGapOnly(false);
					}}
					data-testid="cards-vocab"
				/>
				Vocabulary sheet of a language course — plain word pairs, at most 10 per page
			</label>
			{vocab && (
				<label className={field}>
					Course language
					<Input value={vocabLang} onChange={(e) => setVocabLang(e.target.value)} maxLength={40} />
				</label>
			)}

			{error && (
				<p className="text-sm text-red-400" role="alert">
					{error}
				</p>
			)}
			<div className="flex gap-2">
				<Button type="submit" size="sm" disabled={busy} data-testid="new-cards-submit">
					{busy ? "Starting…" : "Create cards"}
				</Button>
				<Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void submit(false)} data-testid="new-cards-prepare">
					Prepare first
				</Button>
				<Button type="button" variant="ghost" size="sm" onClick={onCancel}>
					Cancel
				</Button>
			</div>
			<p className="text-xs text-muted-foreground/70">
				Claude reads each page with your Claude sign-in and writes draft cards. Nothing is added to your cards until you adopt it. “Prepare first” opens the pages without starting: look through the PDF and skip pages, then start.
			</p>
		</form>
	);
}
