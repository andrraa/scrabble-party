<script lang="ts">
	import type { ScrabbleTile } from '../types';
	import Tile from './Tile.svelte';
	import Button from './ui/Button.svelte';

	let {
		rack,
		selectedTileId = null,
		isTurn = false,
		hasPending = false,
		canSwap = true,
		liveWordPreview = null,
		onSelectTile,
		onShuffle,
		onRecall,
		onOpenSwap,
		onPass,
		onPlay,
		onReorderRack
	}: {
		rack: ScrabbleTile[];
		selectedTileId?: string | null;
		isTurn?: boolean;
		hasPending?: boolean;
		canSwap?: boolean;
		liveWordPreview?: { words: string[]; score: number; isValid: boolean; error?: string; isBingo?: boolean } | null;
		onSelectTile: (tile: ScrabbleTile | null) => void;
		onShuffle: () => void;
		onRecall: () => void;
		onOpenSwap: () => void;
		onPass: () => void;
		onPlay: () => void;
		onReorderRack?: (newRack: ScrabbleTile[]) => void;
	} = $props();

	let draggedRackIdx = $state<number | null>(null);

	function handleDragStart(e: DragEvent, tile: ScrabbleTile, index: number) {
		draggedRackIdx = index;
		if (e.dataTransfer) {
			e.dataTransfer.setData('application/json', JSON.stringify(tile));
			e.dataTransfer.setData('text/rack-index', index.toString());
			e.dataTransfer.effectAllowed = 'move';
		}
		if (selectedTileId !== tile.id) {
			onSelectTile(tile);
		}
	}

	function handleRackSlotDrop(e: DragEvent, targetIdx: number) {
		e.preventDefault();
		const fromRackIdxStr = e.dataTransfer?.getData('text/rack-index');
		if (fromRackIdxStr !== undefined && fromRackIdxStr !== '') {
			const fromIdx = parseInt(fromRackIdxStr, 10);
			if (!isNaN(fromIdx) && fromIdx !== targetIdx && onReorderRack) {
				const newRack = [...rack];
				const [moved] = newRack.splice(fromIdx, 1);
				if (moved) {
					const insertIdx = Math.min(targetIdx, newRack.length);
					newRack.splice(insertIdx, 0, moved);
					onReorderRack(newRack);
				}
			}
		}
		draggedRackIdx = null;
		onSelectTile(null);
	}

	function handleRackSlotDragOver(e: DragEvent) {
		e.preventDefault();
		if (e.dataTransfer) {
			e.dataTransfer.dropEffect = 'move';
		}
	}

	function handleEmptySlotClick(targetIdx: number) {
		if (selectedTileId && onReorderRack) {
			const fromIdx = rack.findIndex((t) => t.id === selectedTileId);
			if (fromIdx !== -1) {
				const newRack = [...rack];
				const [moved] = newRack.splice(fromIdx, 1);
				if (moved) {
					const insertIdx = Math.min(targetIdx, newRack.length);
					newRack.splice(insertIdx, 0, moved);
					onReorderRack(newRack);
				}
				onSelectTile(null);
			}
		}
	}

	function handleTileClick(tile: ScrabbleTile) {
		if (selectedTileId === tile.id) {
			onSelectTile(null);
		} else {
			onSelectTile(tile);
		}
	}

	function handleTileKeyDown(e: KeyboardEvent, tile: ScrabbleTile) {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			handleTileClick(tile);
		}
	}
</script>

<div class="flex flex-col items-center gap-1 sm:gap-1.5 w-full max-w-full sm:max-w-[500px] mx-auto">
	<!-- Fixed 7-Slot Tile Rack Stand (Tap to select, Drag to place/reorder) -->
	<div
		data-rack
		class="grid grid-cols-7 gap-1 sm:gap-1.5 md:gap-2 px-2 sm:px-3 py-1.5 sm:py-2 bg-[#4a3525] rounded-xl shadow-inner border border-[#3b2a1d] w-full items-center justify-items-center min-h-[48px] sm:min-h-[56px] md:min-h-[64px]"
	>
		{#each Array(7) as _, index (index)}
			{@const tile = rack[index]}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				class="w-full flex items-center justify-center aspect-[4/5] rounded-md transition-colors duration-75"
				ondragover={handleRackSlotDragOver}
				ondrop={(e) => handleRackSlotDrop(e, index)}
			>
				{#if tile}
					<div
						role="button"
						tabindex="0"
						aria-label={tile.isBlank ? 'Blank wildcard tile' : `Tile ${tile.letter}, ${tile.value} points`}
						aria-pressed={selectedTileId === tile.id}
						draggable="true"
						ondragstart={(e) => handleDragStart(e, tile, index)}
						ondragend={() => { draggedRackIdx = null; }}
						onkeydown={(e) => handleTileKeyDown(e, tile)}
						class="w-full h-full flex items-center justify-center cursor-grab active:cursor-grabbing rounded-md focus-visible:outline-2 focus-visible:outline-amber-400"
					>
						<Tile
							{tile}
							size="normal"
							isSelected={selectedTileId === tile.id}
							onclick={() => handleTileClick(tile)}
						/>
					</div>
				{:else}
					<button
						type="button"
						tabindex={selectedTileId ? 0 : -1}
						aria-label={selectedTileId ? `Move selected tile to slot ${index + 1}` : `Empty slot ${index + 1}`}
						class="w-full max-w-[42px] sm:max-w-[48px] md:max-w-[54px] aspect-[4/5] rounded-md border border-[#3b2a1d]/60 bg-[#3a281a]/50 cursor-pointer"
						onclick={() => handleEmptySlotClick(index)}
					></button>
				{/if}
			</div>
		{/each}
	</div>

	<!-- Fixed-Height Live Preview Sub-row -->
	<div class="h-5 w-full flex items-center justify-between px-1.5 text-xs font-semibold overflow-hidden">
		{#if hasPending && liveWordPreview}
			{#if liveWordPreview.isValid}
				<div class="flex items-center gap-1.5 min-w-0 animate-in fade-in duration-100">
					<span class="text-amber-800 text-[10px] sm:text-xs shrink-0">Preview:</span>
					<span class="font-mono text-amber-950 font-bold text-xs truncate">
						{liveWordPreview.words.join(', ')}
					</span>
					{#if liveWordPreview.isBingo}
						<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[9px] font-extrabold shrink-0">BINGO</span>
					{/if}
				</div>
				<div class="flex items-center gap-1 shrink-0 text-emerald-700 font-bold text-xs animate-in fade-in duration-100">
					<span>+{liveWordPreview.score} pts</span>
				</div>
			{:else}
				<div class="flex items-center gap-1.5 min-w-0 text-rose-600 text-[11px] font-medium truncate">
					<span>⚠️</span>
					<span class="truncate">{liveWordPreview.error || 'Invalid placement'}</span>
				</div>
			{/if}
		{:else}
			<div class="text-[10px] sm:text-[11px] text-slate-500 font-normal italic truncate">
				{#if isTurn}
					Tap or drag tiles onto the board
				{:else}
					Waiting for opponent's turn...
				{/if}
			</div>
		{/if}
	</div>

	<!-- Controls & Actions -->
	<div class="flex items-center justify-between gap-1 sm:gap-1.5 w-full">
		<!-- Left helper actions: Shuffle & Recall -->
		<div class="flex items-center gap-1 sm:gap-1.5">
			<Button
				variant="outline"
				size="sm"
				onclick={onShuffle}
				title="Shuffle Rack"
				class="text-[11px] sm:text-xs px-2.5 sm:px-3 h-8 sm:h-9 rounded-lg font-medium"
			>
				Shuffle
			</Button>

			<Button
				variant="outline"
				size="sm"
				onclick={onRecall}
				disabled={!hasPending}
				title="Recall all tiles to rack"
				class="text-[11px] sm:text-xs px-2.5 sm:px-3 h-8 sm:h-9 rounded-lg font-medium"
			>
				Recall
			</Button>
		</div>

		<!-- Right gameplay actions: Swap, Pass, Play -->
		<div class="flex items-center gap-1 sm:gap-1.5">
			<Button
				variant="secondary"
				size="sm"
				onclick={onOpenSwap}
				disabled={!isTurn || !canSwap || hasPending}
				class="text-[11px] sm:text-xs h-8 sm:h-9 px-2.5 sm:px-3 rounded-lg font-medium"
			>
				Swap
			</Button>

			<Button
				variant="secondary"
				size="sm"
				onclick={onPass}
				disabled={!isTurn || hasPending}
				class="text-[11px] sm:text-xs h-8 sm:h-9 px-2.5 sm:px-3 rounded-lg text-slate-700 hover:text-slate-900 font-medium"
			>
				Pass
			</Button>

			<Button
				variant="default"
				size="default"
				onclick={onPlay}
				disabled={!isTurn || !hasPending || !liveWordPreview?.isValid}
				class="h-8 sm:h-9 px-3.5 sm:px-5 font-semibold text-xs sm:text-sm bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs rounded-lg"
			>
				Play Word
			</Button>
		</div>
	</div>
</div>
