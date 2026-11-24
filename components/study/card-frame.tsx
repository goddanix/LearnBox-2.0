"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { applyPicked, cardDocument, cleanZoomView, hasZoomField } from "@/src/core";
import type { StudyCardView, ZoomView } from "@/src/core";

/** A throwaway nonce for one MCQ front; the card's own HTML is fixed before it exists, so it cannot know it. */
export function newNonce(): string {
	const bytes = new Uint8Array(16);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The zoom view of the card being studied, kept for its other side: the front's view opens the back. Only the latest card is kept. */
let remembered: { key: string; view: ZoomView } | null = null;
export const recalledZoom = (key: string): ZoomView | undefined => (remembered?.key === key ? remembered.view : undefined);
export const rememberZoom = (key: string, view: ZoomView): void => {
	remembered = { key, view };
};
export const forgetZoom = (): void => {
	remembered = null;
};

/**
 * The card in a sandboxed iframe: card HTML is deck content, never trusted. No scripts —
 * except an MCQ front, which runs our one fixed script (allowed by a nonce in its CSP, so
 * script tags inside the deck content stay dead) to report which options were clicked. A face with a picture gets one more fixed script (zoom into the
 * picture, see card-zoom.ts) when `zoomKey` is given — the same key for both sides of one showing, so the answer opens on the front's section.
 */
export function CardFrame({
	card,
	revealed,
	picked,
	onPick,
	zoomKey,
}: {
	card: StudyCardView;
	revealed: boolean;
	picked: readonly string[];
	onPick: (letters: string[]) => void;
	/** Lets the review zoom into the card's picture; one key per showing of a card (front and back share it). Without it the face runs no zoom script. */
	zoomKey?: string;
}) {
	const frame = useRef<HTMLIFrameElement>(null);
	const dark = typeof document !== "undefined" && document.documentElement.classList.contains("dark");
	const interactive = card.kind === "mcq" && !revealed;
	const face = revealed ? (card.kind === "mcq" ? applyPicked(card.back, picked) : card.back) : card.front;
	const zoomable = zoomKey !== undefined && hasZoomField(face);
	const nonce = useMemo(() => (interactive || zoomable ? newNonce() : undefined), [interactive, zoomable]);
	// the view this showing starts with — fixed for this frame, so zooming (which updates the memory) never reloads the document
	const [startView] = useState(() => (zoomKey === undefined ? undefined : recalledZoom(zoomKey)));
	const srcDoc = useMemo(
		() =>
			cardDocument(face, {
				dark,
				mcqNonce: interactive ? nonce : undefined,
				zoom: zoomable && nonce ? { nonce, view: startView } : undefined,
			}),
		[face, dark, interactive, zoomable, nonce, startView],
	);

	// the sandboxed page reports its picks (and its zoom view) by postMessage — accept only this iframe, only letters A–D, only a clean view
	useEffect(() => {
		if (!interactive && !zoomable) return;
		const onMessage = (e: MessageEvent) => {
			if (e.source !== frame.current?.contentWindow) return;
			const data = e.data as { lhMcq?: unknown; lhZoom?: unknown } | null;
			if (interactive && Array.isArray(data?.lhMcq)) {
				onPick(data.lhMcq.filter((k): k is string => typeof k === "string" && /^[A-D]$/.test(k)));
			} else if (zoomable && zoomKey !== undefined) {
				const view = cleanZoomView(data?.lhZoom);
				if (view) rememberZoom(zoomKey, view);
			}
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, [interactive, zoomable, zoomKey, onPick]);

	// A click inside the iframe moves keyboard focus into it, where the review shortcuts cannot
	// hear it — hand the focus straight back to the page.
	useEffect(() => {
		const reclaim = () => {
			setTimeout(() => {
				if (document.activeElement === frame.current) window.focus();
			}, 0);
		};
		window.addEventListener("blur", reclaim);
		return () => window.removeEventListener("blur", reclaim);
	}, []);

	return (
		<div className="min-h-0 flex-1" data-testid="study-card">
			<iframe
				ref={frame}
				title="Card"
				sandbox={interactive || zoomable ? "allow-scripts" : ""}
				srcDoc={srcDoc}
				className="size-full border-0 bg-transparent"
				data-kind={card.kind}
				data-split={card.split}
			/>
		</div>
	);
}

