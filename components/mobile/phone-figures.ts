import type { ShownFigure } from "@/src/core";
import { phoneFetch } from "./phone-auth";

/**
 * Lecture figures on the phone (2026-12-01): an <img> cannot send the phone's key, so the picture is fetched with it
 * and shown from memory. One fetch per address while the lesson is open; `dispose` frees the pictures.
 */
export function phoneFigureLoader(address: (figure: ShownFigure) => string, fetcher: (url: string) => Promise<Response> = phoneFetch) {
	const held = new Map<string, Promise<string>>();
	return {
		load(figure: ShownFigure): Promise<string> {
			const url = address(figure);
			let picture = held.get(url);
			if (!picture) {
				picture = fetcher(url).then(async (res) => {
					if (!res.ok) throw new Error(`No figure (${res.status}).`);
					return URL.createObjectURL(await res.blob());
				});
				// a failed fetch is tried again the next time the figure is drawn
				picture.catch(() => held.delete(url));
				held.set(url, picture);
			}
			return picture;
		},
		dispose(): void {
			for (const picture of held.values()) picture.then((u) => URL.revokeObjectURL(u)).catch(() => {});
			held.clear();
		},
	};
}
