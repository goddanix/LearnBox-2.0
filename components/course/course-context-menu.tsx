"use client";

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { ArchiveCourseDialog } from "@/components/course/archive-course-dialog";
import { MenuShell } from "@/components/menu-shell";

/**
 * The menu of a course row in the sidebar (Learnbox 2.0, 2026-12): right-click → `Archive course…`, which asks first (the dialog is the
 * one the course page uses). A hook, so the sidebar keeps its row markup: `open` goes on the row's contextmenu, `element` is rendered
 * once anywhere. Follows the session menu's contract: a pointerdown outside the menu or its row closes it, Esc is claimed.
 */
export function useCourseContextMenu<C extends { id: string; name: string }>(): { open: (e: MouseEvent<HTMLElement>, course: C) => void; element: ReactNode } {
	const [menuFor, setMenuFor] = useState<C | null>(null);
	const [archiving, setArchiving] = useState<C | null>(null);
	const anchor = useRef<HTMLElement | null>(null);

	useEffect(() => {
		if (menuFor === null) return;
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (anchor.current?.contains(target)) return;
			setMenuFor(null);
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				setMenuFor(null);
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [menuFor]);

	return {
		open: (e, course) => {
			e.preventDefault(); // no native menu
			anchor.current = e.currentTarget;
			setMenuFor(course);
		},
		element: (
			<>
				{menuFor !== null && (
					<MenuShell anchorRef={anchor} testid="course-context-menu" preferredSide="down" menuClass="flex w-52 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl">
						<button
							type="button"
							data-testid="ctx-course-archive"
							onClick={() => {
								setArchiving(menuFor);
								setMenuFor(null);
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Archive course…
						</button>
					</MenuShell>
				)}
				{archiving !== null && <ArchiveCourseDialog course={archiving} onClose={() => setArchiving(null)} />}
			</>
		),
	};
}
