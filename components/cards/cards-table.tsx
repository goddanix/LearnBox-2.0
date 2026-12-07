"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CardRow, CardSortKey } from "@/src/core";
import { CARD_COLUMNS, cellText, dueLabel, type CardSort } from "./card-columns";

/** Row height in px: the list is windowed (only the rows in view exist), so it must be fixed. */
export const ROW_HEIGHT = 30;
const OVERSCAN = 12;
/** Rows drawn when the table has not been measured yet (first paint, tests). */
const FALLBACK_HEIGHT = 600;

export interface RowClick {
	meta: boolean;
	shift: boolean;
}

/**
 * The table of the Cards screen: a head whose columns sort on click, and the rows — a few thousand of them — windowed so only
 * the visible ones are in the page. The selection is the parent's (core/card-selection.ts); this draws it and reports clicks.
 * The table takes keyboard focus on a click so the arrows, ⌘A and Delete reach the parent's handler.
 */
export function CardsTable({
	rows,
	columns,
	sort,
	selected,
	cursor,
	now,
	onSort,
	onRowClick,
	onKeyDown,
}: {
	rows: readonly CardRow[];
	columns: readonly CardSortKey[];
	sort: CardSort;
	selected: ReadonlySet<string>;
	/** The row the keyboard walks from: kept in view. */
	cursor: string | null;
	now: Date;
	onSort: (key: CardSortKey) => void;
	onRowClick: (id: string, mods: RowClick) => void;
	onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
}) {
	const scroller = useRef<HTMLDivElement>(null);
	const [scrollTop, setScrollTop] = useState(0);
	const [viewHeight, setViewHeight] = useState(FALLBACK_HEIGHT);
	const shown = CARD_COLUMNS.filter((c) => columns.includes(c.key));
	const width = shown.reduce((sum, c) => sum + c.width, 0);

	useEffect(() => {
		const el = scroller.current;
		if (!el) return;
		const measure = () => setViewHeight(el.clientHeight || FALLBACK_HEIGHT);
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	// the keyboard walks the selection: keep the row it lands on in view
	useEffect(() => {
		const el = scroller.current;
		if (!el || cursor === null) return;
		const i = rows.findIndex((r) => r.id === cursor);
		if (i < 0) return;
		const top = i * ROW_HEIGHT;
		const body = el.clientHeight - ROW_HEIGHT; // the sticky head covers one row
		if (top < el.scrollTop) el.scrollTop = top;
		else if (top + ROW_HEIGHT > el.scrollTop + body) el.scrollTop = top + ROW_HEIGHT - body;
	}, [cursor, rows]);

	const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
	const last = Math.min(rows.length, Math.ceil((scrollTop + viewHeight) / ROW_HEIGHT) + OVERSCAN);
	const visible = rows.slice(first, last);

	return (
		<div
			ref={scroller}
			role="grid"
			aria-label="Cards"
			aria-rowcount={rows.length}
			aria-multiselectable="true"
			tabIndex={0}
			data-testid="cards-table"
			onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
			onKeyDown={onKeyDown}
			className="min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-1 focus-visible:ring-ring/40"
		>
			<div style={{ width, minWidth: "100%" }}>
				<div role="row" className="sticky top-0 z-10 flex border-b bg-background text-xs uppercase tracking-wider text-muted-foreground" style={{ height: ROW_HEIGHT }}>
					{shown.map((c) => {
						const active = sort.key === c.key;
						return (
							<button
								key={c.key}
								type="button"
								role="columnheader"
								aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
								data-testid={`cards-head-${c.key}`}
								onClick={() => onSort(c.key)}
								style={{ width: c.width }}
								className={cn("flex shrink-0 items-center gap-1 px-2 transition-colors hover:text-foreground", c.numeric ? "justify-end" : "justify-start", active && "text-foreground")}
							>
								<span className="truncate">{c.label}</span>
								{active && (sort.dir === "asc" ? <ArrowUpIcon className="size-3 shrink-0" /> : <ArrowDownIcon className="size-3 shrink-0" />)}
							</button>
						);
					})}
				</div>
				<div style={{ height: rows.length * ROW_HEIGHT, position: "relative" }}>
					{visible.map((r, k) => {
						const isSelected = selected.has(r.id);
						return (
							<div
								key={r.id}
								role="row"
								aria-selected={isSelected}
								data-testid="cards-row"
								data-id={r.id}
								data-paused={r.paused || undefined}
								data-deleted={r.deleted || undefined}
								onMouseDown={(e) => {
									// a click selects; a Shift-click must not start a text selection
									if (e.shiftKey) e.preventDefault();
								}}
								onClick={(e) => onRowClick(r.id, { meta: e.metaKey || e.ctrlKey, shift: e.shiftKey })}
								style={{ position: "absolute", top: (first + k) * ROW_HEIGHT, height: ROW_HEIGHT, width: "100%" }}
								className={cn(
									"flex cursor-default items-center border-b border-border/40 text-sm",
									isSelected ? "bg-accent text-foreground" : "hover:bg-accent/40",
									r.paused && !isSelected && "text-muted-foreground/70",
									cursor === r.id && "ring-1 ring-inset ring-ring/50",
								)}
							>
								{shown.map((c) => (
									<Cell key={c.key} row={r} column={c} now={now} />
								))}
							</div>
						);
					})}
				</div>
			</div>
		</div>
	);
}

function Cell({ row, column, now }: { row: CardRow; column: (typeof CARD_COLUMNS)[number]; now: Date }) {
	const text = cellText(row, column.key, now);
	let tone = "";
	if (column.key === "status") {
		tone = row.paused ? "text-amber-400" : row.buried ? "text-sky-400" : row.status === "new" ? "text-blue-400" : row.status === "review" ? "text-emerald-400" : "text-orange-400";
	} else if (column.key === "due" && dueLabel(row.due, now).overdue) {
		tone = "text-amber-400";
	} else if (column.key === "tags" || column.key === "source" || column.key === "created") {
		tone = "text-muted-foreground";
	}
	return (
		<div role="gridcell" title={text} data-col={column.key} style={{ width: column.width }} className={cn("shrink-0 truncate px-2", column.numeric && "text-right tabular-nums", tone)}>
			{column.key === "question" && row.deleted && (
				<span data-testid="cards-row-deleted" className="mr-1.5 rounded bg-red-500/15 px-1 py-px text-[10px] uppercase tracking-wider text-red-400">
					Deleted
				</span>
			)}
			{text}
		</div>
	);
}
