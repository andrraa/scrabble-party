<script lang="ts">
	import type { BoardCell, ScrabbleTile } from '../types';
	import Tile from './Tile.svelte';
	import { clsx } from 'clsx';

	const COL_LETTERS = 'ABCDEFGHIJKLMNO';

	let {
		cell,
		row,
		col,
		pendingTile = null,
		isOpponentDraft = false,
		isLastMove = false,
		isTarget = false,
		onPlace,
		onDropTile,
		onRemove
	}: {
		cell: BoardCell;
		row: number;
		col: number;
		pendingTile?: ScrabbleTile | null;
		isOpponentDraft?: boolean;
		isLastMove?: boolean;
		isTarget?: boolean;
		onPlace?: (row: number, col: number) => void;
		onDropTile?: (e: DragEvent, row: number, col: number) => void;
		onRemove?: (row: number, col: number) => void;
	} = $props();

	const tileToRender = $derived(cell.tile || pendingTile);
	const isPending = $derived(!cell.isLocked && pendingTile !== null && !isOpponentDraft);
	const isLocked = $derived(cell.isLocked && cell.tile !== null);
	const isUnverified = $derived(!cell.isLocked && cell.tile !== null);

	const multiplierLabel = $derived.by(() => {
		switch (cell.multiplier) {
			case 'TW':
				return '3W';
			case 'DW':
				return '2W';
			case 'TL':
				return '3L';
			case 'DL':
				return '2L';
			case 'CENTER':
				return '★';
			default:
				return '';
		}
	});

	const cellColorClass = $derived.by(() => {
		if (tileToRender) return 'bg-[#ece4d8]';

		switch (cell.multiplier) {
			case 'TW':
				return 'bg-red-200 text-red-950 font-extrabold border-red-300';
			case 'DW':
				return 'bg-rose-100 text-rose-900 font-bold border-rose-200';
			case 'TL':
				return 'bg-blue-200 text-blue-950 font-extrabold border-blue-300';
			case 'DL':
				return 'bg-sky-100 text-sky-900 font-bold border-sky-200';
			case 'CENTER':
				return 'bg-amber-200 text-amber-950 font-extrabold border-amber-300';
			default:
				return 'bg-[#efebe4] text-slate-500 border-[#e5dfd6]';
		}
	});

	const ariaLabel = $derived.by(() => {
		const coord = `${COL_LETTERS[col]}${row + 1}`;
		if (tileToRender) {
			const letter = tileToRender.isBlank ? (tileToRender.assignedLetter || 'Blank') : tileToRender.letter;
			const status = isPending ? ', placed pending, activate to recall' : isLocked ? '' : ', unverified';
			return `${coord}, tile ${letter}${status}`;
		}
		const multText =
			cell.multiplier === 'CENTER'
				? 'Center Star'
				: cell.multiplier === 'NORMAL'
					? 'Empty'
					: cell.multiplier;
		return `${coord}, ${multText}`;
	});

	function handleDragOver(e: DragEvent) {
		e.preventDefault();
		if (e.dataTransfer) {
			e.dataTransfer.dropEffect = 'move';
		}
	}

	function handleCellClick() {
		if (isPending && onRemove) {
			onRemove(row, col);
		} else if (onPlace) {
			onPlace(row, col);
		}
	}

	function handleKeyDown(e: KeyboardEvent) {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			handleCellClick();
		}
	}
</script>

<div
	role="button"
	tabindex={isPending || !tileToRender ? 0 : -1}
	aria-label={ariaLabel}
	class={clsx(
		'relative border flex items-center justify-center aspect-square transition-colors duration-75 p-[0.5px] select-none touch-manipulation focus-visible:outline-2 focus-visible:outline-amber-600 focus-visible:z-30',
		cellColorClass,
		isTarget && 'ring-2 ring-blue-500 ring-inset bg-blue-100',
		!tileToRender && 'active:bg-slate-200 cursor-pointer',
		isPending && 'cursor-pointer'
	)}
	onclick={handleCellClick}
	onkeydown={handleKeyDown}
	ondragover={handleDragOver}
	ondrop={(e) => onDropTile?.(e, row, col)}
>
	{#if tileToRender}
		<Tile
			tile={tileToRender}
			size="board"
			{isPending}
			{isLocked}
			{isOpponentDraft}
			{isUnverified}
			{isLastMove}
		/>
	{:else}
		<span class="text-[clamp(7.5px,2.2vw,11px)] font-bold tracking-tighter leading-none select-none">
			{multiplierLabel}
		</span>
	{/if}
</div>
