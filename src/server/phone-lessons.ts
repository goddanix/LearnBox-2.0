/**
 * Lessons for the phone (Learnbox 2.0, Slice 10f), the server side: the one gate every phone lesson route passes. A
 * lesson is a chat with Claude on the Mac; the phone may open the ones tied to a study course or to cards and nothing
 * else of the Mac's sessions, whatever id it names.
 */

import { figureLectures, parseFigureName } from "../core/lesson-figures.ts";
import { isStudyLesson, PHONE_LESSON_ID } from "../core/phone-lessons.ts";
import { getChat } from "./chats.ts";
import { lectureFigure } from "./lecture-figures.ts";

/**
 * Null when `id` is a lesson the phone may open, else the answer to send. A session that exists but is no study lesson
 * answers exactly like one that does not exist, so the phone learns nothing about the Mac's other sessions.
 */
export function phoneLessonGate(id: string): Response | null {
	const chat = PHONE_LESSON_ID.test(id) ? getChat(id) : null;
	return chat && isStudyLesson(chat) ? null : Response.json({ error: "Unknown lesson" }, { status: 404 });
}

/** One figure of a lecture this lesson is about; null for anything else. Ask `phoneLessonGate` first. */
export function phoneLessonFigure(id: string, name: string): Uint8Array | null {
	const chat = getChat(id);
	const figure = parseFigureName(name);
	if (!chat || !figure) return null;
	const lectures = chat.messages.map(figureLectures).find((l) => l !== null) ?? [];
	return lectures.some((l) => l.id === figure.lecture) ? lectureFigure(figure.lecture, figure.page, figure.n) : null;
}
