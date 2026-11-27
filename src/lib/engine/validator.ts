import {
	BOARD_SIZE,
	CENTER_ROW,
	CENTER_COL,
	RACK_CAPACITY,
	BINGO_BONUS
} from './board-constants';
import type {
	BoardCell,
	PlacedTileMove,
	FormedWord,
	MoveValidationResult,
	MultiplierType,
	ScrabbleTile
} from '../types';

export function validateAndScoreMove(
	currentBoard: BoardCell[][],
	placements: PlacedTileMove[],
	dict: Set<string>,
	isFirstMove: boolean,
	skipDictionaryCheck: boolean = false
): MoveValidationResult {
	if (placements.length === 0) {
		return { valid: false, error: 'No tiles placed on the board.', words: [], totalScore: 0, isBingo: false };
	}

	// Check if any placement coordinates are out of bounds, non-integer, or placed on an existing tile
	for (const p of placements) {
		if (
			!p ||
			!Number.isInteger(p.row) ||
			!Number.isInteger(p.col) ||
			p.row < 0 ||
			p.row >= BOARD_SIZE ||
			p.col < 0 ||
			p.col >= BOARD_SIZE
		) {
			return { valid: false, error: 'Tiles must be placed within the 15x15 board.', words: [], totalScore: 0, isBingo: false };
		}
		if (currentBoard[p.row][p.col].tile !== null) {
			return { valid: false, error: 'Cannot place tile on an already occupied square.', words: [], totalScore: 0, isBingo: false };
		}
		if (!p.tile || typeof p.tile.letter !== 'string') {
			return { valid: false, error: 'Invalid tile payload.', words: [], totalScore: 0, isBingo: false };
		}
		// Validate blank tile assignment
		if (p.tile.isBlank && (!p.tile.assignedLetter || !/^[A-Z]$/i.test(p.tile.assignedLetter))) {
			return { valid: false, error: 'Blank wildcard tiles must have an assigned letter (A-Z).', words: [], totalScore: 0, isBingo: false };
		}
	}

	// Check for duplicate placement coordinates
	const coordSet = new Set<string>();
	for (const p of placements) {
		const key = `${p.row},${p.col}`;
		if (coordSet.has(key)) {
			return { valid: false, error: 'Duplicate tile placement on the same square.', words: [], totalScore: 0, isBingo: false };
		}
		coordSet.add(key);
	}

	// 1. Check Alignment: all placements must be strictly along a single row OR single column
	const sameRow = placements.every((p) => p.row === placements[0].row);
	const sameCol = placements.every((p) => p.col === placements[0].col);

	if (!sameRow && !sameCol) {
		return { valid: false, error: 'All placed tiles must be in a single straight row or column.', words: [], totalScore: 0, isBingo: false };
	}

	// Create a temp board representing the state after this move
	const tempBoard: BoardCell[][] = currentBoard.map((row) =>
		row.map((cell) => ({ ...cell }))
	);

	const newPlacementMap = new Map<string, PlacedTileMove>();
	for (const p of placements) {
		const placedTile: ScrabbleTile = {
			...p.tile,
			letter: p.tile.isBlank ? (p.tile.assignedLetter?.toUpperCase() || 'A') : p.tile.letter.toUpperCase(),
			value: p.tile.isBlank ? 0 : p.tile.value
		};
		tempBoard[p.row][p.col] = {
			...tempBoard[p.row][p.col],
			tile: placedTile,
			isLocked: false // marked as newly placed for scoring
		};
		newPlacementMap.set(`${p.row},${p.col}`, p);
	}

	// 2. First move rule: must cover center square (7,7) and have at least 2 tiles
	if (isFirstMove) {
		const coversCenter = placements.some((p) => p.row === CENTER_ROW && p.col === CENTER_COL);
		if (!coversCenter) {
			return { valid: false, error: 'First move must cover the center star (H8).', words: [], totalScore: 0, isBingo: false };
		}
		if (placements.length < 2) {
			return { valid: false, error: 'First word must consist of at least two letters.', words: [], totalScore: 0, isBingo: false };
		}
	}

	// 3. Continuity check: Ensure no empty gaps between the span of placed tiles in the main direction
	let isHorizontal = true;
	if (sameRow && sameCol) {
		// Single tile placement
		// Determine direction by checking adjacent existing locked tiles
		const r = placements[0].row;
		const c = placements[0].col;
		const hasHorizontalAdj =
			(c > 0 && tempBoard[r][c - 1].tile !== null) ||
			(c < BOARD_SIZE - 1 && tempBoard[r][c + 1].tile !== null);
		const hasVerticalAdj =
			(r > 0 && tempBoard[r - 1][c].tile !== null) ||
			(r < BOARD_SIZE - 1 && tempBoard[r + 1][c].tile !== null);

		isHorizontal = hasHorizontalAdj || !hasVerticalAdj;
	} else if (sameRow) {
		isHorizontal = true;
	} else {
		isHorizontal = false;
	}

	if (isHorizontal) {
		const row = placements[0].row;
		const cols = placements.map((p) => p.col).sort((a, b) => a - b);
		const minCol = cols[0];
		const maxCol = cols[cols.length - 1];

		// Check every cell from minCol to maxCol is filled
		for (let c = minCol; c <= maxCol; c++) {
			if (tempBoard[row][c].tile === null) {
				return { valid: false, error: 'Letters in a row must be continuous without empty spaces.', words: [], totalScore: 0, isBingo: false };
			}
		}
	} else {
		const col = placements[0].col;
		const rows = placements.map((p) => p.row).sort((a, b) => a - b);
		const minRow = rows[0];
		const maxRow = rows[rows.length - 1];

		// Check every cell from minRow to maxRow is filled
		for (let r = minRow; r <= maxRow; r++) {
			if (tempBoard[r][col].tile === null) {
				return { valid: false, error: 'Letters in a column must be continuous without empty spaces.', words: [], totalScore: 0, isBingo: false };
			}
		}
	}

	// 4. Non-first move connectivity check: Must connect to at least one pre-existing locked tile
	if (!isFirstMove) {
		let connectsToLocked = false;
		for (const p of placements) {
			const neighbors = [
				[p.row - 1, p.col],
				[p.row + 1, p.col],
				[p.row, p.col - 1],
				[p.row, p.col + 1]
			];

			for (const [nr, nc] of neighbors) {
				if (nr >= 0 && nr < BOARD_SIZE && nc >= 0 && nc < BOARD_SIZE) {
					if (currentBoard[nr][nc].tile !== null && currentBoard[nr][nc].isLocked) {
						connectsToLocked = true;
						break;
					}
				}
			}
			if (connectsToLocked) break;
		}

		if (!connectsToLocked) {
			return { valid: false, error: 'Word must connect to at least one existing tile on the board.', words: [], totalScore: 0, isBingo: false };
		}
	}

	// 5. Extract Words:
	// A) Primary Word along main axis
	const formedWords: FormedWord[] = [];

	if (isHorizontal) {
		const row = placements[0].row;
		const cols = placements.map((p) => p.col).sort((a, b) => a - b);
		const mainWord = extractLineWord(tempBoard, newPlacementMap, row, cols[0], cols[cols.length - 1], true);
		if (mainWord) formedWords.push(mainWord);

		// B) Perpendicular cross-words for each newly placed tile
		for (const p of placements) {
			const crossWord = extractLineWord(tempBoard, newPlacementMap, p.col, p.row, p.row, false);
			if (crossWord) formedWords.push(crossWord);
		}
	} else {
		// Main axis is Vertical
		const col = placements[0].col;
		const rows = placements.map((p) => p.row).sort((a, b) => a - b);
		const mainWord = extractLineWord(tempBoard, newPlacementMap, col, rows[0], rows[rows.length - 1], false);
		if (mainWord) formedWords.push(mainWord);

		// Perpendicular horizontal cross-words
		for (const p of placements) {
			const crossWord = extractLineWord(tempBoard, newPlacementMap, p.row, p.col, p.col, true);
			if (crossWord) formedWords.push(crossWord);
		}
	}

	if (formedWords.length === 0) {
		return { valid: false, error: 'Move did not create any complete valid words of at least 2 letters.', words: [], totalScore: 0, isBingo: false };
	}

	// 6. Validate words against dictionary (skipped during initial placement if challenge mode is active)
	if (!skipDictionaryCheck) {
		for (const formed of formedWords) {
			if (!dict.has(formed.word.toUpperCase())) {
				return {
					valid: false,
					error: `"${formed.word.toUpperCase()}" is not in the Scrabble dictionary.`,
					words: formedWords,
					totalScore: 0,
					isBingo: false
				};
			}
		}
	}

	// 7. Calculate total points and Bingo bonus
	let totalScore = formedWords.reduce((acc, curr) => acc + curr.score, 0);
	const isBingo = placements.length >= RACK_CAPACITY;
	if (isBingo) {
		totalScore += BINGO_BONUS;
	}

	return {
		valid: true,
		words: formedWords,
		totalScore,
		isBingo
	};
}

export function checkWordsInDictionary(
	words: { word: string }[],
	dict: Set<string>
): { allValid: boolean; invalidWords: string[] } {
	const invalidWords: string[] = [];
	for (const item of words) {
		const upper = item.word.toUpperCase();
		if (!dict.has(upper)) {
			invalidWords.push(upper);
		}
	}
	return {
		allValid: invalidWords.length === 0,
		invalidWords
	};
}

export function calculateWordScore(
	tiles: { letter: string; value: number; multiplier: MultiplierType; isNew: boolean }[]
): number {
	let letterSum = 0;
	let wordMultiplier = 1;

	for (const t of tiles) {
		let tileVal = t.value;

		if (t.isNew) {
			if (t.multiplier === 'DL') {
				tileVal *= 2;
			} else if (t.multiplier === 'TL') {
				tileVal *= 3;
			} else if (t.multiplier === 'DW' || t.multiplier === 'CENTER') {
				wordMultiplier *= 2;
			} else if (t.multiplier === 'TW') {
				wordMultiplier *= 3;
			}
		}

		letterSum += tileVal;
	}

	return letterSum * wordMultiplier;
}

function extractLineWord(
	tempBoard: BoardCell[][],
	newPlacementMap: Map<string, PlacedTileMove>,
	fixedCoord: number,
	minIndex: number,
	maxIndex: number,
	isHorizontal: boolean
): FormedWord | null {
	let start = minIndex;
	let end = maxIndex;
	const getCell = (idx: number) => (isHorizontal ? tempBoard[fixedCoord][idx] : tempBoard[idx][fixedCoord]);

	while (start > 0 && getCell(start - 1).tile !== null) {
		start--;
	}
	while (end < BOARD_SIZE - 1 && getCell(end + 1).tile !== null) {
		end++;
	}
	if (end <= start) return null;

	const wordTiles = [];
	let wordStr = '';
	for (let idx = start; idx <= end; idx++) {
		const cell = getCell(idx);
		const r = isHorizontal ? fixedCoord : idx;
		const c = isHorizontal ? idx : fixedCoord;
		const isNew = newPlacementMap.has(`${r},${c}`);
		const letter = cell.tile?.letter || '';
		const value = cell.tile?.value ?? 0;
		wordStr += letter;
		wordTiles.push({
			letter,
			value,
			multiplier: cell.multiplier,
			isNew
		});
	}

	return {
		word: wordStr,
		score: calculateWordScore(wordTiles),
		startRow: isHorizontal ? fixedCoord : start,
		startCol: isHorizontal ? start : fixedCoord,
		isVertical: !isHorizontal,
		tiles: wordTiles
	};
}
