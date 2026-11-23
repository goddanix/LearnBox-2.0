"use client";

import { useEffect, useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { pageRanges, type LectureContextData, type LectureCoverageView } from "@/src/core";

/**
 * The lecture-context card (Learnbox, 2026-10): the session's lecture pick —
 * message[0] of a session started with lectures. Scaffolding, not a turn:
 * minimal, muted, collapsed by default (the graph-context card's register);
 * expand reveals each lecture's picked topics with their pages and depth.
 * The model reads the same pick through the marker's own text; this card is
 * the learner's face of it.
 */
export function LectureContextCard({ data, chatId, refreshKey }: { data: LectureContextData; chatId?: string; refreshKey?: number }) {
	const [open, setOpen] = useState(false);
	const [coverage, setCoverage] = useState<LectureCoverageView | null>(null);
	useEffect(() => {
		if (!chatId) return;
		let live = true;
		fetch(`/api/chats/${encodeURIComponent(chatId)}/lecture-coverage`)
			.then((r) => (r.ok ? (r.json() as Promise<{ coverage: LectureCoverageView | null }>) : null))
			.then((body) => {
				if (live && body) setCoverage(body.coverage);
			})
			.catch(() => {});
		return () => {
			live = false;
		};
	}, [chatId, refreshKey]);
	const lectures = data?.lectures ?? [];
	const topics = lectures.reduce((n, l) => n + l.topics.length, 0);
	return (
		<div data-testid="lecture-context-card" className="my-1">
			<button
				type="button"
				data-testid="lecture-context-toggle"
				onClick={() => setOpen((v) => !v)}
				className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-dashed border-border/70 px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/40"
			>
				<ChevronRightIcon aria-hidden="true" className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
				<span className="font-medium">Lectures</span>
				<span className="min-w-0 flex-1 truncate">
					{topics} {topics === 1 ? "topic" : "topics"} · {lectures.length} {lectures.length === 1 ? "lecture" : "lectures"}
					{coverage && ` · ${coverage.readPages}/${coverage.totalPages} pages read · ${coverage.coveredTopics}/${coverage.totalTopics} topics covered`}
				</span>
			</button>
			{open && (
				<div data-testid="lecture-context-body" className="mt-1 space-y-2 rounded-lg border border-dashed border-border/70 px-4 py-3 text-xs">
					{lectures.map((lecture) => {
						const covered = coverage?.lectures.find((l) => l.id === lecture.id);
						return (
							<div key={lecture.id}>
								<div className="font-medium text-foreground/80">{lecture.title}</div>
								{lecture.topics.map((t) => {
									const state = covered?.topics.find((c) => c.id === t.id);
									const gaps = state ? [state.unreadPages.length > 0 ? `unread pp. ${pageRanges(state.unreadPages)}` : "", state.checks === 0 ? "no check yet" : ""].filter(Boolean).join(", ") : "";
									return (
										<div key={t.id} className="leading-relaxed" data-testid="lecture-topic" data-covered={state?.covered ? "true" : "false"}>
											<span className="text-foreground/80">{t.title}</span>
											<span className="text-muted-foreground">
												{" "}
												— pp. {t.pageStart}-{t.pageEnd} · {t.depth}
												{state && ` · ${state.covered ? "covered" : gaps}`}
											</span>
										</div>
									);
								})}
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}
