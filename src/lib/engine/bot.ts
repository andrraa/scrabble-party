import type { BoardCell, PlacedTileMove, ScrabbleTile } from '../types';
import { validateAndScoreMove } from './validator';
import { BOARD_SIZE, CENTER_ROW, CENTER_COL } from './board-constants';

export interface BotMoveResult {
	action: 'PLAY' | 'SWAP' | 'PASS';
	placements?: PlacedTileMove[];
	tileIds?: string[];
	word?: string;
	score?: number;
}

const ALL_LETTERS_MASK = (1 << 26) - 1;
const TIME_BUDGET_MS = 35;
const CENTER_OUT_ORDER = [7, 6, 8, 5, 9, 4, 10, 3, 11, 2, 12, 1, 13, 0, 14];

function buildWordsByLength(dict: Set<string>): Map<number, string[]> {
	const map = new Map<number, string[]>();
	for (let len = 2; len <= 9; len++) {
		map.set(len, []);
	}
	for (const word of dict) {
		if (word.length >= 2 && word.length <= 9) {
			map.get(word.length)!.push(word);
		}
	}
	return map;
}

interface RackInventory {
	counts: Uint8Array;
	blankCount: number;
	tilesByLetter: Map<string, ScrabbleTile[]>;
	blanks: ScrabbleTile[];
}

function createRackInventory(rack: ScrabbleTile[]): RackInventory {
	const counts = new Uint8Array(26);
	const tilesByLetter = new Map<string, ScrabbleTile[]>();
	const blanks: ScrabbleTile[] = [];

	for (const tile of rack) {
		if (tile.isBlank) {
			blanks.push(tile);
		} else {
			const letter = tile.letter.toUpperCase();
			const code = letter.charCodeAt(0) - 65;
			if (code >= 0 && code < 26) {
				counts[code]++;
				const list = tilesByLetter.get(letter);
				if (list) list.push(tile);
				else tilesByLetter.set(letter, [tile]);
			}
		}
	}

	return { counts, blankCount: blanks.length, tilesByLetter, blanks };
}

function chooseSwapTileIds(rack: ScrabbleTile[]): string[] {
	const counts = new Map<string, number>();
	for (const t of rack) {
		const key = t.isBlank ? '_' : t.letter.toUpperCase();
		counts.set(key, (counts.get(key) || 0) + 1);
	}
	const hasU = (counts.get('U') || 0) > 0;

	const scored = rack.map((tile) => {
		const letter = tile.isBlank ? '_' : tile.letter.toUpperCase();
		let keepScore = 0;
		if (tile.isBlank) keepScore = 100;
		else if (letter === 'S') keepScore = 50;
		else if ('EAROTINL'.includes(letter)) keepScore = 20;
		else if (letter === 'Q' && !hasU) keepScore = -20;
		else if ('VWKJXZ'.includes(letter)) keepScore = -5;
		if ((counts.get(letter) || 0) > 1) keepScore -= 15;
		return { id: tile.id, keepScore };
	});

	scored.sort((a, b) => a.keepScore - b.keepScore);
	return scored.slice(0, Math.min(3, scored.length)).map((s) => s.id);
}

export function findBestBotMove(
	board: BoardCell[][],
	rack: ScrabbleTile[],
	dict: Set<string>,
	wordsByLength?: Map<number, string[]>
): BotMoveResult {
	if (rack.length === 0) return { action: 'PASS' };

	const byLength = wordsByLength || buildWordsByLength(dict);
	const inv = createRackInventory(rack);
	const startTime = Date.now();
	const isFirstMove = !board.some((row) => row.some((cell) => cell.isLocked));

	if (isFirstMove) {
		const first = findBestFirstMove(board, rack, inv, dict, byLength, startTime);
		if (first) return first;
		return { action: 'SWAP', tileIds: chooseSwapTileIds(rack) };
	}

	let bestMove: BotMoveResult | null = null;
	let highestScore = -1;
	const usedCounts = new Uint8Array(26);

	for (const isHorizontal of [true, false]) {
		for (const lineIdx of CENTER_OUT_ORDER) {
			if (Date.now() - startTime > TIME_BUDGET_MS || highestScore >= 32) break;

			const lockedChar: (string | null)[] = new Array(BOARD_SIZE).fill(null);
			const crossMask = new Int32Array(BOARD_SIZE).fill(ALL_LETTERS_MASK);
			let hasLineActivity = false;

			for (let pos = 0; pos < BOARD_SIZE; pos++) {
				const r = isHorizontal ? lineIdx : pos;
				const c = isHorizontal ? pos : lineIdx;
				const cell = board[r][c];

				if (cell.tile !== null && cell.isLocked) {
					lockedChar[pos] = cell.tile.letter.toUpperCase();
					hasLineActivity = true;
				} else {
					const mask = computeCrossMask(board, r, c, isHorizontal, dict);
					crossMask[pos] = mask;
					if (mask !== ALL_LETTERS_MASK) {
						hasLineActivity = true;
					}
				}
			}

			if (!hasLineActivity) continue;

			const maxLen = Math.min(9, BOARD_SIZE);
			for (let start = 0; start < BOARD_SIZE; start++) {
				if (Date.now() - startTime > TIME_BUDGET_MS || highestScore >= 32) break;
				// Don't start inside an existing word block
				if (start > 0 && lockedChar[start - 1] !== null) continue;

				for (let len = 2; len <= Math.min(maxLen, BOARD_SIZE - start); len++) {
					const end = start + len - 1;
					// Don't end immediately before an existing locked tile
					if (end < BOARD_SIZE - 1 && lockedChar[end + 1] !== null) continue;

					let neededTiles = 0;
					let hasConnection = false;
					let impossibleCell = false;

					for (let pos = start; pos <= end; pos++) {
						if (lockedChar[pos] !== null) {
							hasConnection = true;
						} else {
							neededTiles++;
							if (crossMask[pos] === 0) {
								impossibleCell = true;
								break;
							}
							if (crossMask[pos] !== ALL_LETTERS_MASK) {
								hasConnection = true;
							}
						}
					}

					if (impossibleCell || !hasConnection || neededTiles === 0 || neededTiles > rack.length) {
						continue;
					}

					const candidates = byLength.get(len);
					if (!candidates || candidates.length === 0) continue;

					for (let wIdx = 0; wIdx < candidates.length; wIdx++) {
						if ((wIdx & 255) === 0 && Date.now() - startTime > TIME_BUDGET_MS) break;

						const word = candidates[wIdx];
						usedCounts.fill(0);
						let blanksUsed = 0;
						let match = true;

						for (let k = 0; k < len; k++) {
							const pos = start + k;
							const ch = word[k];
							if (lockedChar[pos] !== null) {
								if (lockedChar[pos] !== ch) {
									match = false;
									break;
								}
							} else {
								const code = ch.charCodeAt(0) - 65;
								if (code < 0 || code >= 26 || (crossMask[pos] & (1 << code)) === 0) {
									match = false;
									break;
								}
								if (usedCounts[code] < inv.counts[code]) {
									usedCounts[code]++;
								} else if (blanksUsed < inv.blankCount) {
									blanksUsed++;
								} else {
									match = false;
									break;
								}
							}
						}

						if (!match) continue;

						const placements = buildPlacementsForLine(
							word,
							lineIdx,
							start,
							isHorizontal,
							lockedChar,
							inv
						);
						if (!placements) continue;

						const result = validateAndScoreMove(board, placements, dict, false);
						if (result.valid && result.totalScore > highestScore) {
							highestScore = result.totalScore;
							bestMove = {
								action: 'PLAY',
								placements,
								word,
								score: result.totalScore
							};
							if (highestScore >= 32) break;
						}
					}
				}
			}
		}
		if (Date.now() - startTime > TIME_BUDGET_MS || highestScore >= 32) break;
	}

	if (bestMove && highestScore > 0) {
		return bestMove;
	}

	return {
		action: 'SWAP',
		tileIds: chooseSwapTileIds(rack)
	};
}

function findBestFirstMove(
	board: BoardCell[][],
	rack: ScrabbleTile[],
	inv: RackInventory,
	dict: Set<string>,
	byLength: Map<number, string[]>,
	startTime: number
): BotMoveResult | null {
	let bestMove: BotMoveResult | null = null;
	let highestScore = -1;
	const usedCounts = new Uint8Array(26);
	const maxLen = Math.min(7, rack.length);

	for (let len = maxLen; len >= 2; len--) {
		const candidates = byLength.get(len);
		if (!candidates) continue;

		// Try standard centered offset plus DL-reaching offset when len >= 5
		const startCols =
			len >= 5
				? [CENTER_COL - Math.floor(len / 2), CENTER_COL - len + 1]
				: [CENTER_COL - Math.floor(len / 2)];

		for (let wIdx = 0; wIdx < candidates.length; wIdx++) {
			if ((wIdx & 255) === 0 && Date.now() - startTime > TIME_BUDGET_MS) {
				return bestMove;
			}

			const word = candidates[wIdx];
			usedCounts.fill(0);
			let blanksUsed = 0;
			let match = true;

			for (let k = 0; k < len; k++) {
				const code = word.charCodeAt(k) - 65;
				if (code < 0 || code >= 26) {
					match = false;
					break;
				}
				if (usedCounts[code] < inv.counts[code]) {
					usedCounts[code]++;
				} else if (blanksUsed < inv.blankCount) {
					blanksUsed++;
				} else {
					match = false;
					break;
				}
			}

			if (!match) continue;

			for (const startCol of startCols) {
				if (startCol < 0 || startCol + len > BOARD_SIZE) continue;
				const placements = buildPlacementsForLine(
					word,
					CENTER_ROW,
					startCol,
					true,
					new Array(BOARD_SIZE).fill(null),
					inv
				);
				if (!placements) continue;

				const result = validateAndScoreMove(board, placements, dict, true);
				if (result.valid && result.totalScore > highestScore) {
					highestScore = result.totalScore;
					bestMove = {
						action: 'PLAY',
						placements,
						word,
						score: result.totalScore
					};
					if (highestScore >= 26) return bestMove;
				}
			}
		}
	}

	return bestMove;
}

function computeCrossMask(
	board: BoardCell[][],
	r: number,
	c: number,
	isHorizontal: boolean,
	dict: Set<string>
): number {
	let prefix = '';
	let suffix = '';

	if (isHorizontal) {
		let rr = r - 1;
		while (rr >= 0 && board[rr][c].tile !== null) {
			prefix = board[rr][c].tile!.letter.toUpperCase() + prefix;
			rr--;
		}
		rr = r + 1;
		while (rr < BOARD_SIZE && board[rr][c].tile !== null) {
			suffix += board[rr][c].tile!.letter.toUpperCase();
			rr++;
		}
	} else {
		let cc = c - 1;
		while (cc >= 0 && board[r][cc].tile !== null) {
			prefix = board[r][cc].tile!.letter.toUpperCase() + prefix;
			cc--;
		}
		cc = c + 1;
		while (cc < BOARD_SIZE && board[r][cc].tile !== null) {
			suffix += board[r][cc].tile!.letter.toUpperCase();
			cc++;
		}
	}

	if (prefix.length === 0 && suffix.length === 0) {
		return ALL_LETTERS_MASK;
	}

	let mask = 0;
	for (let code = 0; code < 26; code++) {
		const ch = String.fromCharCode(65 + code);
		if (dict.has(prefix + ch + suffix)) {
			mask |= 1 << code;
		}
	}
	return mask;
}

function buildPlacementsForLine(
	word: string,
	lineIdx: number,
	start: number,
	isHorizontal: boolean,
	lockedChar: (string | null)[],
	inv: RackInventory
): PlacedTileMove[] | null {
	const placements: PlacedTileMove[] = [];
	const usedByLetter = new Map<string, number>();
	let blankIdx = 0;

	for (let k = 0; k < word.length; k++) {
		const pos = start + k;
		if (lockedChar[pos] !== null) continue;

		const ch = word[k];
		const pool = inv.tilesByLetter.get(ch);
		const used = usedByLetter.get(ch) || 0;
		let chosenTile: PlacedTileMove['tile'] | null = null;

		if (pool && used < pool.length) {
			const t = pool[used];
			usedByLetter.set(ch, used + 1);
			chosenTile = { ...t };
		} else if (blankIdx < inv.blanks.length) {
			const blank = inv.blanks[blankIdx++];
			chosenTile = {
				...blank,
				letter: '_',
				value: 0,
				isBlank: true,
				assignedLetter: ch
			};
		} else {
			return null;
		}

		placements.push({
			row: isHorizontal ? lineIdx : pos,
			col: isHorizontal ? pos : lineIdx,
			tile: chosenTile
		});
	}

	return placements;
}
