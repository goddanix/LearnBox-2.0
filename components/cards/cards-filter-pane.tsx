"use client";

import { useMemo, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { COURSE_STYLE } from "@/components/today/course-style";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { deckTerm, lineHasTerm, pdfTerm, tagTerm, unfiledTerm } from "@/src/core";
import type { CardFacetCount, CardFacets, CourseColor } from "@/src/core";
import { buildTagTree, filterTags, type TagNode } from "./tag-tree";

/**
 * The left pane of the Cards screen: the collection as a tree and a few filters — courses with their subdecks, status, tags, source,
 * importance, kind — each with the number of cards. A click writes its search term into the search line (replacing it), a ⌘/Ctrl-click
 * adds it to what is there (and takes it out again); what is on the line is highlighted. The counters are over ALL cards, not the search.
 */
export function CardsFilterPane({ facets, line, onTerm }: { facets: CardFacets | null; line: string; onTerm: (term: string, add: boolean) => void }) {
	if (!facets) {
		return (
			<aside aria-label="Filters" data-testid="cards-filters" className="w-56 shrink-0 overflow-y-auto border-r p-3 text-xs text-muted-foreground">
				Loading…
			</aside>
		);
	}
	const { status, origin, tier, kind } = facets;
	return (
		<aside aria-label="Filters" data-testid="cards-filters" className="flex w-56 shrink-0 flex-col gap-3 overflow-y-auto border-r p-2 pb-6">
			<Section title="Courses" testid="cards-facet-courses">
				{facets.courses.map((c) => (
					<CourseRow key={c.id} course={c} line={line} onTerm={onTerm} />
				))}
			</Section>
			<Section title="Status" testid="cards-facet-status">
				<Row label="New" term="is:new" count={status.new} line={line} onTerm={onTerm} />
				<Row label="Learning" term="is:learn" count={status.learn} line={line} onTerm={onTerm} />
				<Row label="Review" term="is:review" count={status.review} line={line} onTerm={onTerm} />
				<Row label="Due" term="is:due" count={status.due} line={line} onTerm={onTerm} />
				<Row label="Paused" term="is:suspended" count={status.suspended} line={line} onTerm={onTerm} />
				<Row label="Buried" term="is:buried" count={status.buried} line={line} onTerm={onTerm} />
			</Section>
			<Section title="Tags" testid="cards-facet-tags">
				<TagSection tags={facets.tags} line={line} onTerm={onTerm} />
			</Section>
			<Section title="Source" testid="cards-facet-source">
				<PdfRow count={origin.pdf} pdfs={facets.pdfs} line={line} onTerm={onTerm} />
				<Row label="Anki" term="origin:anki" count={origin.anki} line={line} onTerm={onTerm} />
				<Row label="Lessons" term="origin:graph" count={origin.graph} line={line} onTerm={onTerm} />
				<Row label="Manual" term="origin:manual" count={origin.manual} line={line} onTerm={onTerm} />
			</Section>
			<Section title="Importance" testid="cards-facet-importance">
				<Row label="Core knowledge" term="core" count={tier.core} line={line} onTerm={onTerm} />
				<Row label="Tier 1 · core" term="tier:1" count={tier[1]} line={line} onTerm={onTerm} />
				<Row label="Tier 2 · good to know" term="tier:2" count={tier[2]} line={line} onTerm={onTerm} />
				<Row label="Tier 3 · detail" term="tier:3" count={tier[3]} line={line} onTerm={onTerm} />
				<Row label="Not set" term="tier:none" count={tier.none} line={line} onTerm={onTerm} />
			</Section>
			<Section title="Kind" testid="cards-facet-kind">
				<Row label="Basic" term="kind:basic" count={kind.basic} line={line} onTerm={onTerm} />
				<Row label="Cloze" term="kind:cloze" count={kind.cloze} line={line} onTerm={onTerm} />
				<Row label="Occlusion" term="kind:occlusion" count={kind.occlusion} line={line} onTerm={onTerm} />
				<Row label="Multiple choice" term="kind:mcq" count={kind.mcq} line={line} onTerm={onTerm} />
			</Section>
		</aside>
	);
}

function Section({ title, testid, children }: { title: string; testid: string; children: React.ReactNode }) {
	const [open, setOpen] = useState(true);
	return (
		<section data-testid={testid} aria-label={title} className="flex flex-col gap-0.5">
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen((v) => !v)}
				className="flex items-center gap-1 px-1 py-0.5 text-left text-xs uppercase tracking-widest text-muted-foreground/70 transition-colors hover:text-foreground"
			>
				{open ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />}
				{title}
			</button>
			{open && children}
		</section>
	);
}

interface RowProps {
	label: string;
	term: string;
	count: number;
	line: string;
	onTerm: (term: string, add: boolean) => void;
	indent?: number;
	dot?: CourseColor;
	/** A caret to the left that opens / closes the children (the row itself still filters). */
	caret?: { open: boolean; toggle: () => void };
}

function Row({ label, term, count, line, onTerm, indent = 0, dot, caret }: RowProps) {
	const active = lineHasTerm(line, term);
	return (
		<div className="flex items-center" style={{ paddingLeft: indent * 12 }}>
			{caret ? (
				<button type="button" aria-label={caret.open ? "Collapse" : "Expand"} aria-expanded={caret.open} onClick={caret.toggle} className="flex size-5 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground">
					{caret.open ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />}
				</button>
			) : (
				<span className="size-5 shrink-0" aria-hidden="true" />
			)}
			<button
				type="button"
				data-testid="cards-facet"
				data-term={term}
				aria-pressed={active}
				disabled={count === 0 && !active}
				onClick={(e) => onTerm(term, e.metaKey || e.ctrlKey)}
				title={`${label} — click to search, ⌘-click to add to the search`}
				className={cn(
					"flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent",
					active ? "bg-accent text-foreground" : "text-muted-foreground",
				)}
			>
				{dot && <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", COURSE_STYLE[dot].dot)} />}
				<span className="min-w-0 flex-1 truncate">{label}</span>
				<span className="shrink-0 tabular-nums text-muted-foreground/70">{count}</span>
			</button>
		</div>
	);
}

function CourseRow({ course, line, onTerm }: { course: CardFacets["courses"][number]; line: string; onTerm: (term: string, add: boolean) => void }) {
	const [open, setOpen] = useState(false);
	const hasChildren = course.subdecks.length > 0;
	return (
		<>
			<Row
				label={course.name}
				term={deckTerm(course.name)}
				count={course.total}
				line={line}
				onTerm={onTerm}
				dot={course.color as CourseColor}
				caret={hasChildren ? { open, toggle: () => setOpen((v) => !v) } : undefined}
			/>
			{open && (
				<>
					{course.subdecks.map((s) => (
						<Row key={s.name} label={s.name} term={deckTerm(course.name, s.name)} count={s.count} line={line} onTerm={onTerm} indent={1.5} />
					))}
					{course.unfiled > 0 && <Row label="No subdeck" term={unfiledTerm(course.name)} count={course.unfiled} line={line} onTerm={onTerm} indent={1.5} />}
				</>
			)}
		</>
	);
}

function PdfRow({ count, pdfs, line, onTerm }: { count: number; pdfs: readonly CardFacetCount[]; line: string; onTerm: (term: string, add: boolean) => void }) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Row label="PDFs" term="origin:pdf" count={count} line={line} onTerm={onTerm} caret={pdfs.length > 0 ? { open, toggle: () => setOpen((v) => !v) } : undefined} />
			{open && pdfs.map((p) => <Row key={p.name} label={p.name} term={pdfTerm(p.name)} count={p.count} line={line} onTerm={onTerm} indent={1.5} />)}
		</>
	);
}

function TagSection({ tags, line, onTerm }: { tags: readonly CardFacetCount[]; line: string; onTerm: (term: string, add: boolean) => void }) {
	const [filter, setFilter] = useState("");
	const tree = useMemo(() => buildTagTree(tags), [tags]);
	const matches = useMemo(() => filterTags(tags, filter), [tags, filter]);
	if (tags.length === 0) return <p className="px-2 py-1 text-xs text-muted-foreground/70">No tags.</p>;
	return (
		<>
			{tags.length > 12 && (
				<Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter tags" aria-label="Filter tags" data-testid="cards-tag-filter" className="mb-1 h-7 px-2 text-xs" />
			)}
			{filter.trim() === "" ? tree.map((n) => <TagBranch key={n.path} node={n} depth={0} line={line} onTerm={onTerm} />) : matches.map((t) => <Row key={t.name} label={t.name} term={tagTerm(t.name)} count={t.count} line={line} onTerm={onTerm} />)}
		</>
	);
}

function TagBranch({ node, depth, line, onTerm }: { node: TagNode; depth: number; line: string; onTerm: (term: string, add: boolean) => void }) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Row label={node.name} term={tagTerm(node.path)} count={node.count} line={line} onTerm={onTerm} indent={depth * 1.2} caret={node.children.length > 0 ? { open, toggle: () => setOpen((v) => !v) } : undefined} />
			{open && node.children.map((c) => <TagBranch key={c.path} node={c} depth={depth + 1} line={line} onTerm={onTerm} />)}
		</>
	);
}
