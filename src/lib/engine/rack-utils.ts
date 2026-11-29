import type { ScrabbleTile } from '../types';

function visibleKey(tile: ScrabbleTile): string {
	return tile.isBlank ? '_' : tile.letter;
}

function sameOrderBy(a: ScrabbleTile[], b: ScrabbleTile[], keyFn: (t: ScrabbleTile) => string): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (keyFn(a[i]) !== keyFn(b[i])) return false;
	}
	return true;
}

/** Move a tile from `fromIndex` to `toIndex` (clamped) without mutating the input array. */
export function reorderRack(rack: ScrabbleTile[], fromIndex: number, toIndex: number): ScrabbleTile[] {
	if (rack.length <= 1 || fromIndex < 0 || fromIndex >= rack.length) {
		return [...rack];
	}

	const clampedTo = Math.max(0, Math.min(rack.length - 1, Math.trunc(toIndex)));
	if (clampedTo === fromIndex) {
		return [...rack];
	}

	const next = [...rack];
	const [moved] = next.splice(fromIndex, 1);
	if (moved) {
		next.splice(clampedTo, 0, moved);
	}
	return next;
}

/** Swap two tiles on the rack by index without mutating the input array. */
export function swapRackTiles(rack: ScrabbleTile[], indexA: number, indexB: number): ScrabbleTile[] {
	if (
		rack.length <= 1 ||
		indexA < 0 ||
		indexB < 0 ||
		indexA >= rack.length ||
		indexB >= rack.length ||
		indexA === indexB
	) {
		return [...rack];
	}

	const next = [...rack];
	[next[indexA], next[indexB]] = [next[indexB], next[indexA]];
	return next;
}

/**
 * Fisher-Yates shuffle that guarantees a different order when >= 2 tiles exist
 * (by visible letter if distinct letters exist, otherwise by tile id).
 */
export function shuffleRack(rack: ScrabbleTile[], random: () => number = Math.random): ScrabbleTile[] {
	const next = [...rack];
	if (next.length < 2) return next;

	for (let i = next.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[next[i], next[j]] = [next[j], next[i]];
	}

	const firstKey = visibleKey(rack[0]);
	const hasDistinctLetters = rack.some((t) => visibleKey(t) !== firstKey);

	if (hasDistinctLetters) {
		if (sameOrderBy(rack, next, visibleKey)) {
			// Single deterministic/random swap between two indices with different visible letters
			const firstDiffIdx = next.findIndex((t) => visibleKey(t) !== visibleKey(next[0]));
			if (firstDiffIdx > 0) {
				[next[0], next[firstDiffIdx]] = [next[firstDiffIdx], next[0]];
			}
		}
	} else if (sameOrderBy(rack, next, (t) => t.id)) {
		[next[0], next[1]] = [next[1], next[0]];
	}

	return next;
}

/** Merge reordered available rack tiles with any tiles currently placed as pending on the board. */
export function mergeReorderedRack(fullRack: ScrabbleTile[], reorderedAvailable: ScrabbleTile[]): ScrabbleTile[] {
	const availableIds = new Set(reorderedAvailable.map((t) => t.id));
	const remaining = fullRack.filter((t) => !availableIds.has(t.id));
	return [...reorderedAvailable, ...remaining];
}
