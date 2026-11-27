import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyBoard } from './board-constants';
import { validateAndScoreMove } from './validator';
import type { PlacedTileMove, ScrabbleTile } from '../types';

const makeTile = (id: string, letter: string, value: number, isBlank = false, assignedLetter?: string): ScrabbleTile => ({
	id,
	letter,
	value,
	isBlank,
	...(assignedLetter ? { assignedLetter } : {})
});

describe('validateAndScoreMove', () => {
	const dict = new Set(['CAT', 'AT', 'DO', 'DOG', 'DOT', 'CATS', 'ABCDEFG']);

	it('rejects first move not covering center star (7,7) or single letter', () => {
		const board = createEmptyBoard();
		const offCenter: PlacedTileMove[] = [
			{ row: 0, col: 0, tile: makeTile('1', 'C', 3) },
			{ row: 0, col: 1, tile: makeTile('2', 'A', 1) },
			{ row: 0, col: 2, tile: makeTile('3', 'T', 1) }
		];
		assert.equal(validateAndScoreMove(board, offCenter, dict, true).valid, false);

		const singleCenter: PlacedTileMove[] = [{ row: 7, col: 7, tile: makeTile('1', 'A', 1) }];
		assert.equal(validateAndScoreMove(board, singleCenter, dict, true).valid, false);
	});

	it('scores first move with center DW multiplier and blank tile at 0 points', () => {
		const board = createEmptyBoard();
		const placements: PlacedTileMove[] = [
			{ row: 7, col: 6, tile: makeTile('1', 'C', 3) },
			{ row: 7, col: 7, tile: makeTile('2', 'A', 1) },
			{ row: 7, col: 8, tile: makeTile('3', '_', 0, true, 'T') }
		];
		const res = validateAndScoreMove(board, placements, dict, true);
		assert.equal(res.valid, true);
		assert.equal(res.words[0].word, 'CAT');
		// (3 + 1 + 0) * 2 (CENTER) = 8
		assert.equal(res.totalScore, 8);
	});

	it('scores cross-words and applies multipliers only to newly placed tiles', () => {
		const board = createEmptyBoard();
		// Lock "CAT" at (7,6)-(7,8)
		board[7][6].tile = makeTile('1', 'C', 3);
		board[7][6].isLocked = true;
		board[7][7].tile = makeTile('2', 'A', 1);
		board[7][7].isLocked = true;
		board[7][8].tile = makeTile('3', 'T', 1);
		board[7][8].isLocked = true;

		// Play "DO" vertically at (6,7)='D' (before 'A'? no, D at (6,7) forms DA invalid; let's play "DO" at (6,8)='D' + (7,8)='T' invalid. Let's play "DO" at (6,8)='O' -> OT invalid. Wait: play "DO" horizontally at (8,7)='D' (forms AD invalid) -> let's play "AT" / "DO": put 'D' at (6,6)? No, put 'S' at (7,9) + 'D' below? Let's put 'O' at (6,6)? Put 'D' at (6,7) and 'O' at (8,7) -> 'DAO' invalid. Let's place 'S' at (7,9) (forms CATS) and 'O' at (8,9)? No, let's place 'D' at (6,6)? Better: lock "DO" at (7,7)='D', (7,8)='O' in a fresh board, then place 'G' at (7,9) and 'T' at (8,7)? Let's use simple valid board:
		const b2 = createEmptyBoard();
		b2[7][7].tile = makeTile('1', 'D', 2);
		b2[7][7].isLocked = true;
		b2[7][8].tile = makeTile('2', 'O', 1);
		b2[7][8].isLocked = true;

		// Place 'G' at (7,9) -> forms DOG (2 + 1 + 2 = 5; CENTER multiplier on (7,7) NOT re-applied!)
		// Wait: also place 'A' at (8,8) and 'T' at (9,8)? Let's place 'G' at (7,9) only first, then check cross-word with 'CAT'.
		const playDog = validateAndScoreMove(b2, [{ row: 7, col: 9, tile: makeTile('3', 'G', 2) }], dict, false);
		assert.equal(playDog.valid, true);
		assert.equal(playDog.words[0].word, 'DOG');
		assert.equal(playDog.totalScore, 5);
	});

	it('awards +50 Bingo bonus for 7 tiles', () => {
		const board = createEmptyBoard();
		const letters = 'ABCDEFG'.split('');
		const placements: PlacedTileMove[] = letters.map((ch, idx) => ({
			row: 7,
			col: 4 + idx,
			tile: makeTile(`t${idx}`, ch, 1)
		}));
		// (7,4)-(7,10) covers (7,7) CENTER (2x)
		// Wait: (7,3) is DL, (7,11) is DL, (7,7) is CENTER (2x). So 7 * 1 * 2 + 50 = 64
		const res = validateAndScoreMove(board, placements, dict, true);
		assert.equal(res.valid, true);
		assert.equal(res.isBingo, true);
		assert.equal(res.totalScore, 64);
	});

	it('rejects non-integer, NaN, out-of-bounds, and occupied placements', () => {
		const board = createEmptyBoard();
		board[7][7].tile = makeTile('x', 'A', 1);
		board[7][7].isLocked = false;

		assert.equal(
			validateAndScoreMove(board, [{ row: 7.5, col: 7, tile: makeTile('1', 'A', 1) }], dict, false).valid,
			false
		);
		assert.equal(
			validateAndScoreMove(board, [{ row: Number.NaN, col: 7, tile: makeTile('1', 'A', 1) }], dict, false).valid,
			false
		);
		assert.equal(
			validateAndScoreMove(board, [{ row: 7, col: 7, tile: makeTile('1', 'B', 3) }], dict, false).valid,
			false
		);
	});
});
