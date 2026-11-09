"use client";

import { useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import { patchJson, studyApi as api } from "@/components/study/api";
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
}: {
	courseId: string;
	subdecks: readonly StudySubdeck[];
	onChanged: () => void;
	defaultOpen?: boolean;
}) {
	const [open, setOpen] = useState(defaultOpen);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	if (subdecks.length === 0) return null;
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
								<span className="shrink-0 tabular-nums text-muted-foreground">
									{s.total} {s.total === 1 ? "card" : "cards"}
									{s.unseen > 0 && ` · ${s.unseen} new`}
								</span>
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
