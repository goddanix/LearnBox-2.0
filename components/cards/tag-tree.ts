import type { CardFacetCount } from "@/src/core";

/** One node of the tag tree: "a::b" is a child of "a". `count` is the cards at or below it. */
export interface TagNode {
	/** The last part ("b"). */
	name: string;
	/** The whole tag ("a::b"): what `tag:` takes. */
	path: string;
	count: number;
	children: TagNode[];
}

/** The tags as a tree. The server lists every tag AND every parent of one (core/card-browse.ts), so each node has its count already. */
export function buildTagTree(tags: readonly CardFacetCount[]): TagNode[] {
	const byPath = new Map<string, TagNode>();
	const roots: TagNode[] = [];
	const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
	for (const t of [...tags].sort((a, b) => collator.compare(a.name, b.name))) {
		const cut = t.name.lastIndexOf("::");
		const node: TagNode = { name: cut < 0 ? t.name : t.name.slice(cut + 2), path: t.name, count: t.count, children: [] };
		byPath.set(t.name, node);
		const parent = cut < 0 ? undefined : byPath.get(t.name.slice(0, cut));
		(parent ? parent.children : roots).push(node);
	}
	return roots;
}

/** The tags whose whole name contains the text (any case), flat, for the filter box of the tag section. */
export function filterTags(tags: readonly CardFacetCount[], text: string): CardFacetCount[] {
	const q = text.trim().toLowerCase();
	return q === "" ? [...tags] : tags.filter((t) => t.name.toLowerCase().includes(q));
}
