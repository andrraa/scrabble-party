import { PACKED_WORDS } from './words-packed';

let dictionarySet: Set<string> | null = null;
let wordsByLengthMap: Map<number, string[]> | null = null;

/** Lazily load and cache the Collins CSW24 word set per isolate. */
export function getDictionary(): Set<string> {
	if (dictionarySet) return dictionarySet;

	dictionarySet = new Set<string>(PACKED_WORDS.split(' '));
	return dictionarySet;
}

/** Lazily index words of length 2..9 by length for fast bot search. */
export function getWordsByLength(): Map<number, string[]> {
	if (wordsByLengthMap) return wordsByLengthMap;

	const dict = getDictionary();
	const map = new Map<number, string[]>();
	for (let len = 2; len <= 9; len++) {
		map.set(len, []);
	}
	for (const word of dict) {
		if (word.length >= 2 && word.length <= 9) {
			map.get(word.length)!.push(word);
		}
	}
	wordsByLengthMap = map;
	return wordsByLengthMap;
}
