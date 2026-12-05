<script lang="ts">
	import type { ScrabbleTile } from '../types';
	import Tile from './Tile.svelte';
	import Button from './ui/Button.svelte';

	let {
		isOpen = false,
		rack = [],
		onConfirm,
		onCancel
	}: {
		isOpen: boolean;
		rack: ScrabbleTile[];
		onConfirm: (selectedIds: string[]) => void;
		onCancel: () => void;
	} = $props();

	let selectedIds = $state<string[]>([]);

	$effect(() => {
		if (!isOpen) {
			selectedIds = [];
		}
	});

	function toggleTile(id: string) {
		if (selectedIds.includes(id)) {
			selectedIds = selectedIds.filter((tId) => tId !== id);
		} else {
			selectedIds = [...selectedIds, id];
		}
	}

	function handleConfirm() {
		if (selectedIds.length > 0) {
			onConfirm(selectedIds);
			selectedIds = [];
		}
	}

	function handleClose() {
		selectedIds = [];
		onCancel();
	}

	function handleWindowKeyDown(e: KeyboardEvent) {
		if (isOpen && e.key === 'Escape') {
			e.preventDefault();
			handleClose();
		}
	}
</script>

<svelte:window onkeydown={handleWindowKeyDown} />

{#if isOpen}
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
		onclick={handleClose}
	>
		<div
			role="dialog"
			tabindex="-1"
			aria-modal="true"
			aria-labelledby="swap-dialog-title"
			class="bg-white rounded-2xl p-6 max-w-md w-full shadow-2xl border border-slate-200 flex flex-col gap-4 animate-in fade-in zoom-in-95"
			onclick={(e) => e.stopPropagation()}
		>
			<div>
				<h3 id="swap-dialog-title" class="text-lg font-bold text-slate-900">Swap Tiles</h3>
				<p class="text-xs text-slate-500 mt-1">
					Select tiles to return to the bag and receive new random ones. This will end your turn.
				</p>
			</div>

			<div class="flex items-center justify-center gap-1.5 sm:gap-2 px-2 sm:px-3 py-4 bg-slate-50 rounded-xl border border-slate-100 min-h-[80px]">
				{#each rack as tile (tile.id)}
					<button
						type="button"
						aria-pressed={selectedIds.includes(tile.id)}
						aria-label={tile.isBlank ? 'Select blank tile to swap' : `Select ${tile.letter} tile to swap`}
						onclick={() => toggleTile(tile.id)}
						class="flex-1 min-w-0 max-w-[46px] sm:max-w-[54px] md:max-w-[62px] cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-amber-600"
					>
						<Tile
							{tile}
							size="normal"
							isSelected={selectedIds.includes(tile.id)}
						/>
					</button>
				{/each}
			</div>

			<div class="flex items-center justify-between pt-2">
				<span class="text-xs font-semibold text-slate-600">
					{selectedIds.length} tile(s) selected
				</span>

				<div class="flex items-center gap-2">
					<Button variant="outline" size="sm" onclick={handleClose}>
						Cancel
					</Button>
					<Button
						variant="default"
						size="sm"
						onclick={handleConfirm}
						disabled={selectedIds.length === 0}
						class="bg-amber-600 hover:bg-amber-700 text-white"
					>
						Confirm Swap
					</Button>
				</div>
			</div>
		</div>
	</div>
{/if}
