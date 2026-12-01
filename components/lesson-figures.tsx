"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { figureKey } from "@/src/core";
import type { ShownFigure } from "@/src/core";

/**
 * Pictures from the lecture script inside a lesson (2026-12-01): a figure on white with the teacher's caption and
 * "script · p. N" under it; a click opens it large with zoom. Where the picture comes from and who opens it differ
 * between the Mac and the phone — the page that shows the lesson says both through `LessonFigureContext`.
 */

/** A picture as the zoom overlay takes it. */
export interface ZoomImage {
	src: string;
	width: number;
	height: number;
	caption: string;
	source: string;
}

export interface LessonFigureHost {
	/** Fetch a figure and answer with an address an <img> can show. Absent on the Mac, which links the picture directly. */
	load?: (figure: ShownFigure) => Promise<string>;
	/** Open a figure large. Absent where no page provides the overlay. */
	open?: (image: ZoomImage) => void;
}

export const LessonFigureContext = createContext<LessonFigureHost>({});

/** The Mac's address for one figure of a lecture. */
export const figureUrl = (figure: ShownFigure): string => `/api/library/${encodeURIComponent(figure.lecture)}/figure/${figure.page}/${figure.n}`;

/** "script · p. N", the line under every figure. */
export const figureSource = (figure: ShownFigure): string => `${figure.title ? `${figure.title} · ` : ""}p. ${figure.page}`;

export function LessonFigures({ figures }: { figures: readonly ShownFigure[] }) {
	if (figures.length === 0) return null;
	return (
		<div className="flex flex-col gap-3" data-testid="lesson-figures">
			{figures.map((figure) => (
				<LessonFigure key={figureKey(figure)} figure={figure} />
			))}
		</div>
	);
}

function LessonFigure({ figure }: { figure: ShownFigure }) {
	const { load, open } = useContext(LessonFigureContext);
	const direct = load ? null : figureUrl(figure);
	const [fetched, setFetched] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);
	const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
	const key = figureKey(figure);
	useEffect(() => {
		if (!load) return;
		let live = true;
		setFailed(false);
		load(figure).then(
			(url) => live && setFetched(url),
			() => live && setFailed(true),
		);
		return () => {
			live = false;
		};
		// one picture per key: the object is rebuilt with every view of the transcript
	}, [load, key]);

	const src = direct ?? fetched;
	const source = figureSource(figure);
	const caption = figure.caption;
	return (
		<figure className="mx-auto my-1 w-full max-w-xl" data-testid="lesson-figure" data-figure={key}>
			{failed ? (
				<p className="rounded-lg border px-3 py-4 text-sm text-muted-foreground" data-testid="lesson-figure-failed">
					This figure could not be loaded.
				</p>
			) : (
				<button
					type="button"
					disabled={!open || !src || !natural}
					onClick={() => src && natural && open?.({ src, ...natural, caption, source })}
					aria-label={`Open figure fullscreen: ${caption || source}`}
					className="block min-h-24 w-full overflow-hidden rounded-lg bg-white enabled:cursor-zoom-in"
				>
					{src && (
						// a local picture of a script page: nothing for Next to optimise
						// eslint-disable-next-line @next/next/no-img-element
						<img
							src={src}
							alt={caption || `Figure, ${source}`}
							draggable={false}
							onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
							onError={() => setFailed(true)}
							className="block max-h-[60vh] w-full object-contain"
						/>
					)}
				</button>
			)}
			<figcaption className="mt-1.5 text-xs text-muted-foreground">
				{caption && <span className="text-foreground">{caption} · </span>}
				{source}
			</figcaption>
		</figure>
	);
}
