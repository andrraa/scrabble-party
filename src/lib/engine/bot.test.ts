import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyBoard } from './board-constants';
import { findBestBotMove } from './bot';
import { validateAndScoreMove } from './validator';
import type { ScrabbleTile } from '../types';

const makeTile = (id: string, letter: string, value: number, isBlank = false): ScrabbleTile => ({
	id,
	letter,
	value,
	isBlank
});

describe('findBestBotMove', () => {
	it('finds a valid first move and preserves blank letter as "_"', () => {
		const board = createEmptyBoard();
		const dict = new Set(['CAT', 'AT', 'ZA']);
		const rack: ScrabbleTile[] = [
			makeTile('t1', 'X', 8),
			makeTile('t2', '_', 0, true),
			makeTile('t3', 'T', 1),
			makeTile('t4', 'C', 3)
		];

		const move = findBestBotMove(board, rack, dict);
		assert.equal(move.action, 'PLAY');
		assert.ok(move.placements && move.placements.length >= 2);
		const blankPlacement = move.placements.find((p) => p.tile.isBlank);
		assert.ok(blankPlacement, 'should use blank tile for A in CAT');
		assert.equal(blankPlacement.tile.letter, '_');
		assert.equal(blankPlacement.tile.assignedLetter, 'A');

		const check = validateAndScoreMove(board, move.placements, dict, true);
		assert.equal(check.valid, true);
	});

	it('finds mid-game moves using non-leading rack tiles (regression for fixed-order bug)', () => {
		const board = createEmptyBoard();
		board[7][7].tile = makeTile('b1', 'C', 3);
		board[7][7].isLocked = true;
		board[7][8].tile = makeTile('b2', 'A', 1);
		board[7][8].isLocked = true;
		board[7][9].tile = makeTile('b3', 'T', 1);
		board[7][9].isLocked = true;

		const dict = new Set(['CAT', 'CATS', 'CAR', 'RATS']);
		// Needed 'S' is at index 4, not index 0
		const rack: ScrabbleTile[] = [
			makeTile('r0', 'Q', 10),
			makeTile('r1', 'Z', 10),
			makeTile('r2', 'X', 8),
			makeTile('r3', 'J', 8),
			makeTile('r4', 'S', 1)
		];

		const move = findBestBotMove(board, rack, dict);
		assert.equal(move.action, 'PLAY');
		assert.ok(move.placements && move.placements.length >= 1);
		const check = validateAndScoreMove(board, move.placements, dict, false);
		assert.equal(check.valid, true);
	});

	it('falls back to SWAP when no valid word can be played', () => {
		const board = createEmptyBoard();
		board[7][7].tile = makeTile('b1', 'Q', 10);
		board[7][7].isLocked = true;
		const dict = new Set(['CAT']);
		const rack: ScrabbleTile[] = [
			makeTile('r1', 'Z', 10),
			makeTile('r2', 'X', 8),
			makeTile('r3', 'J', 8)
		];

		const move = findBestBotMove(board, rack, dict);
		assert.equal(move.action, 'SWAP');
		assert.equal(move.tileIds?.length, 3);
	});
});
