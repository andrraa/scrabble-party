<script lang="ts">
	import type { BoardCell, PlacedTileMove, ScrabbleTile } from '../types';
	import Cell from './Cell.svelte';

	const COL_LABELS = 'ABCDEFGHIJKLMNO'.split('');

	let {
		board,
		pendingPlacements = [],
		draftPlacements = [],
		lastMoveCoords = [],
		isMyTurn = true,
		dragTargetCell = null,
		onPlaceTile,
		onRemovePendingTile
	}: {
		board: BoardCell[][];
		pendingPlacements?: PlacedTileMove[];
		draftPlacements?: PlacedTileMove[];
		lastMoveCoords?: { row: number; col: number }[];
		isMyTurn?: boolean;
		dragTargetCell?: { row: number; col: number } | null;
		onPlaceTile: (row: number, col: number, tile?: ScrabbleTile) => void;
		onRemovePendingTile: (row: number, col: number) => void;
	} = $props();

	const activeTileMap = $derived.by(() => {
		const map = new Map<string, { tile: ScrabbleTile; isOpponentDraft: boolean }>();
		if (isMyTurn) {
			for (const p of pendingPlacements) {
				map.set(`${p.row},${p.col}`, { tile: p.tile, isOpponentDraft: false });
			}
		} else {
			for (const p of draftPlacements) {
				map.set(`${p.row},${p.col}`, { tile: p.tile, isOpponentDraft: true });
			}
		}
		return map;
	});

	const lastMoveSet = $derived.by(() => {
		const set = new Set<string>();
		for (const coord of lastMoveCoords) {
			set.add(`${coord.row},${coord.col}`);
		}
		return set;
	});
</script>

<div class="flex items-center justify-center select-none w-full lg:h-full lg:flex-1 lg:min-h-0 lg:[container-type:size]">
	<div class="w-full max-w-full aspect-square lg:w-[min(100cqw,100cqh)] lg:h-[min(100cqw,100cqh)] mx-auto flex flex-col">
		<!-- Compact Column Coordinates (A–O) on sm+ -->
		<div class="hidden sm:grid grid-cols-[16px_1fr] gap-0.5 mb-0.5 shrink-0">
			<span></span>
			<div class="grid grid-cols-15 text-center text-[9px] font-mono font-semibold text-slate-500 leading-none">
				{#each COL_LABELS as label (label)}
					<span>{label}</span>
				{/each}
			</div>
		</div>

		<div class="flex-1 min-h-0 flex items-stretch gap-0.5">
			<!-- Compact Row Coordinates (1–15) on sm+ -->
			<div class="hidden sm:grid grid-rows-15 w-4 shrink-0 text-right pr-0.5 text-[9px] font-mono font-semibold text-slate-500 items-center">
				{#each Array(15) as _, idx (idx)}
					<span>{idx + 1}</span>
				{/each}
			</div>

			<!-- The 15x15 Grid Container -->
			<div class="scrabble-board-grid flex-1 h-full border border-[#8d7b68] sm:border-2 rounded-lg sm:rounded-xl overflow-hidden shadow-xs bg-[#c7baa7] gap-[1px] p-[1px]">
				{#each board as rowCells, r (r)}
					{#each rowCells as cell, c (c)}
						{@const key = `${r},${c}`}
						{@const activeInfo = activeTileMap.get(key)}
						<Cell
							{cell}
							row={r}
							col={c}
							pendingTile={activeInfo?.tile || null}
							isOpponentDraft={activeInfo?.isOpponentDraft || false}
							isLastMove={lastMoveSet.has(key)}
							isTarget={dragTargetCell?.row === r && dragTargetCell?.col === c}
							onPlace={onPlaceTile}
							onRemove={onRemovePendingTile}
						/>
					{/each}
				{/each}
			</div>
		</div>
	</div>
</div>
