/** The words for cards that wait in Deleted (the same as the Deleted list in the Archive says them). */
export const DELETED_CARD_NOTE = "This card is in Deleted. Restore it to change it.";

const cards = (n: number) => `${n} card${n === 1 ? "" : "s"}`;

export const purgeCardsText = (n: number): string => (n === 1 ? "Delete this card for good? It cannot be brought back in the app." : `Delete ${n} cards for good? They cannot be brought back in the app.`);
export const restoredDeletedNotice = (n: number): string => (n === 0 ? "Nothing to bring back." : `Brought back ${cards(n)} from Deleted.`);
export const purgedNotice = (n: number): string => (n === 0 ? "Nothing to delete." : `Deleted ${cards(n)} for good.`);
