import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mergeReorderedRack, reorderRack, shuffleRack, swapRackTiles } from './rack-utils';
import type { ScrabbleTile } from '../types';

const makeTile = (id: string, letter: string, value = 1, isBlank = false): ScrabbleTile => ({
	id,
	letter,
	value: isBlank ? 0 : value,
	isBlank
});

describe('reorderRack', () => {
	const sample = [
		makeTile('1', 'A'),
		makeTile('2', 'B'),
		makeTile('3', 'C'),
		makeTile('4', 'D'),
		makeTile('5', 'E'),
		makeTile('6', 'F')
	];

	it('moves a tile forward and backward without mutating the original array', () => {
		const snapshot = sample.map((t) => t.id);

		const forward = reorderRack(sample, 0, 3);
		assert.deepEqual(
			forward.map((t) => t.id),
			['2', '3', '4', '1', '5', '6']
		);

		const backward = reorderRack(sample, 5, 1);
		assert.deepEqual(
			backward.map((t) => t.id),
			['1', '6', '2', '3', '4', '5']
		);

		assert.deepEqual(
			sample.map((t) => t.id),
			snapshot
		);
	});

	it('clamps out-of-range target indices', () => {
		assert.deepEqual(
			reorderRack(sample, 3, -2).map((t) => t.id),
			['4', '1', '2', '3', '5', '6']
		);
		assert.deepEqual(
			reorderRack(sample, 1, 99).map((t) => t.id),
			['1', '3', '4', '5', '6', '2']
		);
	});

	it('returns a copy unchanged on same index or invalid fromIndex', () => {
		assert.deepEqual(
			reorderRack(sample, 2, 2).map((t) => t.id),
			['1', '2', '3', '4', '5', '6']
		);
		assert.deepEqual(
			reorderRack(sample, -1, 2).map((t) => t.id),
			['1', '2', '3', '4', '5', '6']
		);
		assert.deepEqual(
			reorderRack(sample, 99, 2).map((t) => t.id),
			['1', '2', '3', '4', '5', '6']
		);
	});
});

describe('shuffleRack', () => {
	it('handles 0 and 1 tile safely', () => {
		assert.deepEqual(shuffleRack([]), []);
		const one = [makeTile('1', 'Z', 10)];
		const shuffled = shuffleRack(one);
		assert.deepEqual(shuffled, one);
		assert.notEqual(shuffled, one);
	});

	it('preserves exact tile set and changes order even when mocked random keeps Fisher-Yates identical', () => {
		const rack = [makeTile('1', 'C'), makeTile('2', 'A'), makeTile('3', 'T')];
		const shuffled = shuffleRack(rack, () => 0.999);

		assert.equal(shuffled.length, rack.length);
		assert.deepEqual(
			shuffled.map((t) => t.id).sort(),
			rack.map((t) => t.id).sort()
		);
		assert.notDeepEqual(
			shuffled.map((t) => t.letter),
			rack.map((t) => t.letter)
		);
	});

	it('changes visible letter placement for duplicate letters like [A, A, B]', () => {
		const rack = [makeTile('1', 'A'), makeTile('2', 'A'), makeTile('3', 'B')];
		const shuffled = shuffleRack(rack, () => 0.999);

		assert.deepEqual(
			shuffled.map((t) => t.id).sort(),
			['1', '2', '3']
		);
		assert.notDeepEqual(
			shuffled.map((t) => t.letter),
			['A', 'A', 'B']
		);
	});

	it('changes id order when all visible letters are identical', () => {
		const rack = [makeTile('1', 'E'), makeTile('2', 'E')];
		const shuffled = shuffleRack(rack, () => 0.999);

		assert.deepEqual(
			shuffled.map((t) => t.id),
			['2', '1']
		);
	});
});

describe('mergeReorderedRack', () => {
	it('keeps reordered available tiles first and appends pending tiles in relative order', () => {
		const t1 = makeTile('1', 'A');
		const t2 = makeTile('2', 'B');
		const t3 = makeTile('3', 'C');
		const t4 = makeTile('4', 'D');
		const fullRack = [t1, t2, t3, t4]; // assume t2 and t4 are pending on board
		const reorderedAvailable = [t3, t1];

		const merged = mergeReorderedRack(fullRack, reorderedAvailable);
		assert.deepEqual(
			merged.map((t) => t.id),
			['3', '1', '2', '4']
		);
	});
});

describe('swapRackTiles', () => {
	const sample = [makeTile('1', 'A'), makeTile('2', 'B'), makeTile('3', 'C')];

	it('swaps two tiles without mutating the original array', () => {
		const swapped = swapRackTiles(sample, 0, 2);
		assert.deepEqual(
			swapped.map((t) => t.id),
			['3', '2', '1']
		);
		assert.deepEqual(
			sample.map((t) => t.id),
			['1', '2', '3']
		);
	});

	it('returns a copy unchanged for same-index or out-of-bounds indices', () => {
		assert.deepEqual(
			swapRackTiles(sample, 1, 1).map((t) => t.id),
			['1', '2', '3']
		);
		assert.deepEqual(
			swapRackTiles(sample, -1, 1).map((t) => t.id),
			['1', '2', '3']
		);
		assert.deepEqual(
			swapRackTiles(sample, 0, 5).map((t) => t.id),
			['1', '2', '3']
		);
	});
});
