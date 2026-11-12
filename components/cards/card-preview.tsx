"use client";

import { useMemo } from "react";
import { cardDocument } from "@/src/core";
import type { CardDetail } from "@/src/core";

/** The height of one face in the preview: a picture card or the figure-left layout wants room, a text card does not. */
export function faceHeight(card: Pick<CardDetail, "kind" | "split">): number {
	return card.split ? 360 : card.kind === "occlusion" ? 300 : 190;
}

/**
 * One side of a card in a sandboxed iframe, exactly as the review screen draws it (the same script-free document and CSP: deck HTML is
 * never trusted). Nothing runs in it — not even the one script an MCQ front gets in the review — so the options just stand there.
 */
export function CardFace({ html, face, card }: { html: string; face: "front" | "back"; card: Pick<CardDetail, "kind" | "split"> }) {
	const dark = typeof document !== "undefined" && document.documentElement.classList.contains("dark");
	const srcDoc = useMemo(() => cardDocument(html, { dark }), [html, dark]);
	return (
		<div className="overflow-hidden rounded-lg border" data-testid={`card-face-${face}`}>
			<div className="border-b bg-muted/30 px-2 py-1 text-[10px] uppercase tracking-widest text-muted-foreground">{face === "front" ? "Front" : "Back"}</div>
			<iframe title={face === "front" ? "Front of the card" : "Back of the card"} sandbox="" srcDoc={srcDoc} style={{ height: faceHeight(card) }} className="block w-full border-0 bg-transparent" data-kind={card.kind} data-split={card.split} />
		</div>
	);
}

/** Front and back one above the other. */
export function CardPreview({ card }: { card: CardDetail }) {
	return (
		<div className="flex flex-col gap-2" data-testid="card-preview">
			<CardFace html={card.front} face="front" card={card} />
			<CardFace html={card.back} face="back" card={card} />
		</div>
	);
}
