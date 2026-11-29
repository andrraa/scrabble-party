<script lang="ts">
	import { tick } from 'svelte';
	import type { ScrabbleTile } from '../types';
	import { reorderRack, swapRackTiles } from '../engine/rack-utils';
	import Tile from './Tile.svelte';
	import Button from './ui/Button.svelte';

	const DRAG_THRESHOLD_PX = 6;
	const RACK_VERTICAL_TOLERANCE_PX = 28;
	const TOUCH_GHOST_Y_OFFSET_PX = 24;

	interface DragState {
		pointerId: number;
		pointerType: string;
		tile: ScrabbleTile;
		originIndex: number;
		startX: number;
		startY: number;
		currentX: number;
		currentY: number;
		width: number;
		height: number;
		offsetX: number;
		offsetY: number;
		isDragging: boolean;
		hoverRackIndex: number | null;
		hoverBoardCell: { row: number; col: number } | null;
	}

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
		onReorderRack,
		onDropTileOnBoard,
		onDragHoverCell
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
		onDropTileOnBoard?: (row: number, col: number, tile: ScrabbleTile) => void;
		onDragHoverCell?: (cell: { row: number; col: number } | null) => void;
	} = $props();

	let rackEl = $state<HTMLDivElement | null>(null);
	let dragState = $state<DragState | null>(null);
	let suppressNextClick = false;
	let suppressTimer: ReturnType<typeof setTimeout> | null = null;

	const isPointerActive = $derived(dragState !== null);

	const previewRack = $derived.by(() => {
		if (dragState?.isDragging && dragState.hoverRackIndex !== null) {
			return reorderRack(rack, dragState.originIndex, dragState.hoverRackIndex);
		}
		return rack;
	});

	function clearDragState() {
		dragState = null;
		onDragHoverCell?.(null);
	}

	function setHoverCell(next: { row: number; col: number } | null) {
		if (!dragState) return;
		const prev = dragState.hoverBoardCell;
		if (prev?.row === next?.row && prev?.col === next?.col) return;
		dragState.hoverBoardCell = next;
		onDragHoverCell?.(next);
	}

	function handleTilePointerDown(e: PointerEvent, tile: ScrabbleTile, index: number) {
		if (e.pointerType === 'mouse' && e.button !== 0) return;
		if (dragState) return;

		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		dragState = {
			pointerId: e.pointerId,
			pointerType: e.pointerType,
			tile,
			originIndex: index,
			startX: e.clientX,
			startY: e.clientY,
			currentX: e.clientX,
			currentY: e.clientY,
			width: rect.width,
			height: rect.height,
			offsetX: e.clientX - rect.left,
			offsetY: e.clientY - rect.top,
			isDragging: false,
			hoverRackIndex: index,
			hoverBoardCell: null
		};
	}

	function handleWindowPointerMove(e: PointerEvent) {
		if (!dragState || e.pointerId !== dragState.pointerId) return;

		dragState.currentX = e.clientX;
		dragState.currentY = e.clientY;

		if (!dragState.isDragging) {
			const dist = Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY);
			if (dist < DRAG_THRESHOLD_PX) return;
			dragState.isDragging = true;
			if (selectedTileId) {
				onSelectTile(null);
			}
		}

		e.preventDefault();

		const rackRect = rackEl?.getBoundingClientRect();
		const insideRack =
			rackRect &&
			e.clientX >= rackRect.left - 12 &&
			e.clientX <= rackRect.right + 12 &&
			e.clientY >= rackRect.top - RACK_VERTICAL_TOLERANCE_PX &&
			e.clientY <= rackRect.bottom + RACK_VERTICAL_TOLERANCE_PX;

		if (insideRack && rackRect) {
			const ratio = (e.clientX - rackRect.left) / Math.max(1, rackRect.width);
			const slotIdx = Math.max(0, Math.min(rack.length - 1, Math.floor(ratio * 7)));
			dragState.hoverRackIndex = slotIdx;
			setHoverCell(null);
			return;
		}

		dragState.hoverRackIndex = null;

		if (!isTurn) {
			setHoverCell(null);
			return;
		}

		const hitY =
			dragState.pointerType === 'touch' ? e.clientY - TOUCH_GHOST_Y_OFFSET_PX : e.clientY;
		const el = document.elementFromPoint(e.clientX, hitY)?.closest<HTMLElement>('[data-board-cell]');
		if (el) {
			const row = Number(el.dataset.row);
			const col = Number(el.dataset.col);
			if (Number.isInteger(row) && Number.isInteger(col)) {
				setHoverCell({ row, col });
				return;
			}
		}

		setHoverCell(null);
	}

	function handleWindowPointerUp(e: PointerEvent) {
		if (!dragState || e.pointerId !== dragState.pointerId) return;

		const snapshot = {
			isDragging: dragState.isDragging,
			originIndex: dragState.originIndex,
			hoverRackIndex: dragState.hoverRackIndex,
			hoverBoardCell: dragState.hoverBoardCell,
			tile: dragState.tile
		};
		clearDragState();

		if (!snapshot.isDragging) return;

		suppressNextClick = true;
		if (suppressTimer) clearTimeout(suppressTimer);
		suppressTimer = setTimeout(() => {
			suppressNextClick = false;
			suppressTimer = null;
		}, 0);

		if (snapshot.hoverRackIndex !== null && snapshot.hoverRackIndex !== snapshot.originIndex) {
			onReorderRack?.(reorderRack(rack, snapshot.originIndex, snapshot.hoverRackIndex));
		} else if (snapshot.hoverBoardCell && isTurn) {
			onDropTileOnBoard?.(snapshot.hoverBoardCell.row, snapshot.hoverBoardCell.col, snapshot.tile);
		}
	}

	function handleWindowPointerCancel(e: PointerEvent) {
		if (!dragState || e.pointerId !== dragState.pointerId) return;
		clearDragState();
	}

	function handleWindowBlur() {
		if (dragState) clearDragState();
	}

	$effect(() => {
		if (!isPointerActive) return;

		window.addEventListener('pointermove', handleWindowPointerMove, { passive: false });
		window.addEventListener('pointerup', handleWindowPointerUp);
		window.addEventListener('pointercancel', handleWindowPointerCancel);
		window.addEventListener('blur', handleWindowBlur);

		return () => {
			window.removeEventListener('pointermove', handleWindowPointerMove);
			window.removeEventListener('pointerup', handleWindowPointerUp);
			window.removeEventListener('pointercancel', handleWindowPointerCancel);
			window.removeEventListener('blur', handleWindowBlur);
		};
	});

	$effect(() => {
		if (!dragState) return;
		const activeId = dragState.tile.id;
		if (!rack.some((t) => t.id === activeId)) {
			clearDragState();
		}
	});

	$effect(() => {
		return () => {
			if (suppressTimer) clearTimeout(suppressTimer);
		};
	});

	function handleEmptySlotClick(targetIdx: number) {
		if (selectedTileId && onReorderRack) {
			const fromIdx = rack.findIndex((t) => t.id === selectedTileId);
			if (fromIdx !== -1) {
				onReorderRack(reorderRack(rack, fromIdx, targetIdx));
				onSelectTile(null);
			}
		}
	}

	function handleTileClick(tile: ScrabbleTile, index: number) {
		if (suppressNextClick) return;
		if (selectedTileId === tile.id) {
			onSelectTile(null);
			return;
		}
		if (selectedTileId && onReorderRack) {
			const selectedIdx = rack.findIndex((t) => t.id === selectedTileId);
			if (selectedIdx !== -1 && selectedIdx !== index) {
				onReorderRack(swapRackTiles(rack, selectedIdx, index));
				onSelectTile(null);
				return;
			}
		}
		onSelectTile(tile);
	}

	async function handleTileKeyDown(e: KeyboardEvent, tile: ScrabbleTile, index: number) {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			handleTileClick(tile, index);
			return;
		}

		if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && onReorderRack) {
			const nextIdx = index + (e.key === 'ArrowLeft' ? -1 : 1);
			if (nextIdx < 0 || nextIdx >= rack.length) return;
			e.preventDefault();
			onReorderRack(reorderRack(rack, index, nextIdx));
			await tick();
			rackEl?.querySelector<HTMLElement>(`[data-rack-tile-index="${nextIdx}"]`)?.focus();
		}
	}
</script>

<div class="flex flex-col items-center gap-1 sm:gap-1.5 w-full max-w-full sm:max-w-[500px] mx-auto">
	<!-- Fixed 7-Slot Tile Rack Stand (Tap to select, Drag to reorder or place) -->
	<div
		bind:this={rackEl}
		data-rack
		class="grid grid-cols-7 gap-1 sm:gap-1.5 md:gap-2 px-2 sm:px-3 py-1.5 sm:py-2 bg-[#4a3525] rounded-xl shadow-inner border border-[#3b2a1d] w-full items-center justify-items-center min-h-[48px] sm:min-h-[56px] md:min-h-[64px]"
	>
		{#each Array(7) as _, index (index)}
			{@const tile = previewRack[index]}
			{@const isDraggedSlot = Boolean(dragState?.isDragging && tile && tile.id === dragState.tile.id)}
			<div class="w-full flex items-center justify-center aspect-[4/5] rounded-md transition-colors duration-75">
				{#if tile}
					{#if isDraggedSlot}
						<div
							aria-hidden="true"
							class="w-full max-w-[46px] sm:max-w-[54px] md:max-w-[62px] aspect-[4/5] rounded-md border-2 border-dashed border-amber-400/70 bg-[#3a281a]/70"
						></div>
					{:else}
						<div
							role="button"
							tabindex="0"
							data-rack-tile-index={index}
							aria-label={`${tile.isBlank ? 'Blank wildcard tile' : `Tile ${tile.letter}, ${tile.value} points`}. Drag or use left and right arrows to reorder`}
							aria-pressed={selectedTileId === tile.id}
							onpointerdown={(e) => handleTilePointerDown(e, tile, index)}
							onkeydown={(e) => handleTileKeyDown(e, tile, index)}
							class="w-full h-full flex items-center justify-center cursor-grab active:cursor-grabbing rounded-md touch-none select-none focus-visible:outline-2 focus-visible:outline-amber-400 {selectedTileId && selectedTileId !== tile.id ? 'hover:ring-2 hover:ring-amber-300/80' : ''}"
						>
							<Tile
								{tile}
								size="normal"
								isSelected={selectedTileId === tile.id}
								onclick={() => handleTileClick(tile, index)}
							/>
						</div>
					{/if}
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

	{#if dragState?.isDragging}
		{@const ghostTop =
			dragState.currentY -
			dragState.offsetY -
			(dragState.pointerType === 'touch' ? TOUCH_GHOST_Y_OFFSET_PX : 0)}
		<div
			aria-hidden="true"
			class="fixed pointer-events-none z-50"
			style="left: {dragState.currentX - dragState.offsetX}px; top: {ghostTop}px; width: {dragState.width}px; height: {dragState.height}px;"
		>
			<Tile
				tile={dragState.tile}
				size="normal"
				class="max-w-none w-full h-full scale-105 shadow-xl ring-2 ring-amber-400/90 opacity-95"
			/>
		</div>
	{/if}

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
				{#if selectedTileId}
					{#if isTurn}
						Tap another rack tile to swap, or tap a board cell to place
					{:else}
						Tap another rack tile to swap positions
					{/if}
				{:else if isTurn}
					Drag or tap two rack tiles to arrange, or place on board
				{:else}
					Waiting for opponent — drag, tap-swap, or shuffle rack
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
				disabled={rack.length < 2}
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
