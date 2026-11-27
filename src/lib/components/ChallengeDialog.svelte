<script lang="ts">
	import type { PendingChallenge } from '../types';
	import Button from './ui/Button.svelte';

	let {
		isOpen = false,
		pendingChallenge = null,
		isChallenger = false,
		serverClockOffset = 0,
		onAccept,
		onChallenge
	}: {
		isOpen: boolean;
		pendingChallenge: PendingChallenge | null;
		isChallenger: boolean;
		serverClockOffset?: number;
		onAccept: () => void;
		onChallenge: () => void;
	} = $props();

	const wordsStr = $derived(
		pendingChallenge?.words.map((w) => w.word).join(', ') || ''
	);

	let isPeeking = $state(false);
	let secondsLeft = $state<number | null>(null);

	$effect(() => {
		const challenge = pendingChallenge;
		if (!isOpen || !challenge) {
			isPeeking = false;
			secondsLeft = null;
			return;
		}
		isPeeking = false;

		if (!challenge.expiresAt) {
			secondsLeft = null;
			return;
		}

		const expiresAt = challenge.expiresAt;
		const update = () => {
			const nowServer = Date.now() + serverClockOffset;
			secondsLeft = Math.max(0, Math.ceil((expiresAt - nowServer) / 1000));
		};
		update();
		const interval = setInterval(update, 250);
		return () => clearInterval(interval);
	});
</script>

{#if isOpen && pendingChallenge}
	{#if isChallenger}
		{#if isPeeking}
			<!-- Non-blocking floating bar while inspecting the board -->
			<div class="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 w-[94%] max-w-lg bg-white/95 backdrop-blur-md rounded-2xl p-3 shadow-2xl border border-amber-300 flex flex-wrap items-center justify-between gap-2 animate-in fade-in slide-in-from-bottom">
				<div class="flex flex-col min-w-0">
					<span class="text-[11px] font-bold text-slate-900 truncate">
						Inspecting: <span class="font-mono">{wordsStr}</span> (+{pendingChallenge.totalScore} pts)
					</span>
					{#if secondsLeft !== null}
						<span class="text-[10px] font-semibold text-amber-800">Auto-accept in {secondsLeft}s</span>
					{/if}
				</div>
				<div class="flex items-center gap-1.5 shrink-0">
					<Button variant="outline" size="sm" onclick={() => (isPeeking = false)}>
						Details
					</Button>
					<Button variant="outline" size="sm" onclick={onAccept}>
						Accept
					</Button>
					<Button
						variant="default"
						size="sm"
						onclick={onChallenge}
						class="bg-rose-600 hover:bg-rose-700 text-white"
					>
						Challenge (-5)
					</Button>
				</div>
			</div>
		{:else}
			<!-- Modal for the Opponent (Decider) -->
			<div class="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
				<div
					role="dialog"
					aria-modal="true"
					aria-labelledby="challenge-dialog-title"
					class="bg-white rounded-2xl p-5 sm:p-6 max-w-sm sm:max-w-md w-full shadow-2xl border border-slate-200 flex flex-col gap-4 text-center animate-in fade-in zoom-in-95 duration-150"
				>
					<div>
						<div class="flex items-center justify-center gap-2 mb-1.5">
							<span class="inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold tracking-wider uppercase bg-amber-100 text-amber-900 border border-amber-300">
								Official Challenge Window
							</span>
							{#if secondsLeft !== null}
								<span class="inline-block px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-slate-100 text-slate-700 border border-slate-200">
									{secondsLeft}s
								</span>
							{/if}
						</div>
						<h3 id="challenge-dialog-title" class="text-lg sm:text-xl font-extrabold text-slate-900">
							Challenge {pendingChallenge.playerName}'s Play?
						</h3>
						<p class="text-xs text-slate-500 mt-1">
							Review the formed word(s) on the board before making your decision.
						</p>
					</div>

					<!-- Word details card -->
					<div class="p-3.5 bg-slate-50 rounded-xl border border-slate-200 flex flex-col gap-2">
						<div class="flex items-center justify-between text-xs">
							<span class="text-slate-600 font-medium">Played Word(s):</span>
							<span class="font-bold text-sm text-slate-900 font-mono tracking-wider">
								{wordsStr}
							</span>
						</div>
						<div class="flex items-center justify-between text-xs">
							<span class="text-slate-600 font-medium">Claimed Score:</span>
							<span class="font-bold text-amber-900 bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200">
								+{pendingChallenge.totalScore} pts
							</span>
						</div>
						{#if pendingChallenge.isBingo}
							<div class="text-[11px] font-bold text-emerald-700 bg-emerald-50 py-1 px-2 rounded-md border border-emerald-200">
								🎉 BINGO! All 7 tiles played (+50 bonus)
							</div>
						{/if}
					</div>

					<!-- Penalty Rule Notice -->
					<div class="text-[11px] text-left p-2.5 rounded-lg bg-amber-50/70 border border-amber-200 text-amber-900 leading-relaxed">
						<strong class="font-bold">Tournament Rule (Option B):</strong>
						If you challenge and the word is <em>valid</em> in Collins CSW24, you lose <strong>5 points</strong>. If the word is <em>invalid</em>, it is removed from the board and {pendingChallenge.playerName} scores 0 points.
					</div>

					<Button
						variant="outline"
						size="sm"
						onclick={() => (isPeeking = true)}
						class="w-full text-xs font-semibold text-slate-700 border-slate-300"
					>
						👀 Peek Board
					</Button>

					<!-- Action Buttons -->
					<div class="flex items-center gap-2">
						<Button
							variant="outline"
							size="default"
							onclick={onAccept}
							class="flex-1 text-xs sm:text-sm font-semibold border-slate-300 hover:bg-slate-100"
						>
							Accept Play
						</Button>
						<Button
							variant="default"
							size="default"
							onclick={onChallenge}
							class="flex-1 text-xs sm:text-sm font-semibold bg-rose-600 hover:bg-rose-700 text-white shadow-xs"
						>
							Challenge (-5)
						</Button>
					</div>
				</div>
			</div>
		{/if}
	{:else}
		<!-- Floating banner for the Active Player / Spectators while opponent decides -->
		<div class="fixed top-18 left-1/2 -translate-x-1/2 z-40 bg-amber-900/90 text-amber-50 backdrop-blur-md px-4 py-2 rounded-2xl shadow-xl border border-amber-600/40 text-xs font-medium flex items-center gap-2 animate-in fade-in slide-in-from-top-2 duration-150">
			<span class="w-2 h-2 rounded-full bg-amber-400 animate-ping"></span>
			<span>
				Waiting for opponent to accept or challenge "{wordsStr}"{secondsLeft !== null ? ` (${secondsLeft}s)` : ''}...
			</span>
		</div>
	{/if}
{/if}
