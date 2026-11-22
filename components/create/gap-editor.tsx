"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PlusIcon, Trash2Icon, Undo2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { studyApi as api, postJson } from "@/components/study/api";
import { type Box, boxBetween, CLOZE_COLORS, type GapEditorView, type GapEditResult, HANDLES, type Handle, handlePoint, isDrawn, moveBox, resizeBox } from "@/src/core";

/** One gap as the editor holds it while the learner works: `n` for a gap the card has, none for a new one. */
interface Row {
	key: string;
	n?: number;
	term: string;
	number: string;
	kind: "cover" | "point";
	box: Box | null;
}

const rowsOf = (view: GapEditorView): Row[] => view.gaps.map((g) => ({ key: `g${g.n}`, n: g.n, term: g.term, number: g.number, kind: g.kind, box: g.box }));
const colorOf = (n: number | undefined, i: number): string => CLOZE_COLORS[((n ?? i + 1) - 1) % CLOZE_COLORS.length]!;
const same = (a: Row[], b: Row[]): boolean => JSON.stringify(a.map(({ key: _k, ...r }) => r)) === JSON.stringify(b.map(({ key: _k, ...r }) => r));

const pct = (v: number) => `${(v * 100).toFixed(3)}%`;
const frame = (b: Box): React.CSSProperties => ({ left: pct(b[0]), top: pct(b[1]), width: pct(b[2] - b[0]), height: pct(b[3] - b[1]) });
const HANDLE_GAP = 8;

type Drag = { key: string; kind: Handle | "move"; from: [number, number]; box: Box };

/**
 * The gap editor of a whole-figure card (Learnbox 2.0, 2026-11-22): the card's picture big, every gap a numbered box on it in the gap's
 * colour. A box is moved by dragging it and sized at its handles; ✕ takes a gap out; "Add gap" draws a new box and asks for its term.
 * "Save" sends the whole list (`POST …/gaps/edit`), and the last save can be put back. The picture is the page itself cut to the figure, so
 * nothing in it is covered while the boxes are placed.
 */
export function GapEditor({ jobId, cardId, onClose, onSaved }: { jobId: string; cardId: string; onClose: () => void; onSaved?: (result: GapEditResult) => void }) {
	const base = `/api/create/jobs/${encodeURIComponent(jobId)}/cards/${encodeURIComponent(cardId)}/gaps`;
	const [view, setView] = useState<GapEditorView | null>(null);
	const [rows, setRows] = useState<Row[]>([]);
	const [selected, setSelected] = useState<string | null>(null);
	/** Drawing a box: for a new gap (null) or for the gap of this key (one without a place yet). */
	const [drawing, setDrawing] = useState<{ key: string | null } | null>(null);
	const [live, setLive] = useState<Box | null>(null);
	const [anchor, setAnchor] = useState<[number, number] | null>(null);
	const [ratio, setRatio] = useState<number | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [canUndo, setCanUndo] = useState(false);
	const layer = useRef<HTMLDivElement>(null);
	const drag = useRef<Drag | null>(null);
	const counter = useRef(0);
	const termRefs = useRef(new Map<string, HTMLInputElement>());
	const [focusKey, setFocusKey] = useState<string | null>(null);

	const take = useCallback((v: GapEditorView) => {
		setView(v);
		setRows(rowsOf(v));
		setSelected(null);
	}, []);

	useEffect(() => {
		let gone = false;
		api<GapEditorView>(`${base}/edit`)
			.then((v) => !gone && take(v))
			.catch((e: unknown) => !gone && setError(e instanceof Error ? e.message : String(e)));
		return () => {
			gone = true;
		};
	}, [base, take]);

	useEffect(() => {
		if (!focusKey) return;
		termRefs.current.get(focusKey)?.focus();
		setFocusKey(null);
	}, [focusKey, rows]);

	const dirty = view !== null && !same(rows, rowsOf(view));
	const count = rows.length + (view?.fixedGaps ?? 0);
	const full = view !== null && count >= view.max;
	const missing = rows.filter((r) => !r.term.trim() || !r.box);

	const close = useCallback(() => {
		if (busy) return;
		if (dirty && !window.confirm("Discard the changes to these gaps?")) return;
		onClose();
	}, [busy, dirty, onClose]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				if (drawing) {
					setDrawing(null);
					setLive(null);
					setAnchor(null);
				} else close();
			} else if ((e.key === "Delete" || e.key === "Backspace") && !typing && selected) {
				e.preventDefault();
				setRows((rs) => rs.filter((r) => r.key !== selected));
				setSelected(null);
			}
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [close, drawing, selected]);

	const update = (key: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

	const point = (e: React.PointerEvent): [number, number] => {
		const r = layer.current!.getBoundingClientRect();
		return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
	};

	/** Keep the pointer while dragging, also outside the picture (a pointer the browser no longer knows is let go). */
	const capture = (e: React.PointerEvent<HTMLDivElement>) => {
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {
			// no active pointer of that id: the drag still works inside the picture
		}
	};

	function down(e: React.PointerEvent<HTMLDivElement>) {
		if (busy) return;
		if (drawing) {
			const p = point(e);
			setAnchor(p);
			setLive(boxBetween(p, p));
			capture(e);
			return;
		}
		const el = e.target as HTMLElement;
		const key = el.dataset.key;
		const kind = el.dataset.handle as Handle | "move" | undefined;
		if (!key || !kind) {
			setSelected(null);
			return;
		}
		const row = rows.find((r) => r.key === key);
		if (!row?.box) return;
		setSelected(key);
		drag.current = { key, kind, from: point(e), box: row.box };
		capture(e);
	}

	function move(e: React.PointerEvent<HTMLDivElement>) {
		if (drawing && anchor) {
			setLive(boxBetween(anchor, point(e)));
			return;
		}
		const d = drag.current;
		if (!d) return;
		const p = point(e);
		const [dx, dy] = [p[0] - d.from[0], p[1] - d.from[1]];
		update(d.key, { box: d.kind === "move" ? moveBox(d.box, dx, dy) : resizeBox(d.box, d.kind, dx, dy) });
	}

	function up(e: React.PointerEvent<HTMLDivElement>) {
		if (drawing && anchor) {
			const box = boxBetween(anchor, point(e));
			setAnchor(null);
			setLive(null);
			if (isDrawn(box)) {
				if (drawing.key) {
					update(drawing.key, { box });
					setSelected(drawing.key);
				} else {
					const key = `new${++counter.current}`;
					setRows((rs) => [...rs, { key, term: "", number: "", kind: "cover", box }]);
					setSelected(key);
					setFocusKey(key);
				}
				setDrawing(null);
			}
		}
		drag.current = null;
	}

	async function save() {
		if (!view || busy) return;
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			const out = await api<GapEditResult>(`${base}/edit`, postJson({ gaps: rows.map((r) => ({ ...(r.n === undefined ? {} : { n: r.n }), term: r.term, number: r.number, kind: r.kind, box: r.box })) }));
			take(out.view);
			setCanUndo(out.undo);
			const c = out.changes;
			const parts = [c.moved.length && `${c.moved.length} moved`, c.added.length && `${c.added.length} added`, c.removed.length && `${c.removed.length} taken out`, c.renamed.length && `${c.renamed.length} renamed`].filter(Boolean);
			const study = out.study ? ` · collection: ${[out.study.updated && `${out.study.updated} updated`, out.study.created && `${out.study.created} new`, out.study.removed && `${out.study.removed} deleted`].filter(Boolean).join(", ") || "nothing to change"}` : "";
			setNotice(parts.length ? `Saved: ${parts.join(", ")}${study}.` : "Nothing changed.");
			onSaved?.(out);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	async function undo() {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			const out = await api<GapEditResult>(`${base}/undo`, postJson({}));
			take(out.view);
			setCanUndo(false);
			setNotice("The last save was put back.");
			onSaved?.(out);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	const fig = view?.figure;
	const fw = fig ? fig[2] - fig[0] : 1;
	const fh = fig ? fig[3] - fig[1] : 1;
	const sel = rows.find((r) => r.key === selected && r.box);

	return createPortal(
		<div className="fixed inset-0 z-50 flex bg-background/90 p-3" data-testid="gap-editor">
			<div role="dialog" aria-modal="true" aria-label="Edit gaps" className="flex min-h-0 w-full flex-col gap-3 rounded-xl border bg-card p-3 shadow-xl lg:flex-row">
				<div className="flex min-h-0 min-w-0 flex-1 flex-col items-center gap-2 overflow-auto">
					{drawing && (
						<p className="w-full rounded-md border border-orange-400/60 p-2 text-xs" role="status" data-testid="gap-draw-hint">
							{drawing.key ? "Draw the box of this gap on the picture." : "Draw the box of the new gap: around the name to cover, or around the printed number."} Esc stops.
						</p>
					)}
					{fig && (
						<div
							ref={layer}
							className={`relative shrink-0 touch-none select-none overflow-hidden rounded border bg-white ${drawing ? "cursor-crosshair" : ""}`}
							style={{ width: `min(100%, calc(82vh * ${(ratio ?? (fw / fh) * 0.77).toFixed(4)}))`, aspectRatio: String(ratio ?? (fw / fh) * 0.77) }}
							onPointerDown={down}
							onPointerMove={move}
							onPointerUp={up}
							onLostPointerCapture={() => {
								// the pointer went away (window left, a system gesture): the drag ends where it is
								drag.current = null;
								setAnchor(null);
								setLive(null);
							}}
							data-testid="gap-picture"
						>
							{/* the page, cut to the figure: nothing covered while the boxes are placed */}
							{/* eslint-disable-next-line @next/next/no-img-element */}
							<img
								src={view.imageUrl}
								alt={`Page ${view.page}`}
								draggable={false}
								className="pointer-events-none absolute max-w-none"
								style={{ width: `${100 / fw}%`, height: `${100 / fh}%`, left: `${(-fig[0] / fw) * 100}%`, top: `${(-fig[1] / fh) * 100}%` }}
								onLoad={(e) => {
									const im = e.currentTarget;
									if (im.naturalWidth && im.naturalHeight) setRatio((fw * im.naturalWidth) / (fh * im.naturalHeight));
								}}
							/>
							{view.others.map((b, i) => (
								<div key={`o${i}`} className="pointer-events-none absolute bg-neutral-400/80" style={frame(b)} title="Asked by another card of this figure" data-testid="gap-other" />
							))}
							{rows.map((r, i) =>
								r.box ? (
									<div
										key={r.key}
										data-key={r.key}
										data-handle="move"
										data-testid="gap-box"
										className={`absolute border-2 ${drawing ? "pointer-events-none" : "cursor-move"} ${r.kind === "cover" ? "" : "rounded-full"}`}
										style={{ ...frame(r.box), borderColor: colorOf(r.n, i), background: r.kind === "cover" ? `${colorOf(r.n, i)}33` : "transparent", boxShadow: r.key === selected ? `0 0 0 2px white, 0 0 0 4px ${colorOf(r.n, i)}` : undefined }}
									>
										<span data-key={r.key} data-handle="move" className="absolute -left-0.5 -top-5 rounded-sm px-1 text-[11px] leading-4 text-white" style={{ background: colorOf(r.n, i) }}>
											{r.n ?? "new"}
										</span>
									</div>
								) : null,
							)}
							{sel?.box &&
								!drawing &&
								HANDLES.map((h) => {
									const [x, y] = handlePoint(sel.box!, h);
									const out = (axis: "w" | "n") => (h.includes(axis) ? -HANDLE_GAP : h.includes(axis === "w" ? "e" : "s") ? HANDLE_GAP : 0);
									return (
										<div
											key={h}
											data-key={sel.key}
											data-handle={h}
											className="absolute size-3 rounded-sm border border-white bg-orange-500"
											style={{ left: pct(x), top: pct(y), transform: `translate(calc(-50% + ${out("w")}px), calc(-50% + ${out("n")}px))`, cursor: `${h}-resize` }}
										/>
									);
								})}
							{live && <div className="pointer-events-none absolute border-2 border-dashed border-orange-400 bg-orange-400/20" style={frame(live)} />}
						</div>
					)}
					{!view && !error && <p className="text-sm text-muted-foreground">Loading the picture…</p>}
				</div>

				<div className="flex w-full shrink-0 flex-col gap-2 lg:w-96">
					<div className="flex items-center gap-2">
						<h2 className="flex-1 text-sm font-semibold">Gaps of this card</h2>
						{view && (
							<span className="text-xs text-muted-foreground" data-testid="gap-count">
								{count} of {view.max}
							</span>
						)}
						<Button variant="ghost" size="icon-sm" onClick={close} aria-label="Close" disabled={busy}>
							<XIcon />
						</Button>
					</div>
					{view?.adopted && <p className="text-xs text-muted-foreground">This card is in your collection: a moved gap keeps its progress, a gap taken out deletes its card (Undo brings it back), a new gap is a new card.</p>}
					{view && view.fixedGaps > 0 && <p className="text-xs text-muted-foreground">{view.fixedGaps} more gap{view.fixedGaps === 1 ? " stands" : "s stand"} on a line with other gaps and stay{view.fixedGaps === 1 ? "s" : ""} as {view.fixedGaps === 1 ? "it is" : "they are"}.</p>}
					<ol className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto" data-testid="gap-rows">
						{rows.map((r, i) => (
							<li
								key={r.key}
								className={`flex flex-col gap-1 rounded-md border p-1.5 ${r.key === selected ? "border-orange-400" : ""}`}
								onClick={() => r.box && setSelected(r.key)}
								data-testid="gap-row"
							>
								<div className="flex items-center gap-1">
									<span className="w-9 shrink-0 rounded-sm px-1 text-center text-[11px] leading-5 text-white" style={{ background: colorOf(r.n, i) }}>
										{r.n ?? "new"}
									</span>
									<input
										type="text"
										className="w-12 shrink-0 rounded border bg-background px-1 py-0.5 text-xs"
										placeholder="No."
										aria-label="Printed number"
										value={r.number}
										onChange={(e) => update(r.key, { number: e.target.value })}
									/>
									<input
										ref={(el) => {
											if (el) termRefs.current.set(r.key, el);
											else termRefs.current.delete(r.key);
										}}
										type="text"
										className="min-w-0 flex-1 rounded border bg-background px-1 py-0.5 text-xs"
										placeholder="Term"
										aria-label="Term"
										value={r.term}
										onChange={(e) => update(r.key, { term: e.target.value })}
										data-testid="gap-term"
									/>
									<Button
										variant="ghost"
										size="icon-xs"
										aria-label={`Take gap ${r.n ?? "new"} out`}
										disabled={busy}
										onClick={(e) => {
											e.stopPropagation();
											setRows((rs) => rs.filter((x) => x.key !== r.key));
											if (selected === r.key) setSelected(null);
										}}
										data-testid="gap-delete"
									>
										<Trash2Icon />
									</Button>
								</div>
								<div className="flex items-center gap-1 pl-10 text-[11px] text-muted-foreground">
									<select
										className="rounded border bg-background px-1 py-0.5"
										aria-label="What the box does"
										value={r.kind}
										onChange={(e) => update(r.key, { kind: e.target.value as Row["kind"] })}
										data-testid="gap-kind"
									>
										<option value="cover">Covers the name</option>
										<option value="point">Points at a number</option>
									</select>
									{!r.box && (
										<Button variant="outline" size="xs" disabled={busy || drawing !== null} onClick={() => setDrawing({ key: r.key })}>
											Place in picture
										</Button>
									)}
								</div>
							</li>
						))}
					</ol>
					{error && (
						<p className="rounded-md border border-red-500/40 p-2 text-xs text-red-400" role="alert">
							{error}
						</p>
					)}
					{notice && (
						<p className="text-xs text-muted-foreground" role="status" data-testid="gap-notice">
							{notice}
						</p>
					)}
					<div className="flex flex-wrap items-center gap-2">
						<Button variant="outline" size="sm" disabled={!view || busy || full || drawing !== null} onClick={() => setDrawing({ key: null })} data-testid="gap-add" title={full ? `A card may have at most ${view?.max} gaps` : undefined}>
							<PlusIcon /> Add gap
						</Button>
						{canUndo && !dirty && (
							<Button variant="outline" size="sm" disabled={busy} onClick={() => void undo()} data-testid="gap-undo">
								<Undo2Icon /> Undo save
							</Button>
						)}
						<span className="flex-1" />
						<Button variant="ghost" size="sm" disabled={busy || !dirty} onClick={() => view && take(view)}>
							Reset
						</Button>
						<Button size="sm" disabled={busy || !dirty || missing.length > 0 || rows.length + (view?.fixedGaps ?? 0) === 0} onClick={() => void save()} data-testid="gap-save">
							{busy ? "Saving…" : "Save"}
						</Button>
					</div>
					{dirty && missing.length > 0 && <p className="text-[11px] text-muted-foreground">Every gap needs a term and a place in the picture.</p>}
				</div>
			</div>
		</div>,
		document.body,
	);
}
