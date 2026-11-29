<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { onDestroy, untrack } from 'svelte';
	import type PartySocket from 'partysocket';
	import type { GameState, PlacedTileMove, ScrabbleTile, ServerMessage } from '$lib/types';
	import { createEmptyBoard, LETTER_DISTRIBUTION, LETTER_VALUES } from '$lib/engine/board-constants';
	import { mergeReorderedRack, shuffleRack } from '$lib/engine/rack-utils';
	import { validateAndScoreMove } from '$lib/engine/validator';
	import { createGameSocket, sendSocketMessage } from '$lib/partykit/client';
	import {
		playTilePlaceSound,
		playRecallSound,
		playShuffleSound,
		playSuccessSound,
		playBingoSound,
		playErrorSound,
		playEmoteSound,
		setMuted
	} from '$lib/audio/sound-effects';
	import Board from '$lib/components/Board.svelte';
	import Rack from '$lib/components/Rack.svelte';
	import ScoreBoard from '$lib/components/ScoreBoard.svelte';
	import GameLog from '$lib/components/GameLog.svelte';
	import BlankDialog from '$lib/components/BlankDialog.svelte';
	import SwapDialog from '$lib/components/SwapDialog.svelte';
	import ChallengeDialog from '$lib/components/ChallengeDialog.svelte';
	import GameOverModal from '$lib/components/GameOverModal.svelte';
	import Card from '$lib/components/ui/Card.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import { saveMatchResult } from '$lib/match-history';
	import { loadRoomSession, saveRoomSession, clearRoomSession } from '$lib/room-session';

	const EMPTY_DICT = new Set<string>();
	const roomCode = $derived((page.params.code || '').toUpperCase());

	let socket = $state<PartySocket | null>(null);
	let currentUserId = $state<string>('');
	let isConnected = $state(false);
	let hasInitialSync = $state(false);
	let isAudioMuted = $state(false);
	let storedPlayerName = $state('Player');
	let serverClockOffset = $state(0);
	let secondsRemaining = $state<number | null>(null);
	let botAutoAddTriggered = $state(false);

	// Translucent floating toast state
	interface Toast {
		id: number;
		type: 'success' | 'error' | 'warning' | 'info';
		message: string;
	}
	let activeToast = $state<Toast | null>(null);
	let toastTimeout: ReturnType<typeof setTimeout> | null = null;
	let draftDebounceTimer: ReturnType<typeof setTimeout> | null = null;
	const emoteTimers = new Map<string, ReturnType<typeof setTimeout>>();

	// Pending tile placement state for active turn
	let pendingPlacements = $state<PlacedTileMove[]>([]);
	let selectedRackTile = $state<ScrabbleTile | null>(null);
	let dragTargetCell = $state<{ row: number; col: number } | null>(null);

	// Active Emotes mapping per player
	let activeEmotes = $state<Record<string, string>>({});

	// Modals & Drawers
	let showBlankDialog = $state(false);
	let pendingBlankCoord = $state<{ row: number; col: number; tile: ScrabbleTile } | null>(null);
	let showSwapDialog = $state(false);
	let showMobileLog = $state(false);
	let showLeaveDialog = $state(false);
	let showPassDialog = $state(false);
	let showBagInfo = $state(false);
	let showNameDialog = $state(false);
	let showGameOverModal = $state(false);
	let tempNewName = $state('');

	// Game state
	let gameState = $state<GameState>({
		code: '',
		status: 'LOBBY',
		board: createEmptyBoard(),
		tileBag: [],
		remainingBagCount: 100,
		players: {},
		playerOrder: [],
		turnPlayerId: '',
		consecutivePasses: 0,
		moveHistory: [],
		winnerId: null,
		lastMoveTime: Date.now(),
		timerDuration: 90,
		allowDeadlock: true,
		challengeMode: false,
		draftPlacements: [],
		lastMoveCoords: [],
		turnStartTime: Date.now(),
		pendingChallenge: null
	});

	const currentPlayer = $derived(currentUserId ? gameState.players[currentUserId] : null);
	const isSpectator = $derived(hasInitialSync && !currentPlayer);
	const isHost = $derived(currentPlayer?.isHost ?? false);
	const isMyTurn = $derived(
		gameState.status === 'PLAYING' &&
			gameState.turnPlayerId === currentUserId &&
			!gameState.pendingChallenge
	);
	const canStartGame = $derived(
		isHost && gameState.playerOrder.length === 2 && gameState.status === 'LOBBY'
	);

	const opponentRackCount = $derived(
		gameState.playerOrder.reduce(
			(sum, pid) => (pid !== currentUserId ? sum + (gameState.players[pid]?.rack.length || 0) : sum),
			0
		)
	);
	const unseenTotalCount = $derived(gameState.remainingBagCount + opponentRackCount);

	// Available rack tiles = player rack minus tiles currently placed as pending on the board
	const availableRack = $derived.by(() => {
		if (!currentPlayer) return [];
		const placedIds = new Set(pendingPlacements.map((p) => p.tile.id));
		return currentPlayer.rack.filter((t) => !placedIds.has(t.id));
	});

	// Calculate remaining unseen tiles lazily only when the pool modal is open
	const remainingTileCounts = $derived.by(() => {
		if (!showBagInfo) return {} as Record<string, number>;
		const counts: Record<string, number> = { ...LETTER_DISTRIBUTION };

		for (const row of gameState.board) {
			for (const cell of row) {
				if (cell.tile) {
					const key = cell.tile.isBlank ? '_' : cell.tile.letter.toUpperCase();
					if (counts[key] !== undefined) {
						counts[key] = Math.max(0, counts[key] - 1);
					}
				}
			}
		}

		if (currentPlayer) {
			for (const t of currentPlayer.rack) {
				const key = t.isBlank ? '_' : t.letter.toUpperCase();
				if (counts[key] !== undefined) {
					counts[key] = Math.max(0, counts[key] - 1);
				}
			}
		}

		return counts;
	});

	// Accurate client-side geometry & multiplier score preview (dictionary still verified on server)
	const liveWordPreview = $derived.by(() => {
		if (pendingPlacements.length === 0) return null;
		const isFirstMove = !gameState.board.some((row) => row.some((cell) => cell.isLocked));
		const result = validateAndScoreMove(gameState.board, pendingPlacements, EMPTY_DICT, isFirstMove, true);

		return {
			words: result.words.map((w) => w.word),
			score: result.totalScore,
			isValid: result.valid,
			error: result.error,
			isBingo: result.isBingo
		};
	});

	function showToast(message: string, type: 'success' | 'error' | 'warning' | 'info' = 'info') {
		if (toastTimeout) clearTimeout(toastTimeout);
		activeToast = { id: Date.now(), type, message };
		toastTimeout = setTimeout(() => {
			activeToast = null;
		}, 3800);
	}

	function sendOrWarn(msg: Parameters<typeof sendSocketMessage>[1]): boolean {
		if (!socket || !sendSocketMessage(socket, msg)) {
			showToast('Not connected to server. Reconnecting...', 'warning');
			return false;
		}
		return true;
	}

	function scheduleDraftSync(immediate = false) {
		if (draftDebounceTimer) {
			clearTimeout(draftDebounceTimer);
			draftDebounceTimer = null;
		}
		if (!isMyTurn || !socket || !isConnected) return;

		const emitDraft = () => {
			if (socket && isConnected && gameState.status === 'PLAYING' && !gameState.pendingChallenge) {
				sendSocketMessage(socket, {
					type: 'DRAFT_MOVE',
					placements: pendingPlacements
				});
			}
		};

		if (immediate) {
			emitDraft();
		} else {
			draftDebounceTimer = setTimeout(emitDraft, 100);
		}
	}

	function handleServerMessage(msg: ServerMessage) {
		switch (msg.type) {
			case 'SYNC_STATE': {
				const myIncoming = msg.state.players[msg.yourPlayerId];
				if (myIncoming && currentPlayer && currentPlayer.rack.length > 0) {
					const incomingIds = new Set(myIncoming.rack.map((t) => t.id));
					const preserved = currentPlayer.rack.filter((t) => incomingIds.has(t.id));
					const preservedIds = new Set(preserved.map((t) => t.id));
					const newlyDrawn = myIncoming.rack.filter((t) => !preservedIds.has(t.id));
					myIncoming.rack = [...preserved, ...newlyDrawn];
				}

				const prevStatus = gameState.status;
				gameState = msg.state;
				hasInitialSync = true;

				if (typeof msg.serverNow === 'number') {
					serverClockOffset = msg.serverNow - Date.now();
				}
				if (msg.yourPlayerId) {
					currentUserId = msg.yourPlayerId;
				}
				if (typeof window !== 'undefined' && msg.yourPlayerId && !msg.yourPlayerId.startsWith('spec_')) {
					saveRoomSession(roomCode, msg.yourPlayerId, msg.yourReconnectToken);
				}

				if (msg.state.status === 'FINISHED' && prevStatus !== 'FINISHED') {
					showGameOverModal = true;
					const p1Id = msg.state.playerOrder[0];
					const p2Id = msg.state.playerOrder[1];
					const p1 = p1Id ? msg.state.players[p1Id] : null;
					const p2 = p2Id ? msg.state.players[p2Id] : null;
					if (p1 && p2) {
						const winner = msg.state.winnerId ? msg.state.players[msg.state.winnerId] : null;
						saveMatchResult({
							id: `${roomCode}_${msg.state.lastMoveTime || Date.now()}`,
							timestamp: msg.state.lastMoveTime || Date.now(),
							roomCode,
							player1: { name: p1.name, score: p1.score },
							player2: { name: p2.name, score: p2.score },
							winnerName: winner ? winner.name : null,
							isTie: msg.state.winnerId === null
						});
					}
				}

				// Reset local turn-scoped UI state when turn ends, game ends, or challenge window opens
				if (
					msg.state.status !== 'PLAYING' ||
					msg.state.turnPlayerId !== currentUserId ||
					msg.state.pendingChallenge
				) {
					pendingPlacements = [];
					selectedRackTile = null;
					dragTargetCell = null;
					showBlankDialog = false;
					pendingBlankCoord = null;
					showSwapDialog = false;
					showPassDialog = false;
				} else if (
					selectedRackTile &&
					!msg.state.players[msg.yourPlayerId]?.rack.some((t) => t.id === selectedRackTile?.id)
				) {
					selectedRackTile = null;
				}
				break;
			}
			case 'DRAFT_UPDATE':
				gameState.draftPlacements = msg.placements;
				break;
			case 'ERROR':
				playErrorSound();
				showToast(msg.message, 'error');
				break;
			case 'NOTIFICATION':
				if (msg.toastType === 'success') {
					if (msg.message.includes('BINGO')) {
						playBingoSound();
					} else {
						playSuccessSound();
					}
				}
				showToast(msg.message, msg.toastType || 'info');
				break;
			case 'EMOTE_EVENT': {
				playEmoteSound();
				const existingTimer = emoteTimers.get(msg.playerId);
				if (existingTimer) clearTimeout(existingTimer);

				activeEmotes = { ...activeEmotes, [msg.playerId]: msg.emote };
				const timer = setTimeout(() => {
					const copy = { ...activeEmotes };
					delete copy[msg.playerId];
					activeEmotes = copy;
					emoteTimers.delete(msg.playerId);
				}, 3500);
				emoteTimers.set(msg.playerId, timer);
				break;
			}
		}
	}

	// Initialize & re-connect socket cleanly whenever roomCode changes
	$effect(() => {
		const code = roomCode;
		if (!code) return;

		let initialName = page.url.searchParams.get('name') || '';
		if (typeof window !== 'undefined') {
			if (!initialName) {
				initialName =
					sessionStorage.getItem('scrabble_player_name') ||
					localStorage.getItem('scrabble_player_name') ||
					'Player';
			} else {
				sessionStorage.setItem('scrabble_player_name', initialName);
			}
			const savedMute = localStorage.getItem('scrabble_mute');
			if (savedMute === 'true') {
				isAudioMuted = true;
				setMuted(true);
			}
		}

		untrack(() => {
			storedPlayerName = initialName;
			currentUserId = '';
			hasInitialSync = false;
			isConnected = false;
			botAutoAddTriggered = false;
			pendingPlacements = [];
			selectedRackTile = null;
			dragTargetCell = null;
			showGameOverModal = false;
			activeEmotes = {};
		});

		const newSocket = createGameSocket(
			code,
			handleServerMessage,
			() => {
				isConnected = true;
				const saved = typeof window !== 'undefined' ? loadRoomSession(code) : null;
				const currentPid = untrack(() => currentUserId);
				const activePid =
					(currentPid && !currentPid.startsWith('spec_') ? currentPid : undefined) || saved?.playerId;
				const token = saved?.reconnectToken;
				sendSocketMessage(newSocket, {
					type: 'JOIN',
					name: untrack(() => storedPlayerName),
					playerId: activePid,
					reconnectToken: token
				});
			},
			() => {
				isConnected = false;
			}
		);
		socket = newSocket;

		return () => {
			newSocket.close();
			if (draftDebounceTimer) {
				clearTimeout(draftDebounceTimer);
				draftDebounceTimer = null;
			}
		};
	});

	// Reactive one-shot AI bot join once Host state is synced (replaces brittle 700ms timeout)
	$effect(() => {
		if (
			hasInitialSync &&
			!botAutoAddTriggered &&
			page.url.searchParams.get('bot') === '1' &&
			isHost &&
			gameState.status === 'LOBBY' &&
			gameState.playerOrder.length === 1
		) {
			botAutoAddTriggered = true;
			handleAddBot();
		}
	});

	// Single clock-skew-compensated turn timer countdown (pauses automatically during pendingChallenge)
	let lastExpiredTurnStart = $state<number>(0);

	$effect(() => {
		if (
			gameState.status !== 'PLAYING' ||
			!gameState.timerDuration ||
			gameState.timerDuration <= 0 ||
			gameState.pendingChallenge
		) {
			secondsRemaining = null;
			return;
		}

		const start = gameState.turnStartTime || Date.now();
		const duration = gameState.timerDuration;
		let hasFired = false;

		const updateCountdown = () => {
			const nowServer = Date.now() + serverClockOffset;
			const elapsed = Math.floor((nowServer - start) / 1000);
			const left = Math.max(0, duration - elapsed);
			secondsRemaining = left;

			if (left === 0 && !hasFired && currentPlayer && !isSpectator) {
				hasFired = true;
				handleTimerExpired();
			}
		};

		updateCountdown();
		const interval = setInterval(updateCountdown, 250);
		return () => clearInterval(interval);
	});

	onDestroy(() => {
		if (toastTimeout) clearTimeout(toastTimeout);
		if (draftDebounceTimer) clearTimeout(draftDebounceTimer);
		for (const t of emoteTimers.values()) clearTimeout(t);
		emoteTimers.clear();
	});

	function toggleMute() {
		isAudioMuted = !isAudioMuted;
		setMuted(isAudioMuted);
		if (typeof window !== 'undefined') {
			localStorage.setItem('scrabble_mute', isAudioMuted ? 'true' : 'false');
		}
	}

	function handleSetTimer(seconds: number) {
		if (!isHost) return;
		sendOrWarn({ type: 'SET_TIMER', seconds });
	}

	function handleSetDeadlock(enabled: boolean) {
		if (!isHost) return;
		sendOrWarn({ type: 'SET_DEADLOCK', enabled });
	}

	function handleSetChallengeMode(enabled: boolean) {
		if (!isHost) return;
		sendOrWarn({ type: 'SET_CHALLENGE_MODE', enabled });
	}

	function handleAddBot() {
		if (!isHost) return;
		sendOrWarn({ type: 'ADD_BOT' });
	}

	function handleRemoveBot() {
		if (!isHost) return;
		sendOrWarn({ type: 'REMOVE_BOT' });
	}

	function handleTimerExpired() {
		if (
			!socket ||
			gameState.status !== 'PLAYING' ||
			gameState.timerDuration <= 0 ||
			gameState.pendingChallenge ||
			isSpectator
		) {
			return;
		}
		if (lastExpiredTurnStart === gameState.turnStartTime) return;
		lastExpiredTurnStart = gameState.turnStartTime;

		handleRecallAll();
		sendSocketMessage(socket, { type: 'TIMER_EXPIRED' });
	}

	function handleSendEmote(emote: string) {
		if (isSpectator) return;
		sendOrWarn({ type: 'SEND_EMOTE', emote });
	}

	function handleOpenNameModal() {
		tempNewName = currentPlayer?.name || storedPlayerName || '';
		showNameDialog = true;
	}

	function handleSaveName() {
		const clean = tempNewName.trim().slice(0, 20);
		if (!clean) return;
		sendOrWarn({ type: 'CHANGE_NAME', name: clean });
		storedPlayerName = clean;
		if (typeof window !== 'undefined') {
			sessionStorage.setItem('scrabble_player_name', clean);
			localStorage.setItem('scrabble_player_name', clean);
		}
		showNameDialog = false;
	}

	function handleSelectRackTile(tile: ScrabbleTile | null) {
		if (!tile || selectedRackTile?.id === tile.id) {
			selectedRackTile = null;
		} else {
			selectedRackTile = tile;
		}
	}

	function handleGlobalClick(e: MouseEvent) {
		if (!selectedRackTile) return;
		const target = e.target as HTMLElement | null;
		if (!target) return;

		const isBoard = target.closest('.scrabble-board-grid');
		const isRack = target.closest('[data-rack]');
		const isButton = target.closest('button');
		const isModal = target.closest('.fixed');

		if (!isBoard && !isRack && !isButton && !isModal) {
			selectedRackTile = null;
		}
	}

	function handleWindowKeyDown(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		if (showMobileLog) showMobileLog = false;
		else if (showNameDialog) showNameDialog = false;
		else if (showPassDialog) showPassDialog = false;
		else if (showBagInfo) showBagInfo = false;
		else if (showLeaveDialog) showLeaveDialog = false;
	}

	function handlePlaceTile(row: number, col: number, droppedTile?: ScrabbleTile) {
		if (!isMyTurn) {
			playErrorSound();
			showToast(
				gameState.pendingChallenge ? 'Waiting for challenge decision.' : "It's not your turn.",
				'error'
			);
			return;
		}

		if (gameState.board[row][col].tile !== null) {
			return;
		}

		if (pendingPlacements.some((p) => p.row === row && p.col === col)) {
			return;
		}

		const tileToPlace = droppedTile || selectedRackTile;
		if (!tileToPlace) return;

		if (tileToPlace.isBlank && !tileToPlace.assignedLetter) {
			pendingBlankCoord = { row, col, tile: tileToPlace };
			showBlankDialog = true;
			return;
		}

		playTilePlaceSound();
		pendingPlacements = [...pendingPlacements, { row, col, tile: tileToPlace }];
		selectedRackTile = null;
		scheduleDraftSync();
	}

	function handleSelectBlankLetter(letter: string) {
		if (!isMyTurn || !pendingBlankCoord) {
			showBlankDialog = false;
			pendingBlankCoord = null;
			return;
		}
		const { row, col, tile } = pendingBlankCoord;
		const assignedTile: ScrabbleTile = {
			...tile,
			assignedLetter: letter.toUpperCase()
		};

		playTilePlaceSound();
		pendingPlacements = [...pendingPlacements, { row, col, tile: assignedTile }];
		showBlankDialog = false;
		pendingBlankCoord = null;
		selectedRackTile = null;
		scheduleDraftSync();
	}

	function handleCancelBlank() {
		showBlankDialog = false;
		pendingBlankCoord = null;
	}

	function handleRemovePendingTile(row: number, col: number) {
		playRecallSound();
		pendingPlacements = pendingPlacements.filter((p) => !(p.row === row && p.col === col));
		scheduleDraftSync();
	}

	function handleRecallAll() {
		if (pendingPlacements.length > 0) {
			playRecallSound();
		}
		pendingPlacements = [];
		selectedRackTile = null;
		scheduleDraftSync(true);
	}

	function applyRackOrder(newRack: ScrabbleTile[]) {
		if (!currentUserId || !gameState.players[currentUserId]) return;
		const player = gameState.players[currentUserId];
		gameState.players[currentUserId] = {
			...player,
			rack: mergeReorderedRack(player.rack, newRack)
		};
	}

	function handleReorderRack(newRack: ScrabbleTile[]) {
		applyRackOrder(newRack);
		playTilePlaceSound();
	}

	function handleShuffleRack() {
		if (!currentPlayer || availableRack.length < 2) return;
		playShuffleSound();
		applyRackOrder(shuffleRack(availableRack));
	}

	function handlePlayWord() {
		if (!isMyTurn || pendingPlacements.length === 0 || !liveWordPreview?.isValid) return;
		sendOrWarn({
			type: 'PLAY_MOVE',
			placements: pendingPlacements
		});
	}

	function handleTriggerPass() {
		if (!isMyTurn) return;
		showPassDialog = true;
	}

	function handleConfirmPass() {
		showPassDialog = false;
		handleRecallAll();
		sendOrWarn({ type: 'PASS_TURN' });
	}

	function handleConfirmSwap(tileIds: string[]) {
		if (!isMyTurn) return;
		handleRecallAll();
		playShuffleSound();
		sendOrWarn({
			type: 'SWAP_TILES',
			tileIds
		});
		showSwapDialog = false;
	}

	function handleAcceptChallenge() {
		if (!gameState.pendingChallenge) return;
		sendOrWarn({ type: 'ACCEPT_PLAY' });
	}

	function handleChallengePlay() {
		if (!gameState.pendingChallenge) return;
		sendOrWarn({ type: 'CHALLENGE_PLAY' });
	}

	function handleStartGame() {
		if (!canStartGame) return;
		sendOrWarn({ type: 'START_GAME' });
	}

	function handleRestartGame() {
		if (!isHost) return;
		sendOrWarn({ type: 'RESTART_GAME' });
	}

	async function handleCopyLink() {
		if (typeof window === 'undefined') return;
		const cleanUrl = `${window.location.origin}/game/${roomCode}`;
		try {
			await navigator.clipboard.writeText(cleanUrl);
			showToast('Invite link copied!', 'info');
		} catch {
			showToast(`Copy link: ${cleanUrl}`, 'warning');
		}
	}

	function handleLogoClick(e: MouseEvent) {
		if (gameState.status === 'PLAYING' && !isSpectator) {
			e.preventDefault();
			showLeaveDialog = true;
		}
	}

	function handleReturnToMenu() {
		showLeaveDialog = false;
		if (socket) {
			socket.close();
		}
		goto('/');
	}

	function handleConfirmLeave() {
		showLeaveDialog = false;
		if (socket && !isSpectator && gameState.status !== 'FINISHED') {
			sendSocketMessage(socket, { type: 'LEAVE_GAME' });
		}
		if (typeof window !== 'undefined') {
			clearRoomSession(roomCode);
		}
		if (socket) {
			socket.close();
		}
		goto('/');
	}
</script>

<svelte:head>
	<title>Scrabble Room {roomCode}</title>
</svelte:head>

<svelte:window onclick={handleGlobalClick} onkeydown={handleWindowKeyDown} />

<main class="min-h-screen {gameState.status !== 'LOBBY' ? 'lg:h-screen lg:overflow-hidden' : 'overflow-y-auto'} bg-slate-50 flex flex-col p-1.5 sm:p-3 md:p-4 lg:px-6 lg:py-3 transition-colors duration-200">
	<div class="max-w-6xl w-full mx-auto flex flex-col gap-1.5 sm:gap-2 md:gap-3 flex-1 min-h-0">
		<!-- Top Bar / Navigation -->
		<header class="flex items-center justify-between py-1 px-2 sm:px-3 shrink-0 bg-white/90 backdrop-blur-md rounded-2xl border border-slate-200/80 shadow-2xs">
			<div class="flex items-center gap-2 min-w-0">
				<a
					href="/"
					onclick={handleLogoClick}
					class="flex items-center gap-1.5 group cursor-pointer shrink-0 select-none"
				>
					<span class="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-gradient-to-b from-amber-50 to-amber-100/90 border border-amber-300/80 shadow-xs flex items-center justify-center font-serif font-bold text-amber-950 text-sm sm:text-base">
						S
					</span>
					<span class="font-bold text-sm sm:text-base text-slate-800 group-hover:text-slate-950 transition-colors hidden sm:inline">
						Scrabble
					</span>
				</a>
			</div>

			<div class="flex items-center gap-1 sm:gap-1.5 shrink-0">
				<!-- Online Status Dot -->
				<div
					role="status"
					aria-label={isConnected ? 'Connected to game server' : 'Connecting to game server'}
					class="flex items-center gap-1 px-2 py-1 rounded-full {isConnected ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'} text-[11px] font-medium"
				>
					<span class="w-2 h-2 rounded-full {isConnected ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500 animate-pulse'}"></span>
					<span class="hidden sm:inline">{isConnected ? 'Online' : 'Connecting'}</span>
				</div>

				<!-- Tile Bag Remaining Button -->
				{#if gameState.status === 'PLAYING'}
					<button
						type="button"
						onclick={() => (showBagInfo = true)}
						class="h-8 px-2 sm:px-2.5 rounded-xl text-xs font-semibold text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 border border-slate-200/60 transition-colors cursor-pointer flex items-center gap-1 shrink-0 shadow-2xs"
						title="View unseen tile pool"
						aria-label="View unseen tile pool, {gameState.remainingBagCount} tiles left in bag"
					>
						<span>🎒</span>
						<span class="text-[11px] font-mono font-bold">{gameState.remainingBagCount}</span>
					</button>
				{/if}

				<!-- Mobile Log Drawer Toggle -->
				{#if gameState.status === 'PLAYING'}
					<button
						type="button"
						onclick={() => (showMobileLog = !showMobileLog)}
						class="lg:hidden h-8 px-2 sm:px-2.5 rounded-xl text-xs font-semibold text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 border border-slate-200/60 transition-colors flex items-center gap-1 cursor-pointer shrink-0 shadow-2xs"
						title="Game History"
						aria-label="Open game history, {gameState.moveHistory.length} moves"
					>
						<span>📜</span>
						<span class="text-[10px] font-bold text-slate-700">
							{gameState.moveHistory.length}
						</span>
					</button>
				{/if}

				<!-- Audio Mute Toggle Button -->
				<button
					type="button"
					onclick={toggleMute}
					aria-pressed={isAudioMuted}
					aria-label={isAudioMuted ? 'Unmute sound effects' : 'Mute sound effects'}
					class="w-8 h-8 rounded-xl flex items-center justify-center text-xs text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 border border-slate-200/60 transition-colors cursor-pointer shrink-0 shadow-2xs"
					title={isAudioMuted ? 'Unmute Sound' : 'Mute Sound'}
				>
					{isAudioMuted ? '🔇' : '🔊'}
				</button>

				<!-- Leave Room Icon Button -->
				<button
					type="button"
					onclick={() => (showLeaveDialog = true)}
					class="w-8 h-8 rounded-xl flex items-center justify-center text-slate-500 hover:text-red-600 hover:bg-red-50 border border-slate-200/60 transition-colors cursor-pointer shrink-0 shadow-2xs"
					title="Leave Match"
					aria-label="Leave Match"
				>
					<svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
						<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
						<polyline points="16 17 21 12 16 7" />
						<line x1="21" y1="12" x2="9" y2="12" />
					</svg>
				</button>
			</div>
		</header>

		<!-- Floating Glassmorphic Toast Notifications -->
		{#if activeToast}
			<div
				role="status"
				aria-live="polite"
				class="fixed top-5 left-1/2 -translate-x-1/2 z-50 w-auto max-w-[92%] sm:max-w-md px-4 py-2.5 rounded-2xl shadow-2xl backdrop-blur-md flex items-center justify-between gap-3 animate-in fade-in slide-in-from-top-3 duration-200 pointer-events-auto border transition-all {activeToast.type ===
				'success'
					? 'bg-emerald-950/85 text-emerald-100 border-emerald-500/30'
					: activeToast.type === 'error'
						? 'bg-rose-950/85 text-rose-100 border-rose-500/30'
						: activeToast.type === 'warning'
							? 'bg-amber-950/85 text-amber-100 border-amber-500/30'
							: 'bg-slate-900/85 text-slate-100 border-slate-700/50'}"
			>
				<span class="text-xs sm:text-sm font-medium leading-tight">
					{activeToast.message}
				</span>
				<button
					type="button"
					aria-label="Dismiss notification"
					onclick={() => (activeToast = null)}
					class="opacity-70 hover:opacity-100 font-bold text-xs p-0.5 cursor-pointer"
				>
					✕
				</button>
			</div>
		{/if}

		<!-- INITIAL SYNC LOADING STATE (prevents Lobby flash on rejoin) -->
		{#if !hasInitialSync}
			<div class="flex-1 flex items-center justify-center p-6">
				<Card class="w-full max-w-sm p-8 text-center flex flex-col items-center gap-3 shadow-md border-slate-200">
					<div class="w-10 h-10 rounded-xl bg-amber-100 border border-amber-300 flex items-center justify-center font-serif font-bold text-amber-950 text-lg animate-pulse">
						S
					</div>
					<p class="text-sm font-semibold text-slate-800">Joining Room {roomCode}...</p>
					<p class="text-xs text-slate-500">Syncing board and room state</p>
				</Card>
			</div>

		<!-- LOBBY SCREEN -->
		{:else if gameState.status === 'LOBBY'}
			<div class="flex-1 flex items-center justify-center py-4 px-2 sm:p-4 md:p-6 w-full overflow-y-auto my-auto">
				<Card class="w-full max-w-md md:max-w-lg flex flex-col gap-3.5 sm:gap-4 md:gap-5 text-center shadow-lg border-slate-200 p-4 sm:p-6 md:p-8">
					<div>
						<Badge variant="indigo" class="mb-1.5">MATCH LOBBY</Badge>
						<h2 class="text-xl sm:text-2xl md:text-3xl font-extrabold text-slate-900">Room {roomCode}</h2>
						<p class="text-xs md:text-sm text-slate-500 mt-1">Share the code or invite link with your opponent</p>
					</div>

					<!-- Room Code & Copy Link -->
					<div class="flex items-center justify-center gap-2 p-3.5 bg-slate-50 rounded-xl border border-slate-200">
						<span class="text-xl md:text-2xl font-mono font-bold tracking-widest text-slate-800 select-all">{roomCode}</span>
						<Button variant="outline" size="sm" onclick={handleCopyLink} class="md:h-9 md:px-4">
							Copy Link
						</Button>
					</div>

					<!-- Turn Timer Setting -->
					<div class="flex flex-col gap-1.5 text-left p-3 rounded-xl bg-slate-50 border border-slate-200">
						<div class="flex items-center justify-between">
							<span class="text-xs font-semibold text-slate-700">Turn Timer</span>
							<span class="text-xs font-bold text-slate-900">
								{gameState.timerDuration === 0 ? 'Unlimited' : `${gameState.timerDuration}s / turn`}
							</span>
						</div>
						{#if isHost}
							<div class="grid grid-cols-5 gap-1 pt-1">
								{#each [0, 60, 90, 120, 180] as sec (sec)}
									<button
										type="button"
										onclick={() => handleSetTimer(sec)}
										class="py-1 text-[11px] font-semibold rounded-md border transition-all cursor-pointer {gameState.timerDuration === sec
											? 'bg-slate-900 text-white border-slate-900'
											: 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'}"
									>
										{sec === 0 ? 'Off' : `${sec}s`}
									</button>
								{/each}
							</div>
						{/if}
					</div>

					<!-- Deadlock / Stalemate Setting -->
					<div class="flex flex-col gap-1.5 text-left p-3 rounded-xl bg-slate-50 border border-slate-200">
						<div class="flex items-center justify-between">
							<span class="text-xs font-semibold text-slate-700">Deadlock Rule (Stalemate)</span>
							<span class="text-xs font-bold {gameState.allowDeadlock ? 'text-emerald-700' : 'text-slate-600'}">
								{gameState.allowDeadlock ? 'Enabled' : 'Disabled'}
							</span>
						</div>
						{#if isHost}
							<div class="grid grid-cols-2 gap-1.5 pt-0.5">
								<button
									type="button"
									onclick={() => handleSetDeadlock(false)}
									class="py-1 text-[11px] font-semibold rounded-md border transition-all cursor-pointer {!gameState.allowDeadlock
										? 'bg-slate-900 text-white border-slate-900'
										: 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'}"
								>
									Disabled (Casual)
								</button>
								<button
									type="button"
									onclick={() => handleSetDeadlock(true)}
									class="py-1 text-[11px] font-semibold rounded-md border transition-all cursor-pointer {gameState.allowDeadlock
										? 'bg-slate-900 text-white border-slate-900'
										: 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'}"
								>
									Enabled (Tournament)
								</button>
							</div>
						{/if}
						<p class="text-[10px] text-slate-500 leading-relaxed pt-1.5 border-t border-slate-200/60 mt-0.5">
							{#if gameState.allowDeadlock}
								<strong class="text-slate-700 font-semibold">Note:</strong> When Enabled, the match ends automatically after each player passes 3 consecutive turns (board deadlock), with the highest scoring player declared winner.
							{:else}
								<strong class="text-slate-700 font-semibold">Note:</strong> When Disabled, the game will never end prematurely and continues until the tile bag is empty or a player resigns.
							{/if}
						</p>
					</div>

					<!-- Challenge Mode Setting -->
					<div class="flex flex-col gap-1.5 text-left p-3 rounded-xl bg-slate-50 border border-slate-200">
						<div class="flex items-center justify-between">
							<span class="text-xs font-semibold text-slate-700">Word Validation</span>
							<span class="text-xs font-bold {gameState.challengeMode ? 'text-amber-700' : 'text-blue-700'}">
								{gameState.challengeMode ? 'Manual Challenge' : 'Automatic (Instant)'}
							</span>
						</div>
						{#if isHost}
							<div class="grid grid-cols-2 gap-1.5 pt-0.5">
								<button
									type="button"
									onclick={() => handleSetChallengeMode(false)}
									class="py-1 text-[11px] font-semibold rounded-md border transition-all cursor-pointer {!gameState.challengeMode
										? 'bg-slate-900 text-white border-slate-900'
										: 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'}"
								>
									Automatic
								</button>
								<button
									type="button"
									onclick={() => handleSetChallengeMode(true)}
									class="py-1 text-[11px] font-semibold rounded-md border transition-all cursor-pointer {gameState.challengeMode
										? 'bg-slate-900 text-white border-slate-900'
										: 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'}"
								>
									Challenge Mode
								</button>
							</div>
						{/if}
						<p class="text-[10px] text-slate-500 leading-relaxed pt-1.5 border-t border-slate-200/60 mt-0.5">
							{#if gameState.challengeMode}
								<strong class="text-slate-700 font-semibold">Challenge:</strong> Words are placed on the board without auto-checking. Opponent has 30s to Accept or Challenge (-5 pts penalty if valid).
							{:else}
								<strong class="text-slate-700 font-semibold">Automatic:</strong> Words are verified immediately against Collins CSW24. Invalid words pass turn automatically (1-strike rule).
							{/if}
						</p>
					</div>

					<!-- Players in Lobby -->
					<div class="flex flex-col gap-2">
						<span class="text-xs font-bold uppercase tracking-wider text-slate-500 text-left">
							Players ({gameState.playerOrder.length}/2)
						</span>

						<div class="grid grid-cols-2 gap-2 md:gap-3">
							{#each [0, 1] as index (index)}
								{@const pid = gameState.playerOrder[index]}
								{@const player = pid ? gameState.players[pid] : null}
								<div class="p-3 md:p-3.5 rounded-xl border flex flex-col items-center justify-center min-h-[70px] md:min-h-[84px] relative {player ? 'bg-white border-slate-300 shadow-2xs' : 'bg-slate-50 border-dashed border-slate-200'}">
									{#if player}
										<span class="font-bold text-xs sm:text-sm md:text-base text-slate-900 truncate w-full text-center">
											{player.name} {player.id === currentUserId ? '(You)' : ''}
										</span>
										<div class="flex items-center gap-1.5 mt-0.5">
											{#if player.isHost}
												<span class="text-[9px] md:text-[10px] text-amber-700 font-bold uppercase">Host</span>
											{/if}
											{#if player.id === currentUserId}
												<button
													type="button"
													onclick={handleOpenNameModal}
													class="text-[9px] text-blue-600 hover:text-blue-800 font-semibold underline cursor-pointer"
												>
													Edit Name
												</button>
											{/if}
											{#if player.isBot && isHost}
												<button
													type="button"
													onclick={handleRemoveBot}
													class="text-[9px] text-rose-600 hover:text-rose-800 font-semibold underline cursor-pointer"
												>
													Remove Bot
												</button>
											{/if}
										</div>
									{:else}
										{#if index === 1 && isHost}
											<button
												type="button"
												onclick={handleAddBot}
												class="px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-800 text-xs font-semibold flex items-center gap-1 transition-all cursor-pointer shadow-2xs"
											>
												<span>🤖</span>
												<span>Add AI Bot</span>
											</button>
										{:else}
											<span class="text-xs md:text-sm text-slate-500 italic">Waiting...</span>
										{/if}
									{/if}
								</div>
							{/each}
						</div>
					</div>

					<!-- Host Start Action -->
					<div class="pt-2">
						{#if isSpectator}
							<div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs md:text-sm text-slate-600 font-medium">
								Room is full — watching as Spectator.
							</div>
						{:else if isHost}
							<Button
								variant="default"
								size="lg"
								onclick={handleStartGame}
								disabled={!canStartGame}
								class="w-full bg-slate-900 hover:bg-slate-800 disabled:opacity-40 md:h-12 md:text-base"
							>
								{gameState.playerOrder.length < 2 ? 'Waiting for Player 2...' : 'Start Game'}
							</Button>
						{:else}
							<div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs md:text-sm text-slate-600 font-medium">
								Waiting for host to start the match...
							</div>
						{/if}
					</div>
				</Card>
			</div>

		<!-- GAME PLAYING / FINISHED SCREEN -->
		{:else}
			<div class="flex flex-col lg:grid lg:grid-cols-12 gap-2 sm:gap-3 md:gap-4 lg:gap-5 items-center lg:items-stretch flex-1 min-h-0">
				<!-- Mobile & Tablet Portrait ScoreBoard -->
				<div class="w-full max-w-full lg:hidden">
					<ScoreBoard
						gameCode={roomCode}
						players={gameState.players}
						playerOrder={gameState.playerOrder}
						turnPlayerId={gameState.turnPlayerId}
						remainingBagCount={gameState.remainingBagCount}
						{currentUserId}
						status={gameState.status}
						winnerId={gameState.winnerId}
						{secondsRemaining}
						isChallengePaused={Boolean(gameState.pendingChallenge)}
						{isSpectator}
						{activeEmotes}
						onCopyCode={handleCopyLink}
						onSendEmote={handleSendEmote}
						onOpenResults={() => (showGameOverModal = true)}
					/>
				</div>

				<!-- Board & Rack Column -->
				<div class="lg:col-span-8 flex flex-col items-center justify-between w-full h-auto lg:h-full min-h-0 bg-transparent lg:bg-white border-0 lg:border lg:border-slate-200/90 rounded-none lg:rounded-2xl p-0 lg:p-4 shadow-none lg:shadow-2xs gap-1.5 sm:gap-2.5">
					<!-- Scrabble 15x15 Board Wrapper -->
					<div class="w-full flex items-center justify-center lg:flex-1 lg:min-h-0 lg:min-w-0">
						<Board
							board={gameState.board}
							{pendingPlacements}
							draftPlacements={gameState.draftPlacements || []}
							lastMoveCoords={gameState.lastMoveCoords || []}
							{isMyTurn}
							{dragTargetCell}
							onPlaceTile={handlePlaceTile}
							onRemovePendingTile={handleRemovePendingTile}
						/>
					</div>

					<!-- Rack & Action Controls (hidden for spectators) -->
					<div class="w-full shrink-0 pt-1 sm:pt-1.5">
						{#if isSpectator}
							<div class="w-full max-w-[500px] mx-auto px-4 py-3 rounded-xl bg-slate-100 border border-slate-200 text-center text-xs font-semibold text-slate-600">
								👁️ Spectator Mode — Watching live match
							</div>
						{:else}
							<Rack
								rack={availableRack}
								selectedTileId={selectedRackTile?.id}
								isTurn={isMyTurn}
								hasPending={pendingPlacements.length > 0}
								canSwap={gameState.remainingBagCount >= 7}
								{liveWordPreview}
								onSelectTile={handleSelectRackTile}
								onShuffle={handleShuffleRack}
								onRecall={handleRecallAll}
								onOpenSwap={() => (showSwapDialog = true)}
								onPass={handleTriggerPass}
								onPlay={handlePlayWord}
								onReorderRack={handleReorderRack}
								onDropTileOnBoard={handlePlaceTile}
								onDragHoverCell={(cell) => (dragTargetCell = cell)}
							/>
						{/if}
					</div>
				</div>

				<!-- Desktop Side Panel: ScoreBoard + Game Log (4 cols) -->
				<div class="hidden lg:flex lg:col-span-4 flex-col gap-3 h-full min-h-0">
					<ScoreBoard
						gameCode={roomCode}
						players={gameState.players}
						playerOrder={gameState.playerOrder}
						turnPlayerId={gameState.turnPlayerId}
						remainingBagCount={gameState.remainingBagCount}
						{currentUserId}
						status={gameState.status}
						winnerId={gameState.winnerId}
						{secondsRemaining}
						isChallengePaused={Boolean(gameState.pendingChallenge)}
						{isSpectator}
						{activeEmotes}
						onCopyCode={handleCopyLink}
						onSendEmote={handleSendEmote}
						onOpenResults={() => (showGameOverModal = true)}
					/>

					<div class="flex-1 min-h-0 overflow-hidden">
						<GameLog history={gameState.moveHistory} />
					</div>
				</div>
			</div>
		{/if}
	</div>

	<!-- Mobile & Tablet Log Bottom Sheet -->
	{#if showMobileLog}
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 md:p-6 lg:hidden"
			onclick={() => (showMobileLog = false)}
		>
			<div
				role="dialog"
				tabindex="-1"
				aria-modal="true"
				aria-labelledby="mobile-log-title"
				class="bg-white rounded-t-2xl sm:rounded-2xl max-w-md md:max-w-lg w-full p-4 md:p-6 max-h-[75vh] flex flex-col gap-3 shadow-2xl animate-in slide-in-from-bottom duration-200"
				onclick={(e) => e.stopPropagation()}
			>
				<div class="flex items-center justify-between pb-2 border-b border-slate-100">
					<h3 id="mobile-log-title" class="font-bold text-sm md:text-base text-slate-800">Game History</h3>
					<button
						type="button"
						onclick={() => (showMobileLog = false)}
						class="text-xs md:text-sm font-semibold text-slate-600 hover:text-slate-900 p-1 cursor-pointer"
					>
						Done
					</button>
				</div>
				<div class="flex-1 overflow-y-auto min-h-[220px] md:min-h-[280px]">
					<GameLog history={gameState.moveHistory} />
				</div>
			</div>
		</div>
	{/if}

	<!-- Change Player Name Dialog -->
	{#if showNameDialog}
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
			onclick={() => (showNameDialog = false)}
		>
			<div
				role="dialog"
				tabindex="-1"
				aria-modal="true"
				aria-labelledby="name-dialog-title"
				class="bg-white rounded-2xl p-6 max-w-sm w-full shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95"
				onclick={(e) => e.stopPropagation()}
			>
				<form
					onsubmit={(e) => {
						e.preventDefault();
						handleSaveName();
					}}
					class="flex flex-col gap-4"
				>
					<div>
						<h3 id="name-dialog-title" class="text-lg font-bold text-slate-900">Change Player Name</h3>
						<p class="text-xs text-slate-500 mt-1">Enter your new display name for this match.</p>
					</div>

					<div class="flex flex-col gap-1.5">
						<label for="newName" class="text-xs font-semibold uppercase tracking-wider text-slate-600">New Name</label>
						<Input
							id="newName"
							bind:value={tempNewName}
							placeholder="Enter your name..."
							maxlength={20}
						/>
					</div>

					<div class="flex items-center justify-end gap-2 pt-2">
						<Button variant="outline" size="sm" onclick={() => (showNameDialog = false)}>
							Cancel
						</Button>
						<Button type="submit" variant="default" size="sm" disabled={!tempNewName.trim()}>
							Save Name
						</Button>
					</div>
				</form>
			</div>
		</div>
	{/if}

	<!-- Custom Pass Turn Confirmation Dialog -->
	{#if showPassDialog}
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
			onclick={() => (showPassDialog = false)}
		>
			<div
				role="dialog"
				tabindex="-1"
				aria-modal="true"
				aria-labelledby="pass-dialog-title"
				class="bg-white rounded-2xl p-6 max-w-sm w-full shadow-2xl border border-slate-200 flex flex-col gap-4 text-center animate-in fade-in zoom-in-95"
				onclick={(e) => e.stopPropagation()}
			>
				<div>
					<h3 id="pass-dialog-title" class="text-lg font-bold text-slate-900">Pass Turn?</h3>
					<p class="text-xs text-slate-500 mt-1">Are you sure you want to pass your turn? You will score 0 points this turn.</p>
				</div>

				<div class="flex items-center justify-center gap-2 pt-2">
					<Button variant="outline" size="sm" onclick={() => (showPassDialog = false)} class="flex-1">
						Cancel
					</Button>
					<Button variant="amber" size="sm" onclick={handleConfirmPass} class="flex-1">
						Confirm Pass
					</Button>
				</div>
			</div>
		</div>
	{/if}

	<!-- Tile Distribution & Exact Remaining Pool Dialog -->
	{#if showBagInfo}
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
			onclick={() => (showBagInfo = false)}
		>
			<div
				role="dialog"
				tabindex="-1"
				aria-modal="true"
				aria-labelledby="bag-dialog-title"
				class="bg-white rounded-2xl p-4 sm:p-6 max-w-lg w-full shadow-2xl border border-slate-200 flex flex-col gap-3.5 max-h-[85vh] overflow-y-auto animate-in fade-in zoom-in-95"
				onclick={(e) => e.stopPropagation()}
			>
				<div class="flex items-center justify-between pb-2 border-b border-slate-100">
					<div>
						<h3 id="bag-dialog-title" class="font-bold text-sm md:text-base text-slate-900">Unseen Tile Pool</h3>
						<p class="text-[11px] text-slate-500 mt-0.5">
							{unseenTotalCount} unseen tiles ({gameState.remainingBagCount} in bag + {opponentRackCount} on opponent's rack)
						</p>
					</div>
					<button
						type="button"
						aria-label="Close unseen tile pool"
						onclick={() => (showBagInfo = false)}
						class="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center text-xs font-bold cursor-pointer"
					>
						✕
					</button>
				</div>

				<div class="grid grid-cols-4 sm:grid-cols-7 gap-1.5 py-1 text-center">
					{#each Object.entries(LETTER_DISTRIBUTION) as [letter, totalCount] (letter)}
						{@const val = LETTER_VALUES[letter] || 0}
						{@const remaining = remainingTileCounts[letter] ?? 0}
						{@const isDepleted = remaining === 0}
						<div class="p-2 rounded-xl border flex flex-col items-center justify-between transition-all {isDepleted
							? 'bg-slate-50 border-slate-200/60 opacity-40'
							: 'bg-gradient-to-b from-amber-50 to-amber-100/70 border-amber-300 shadow-2xs'}">
							<div class="flex items-center justify-between w-full text-[10px] text-slate-500 font-medium">
								<span>{val}pt</span>
								<span class="text-[9px] font-bold {isDepleted ? 'text-slate-500' : 'text-amber-800'}">{remaining}/{totalCount}</span>
							</div>
							<span class="font-bold text-base sm:text-lg {isDepleted ? 'text-slate-500 line-through' : 'text-amber-950'} font-serif my-0.5">
								{letter === '_' ? '★' : letter}
							</span>
							<span class="text-[9px] font-semibold {isDepleted ? 'text-slate-500' : 'text-amber-800'}">
								{isDepleted ? 'Out' : `${remaining} left`}
							</span>
						</div>
					{/each}
				</div>

				<div class="flex justify-end pt-1">
					<Button variant="default" size="sm" onclick={() => (showBagInfo = false)}>Close</Button>
				</div>
			</div>
		</div>
	{/if}

	<!-- Leave Game Confirmation Dialog -->
	{#if showLeaveDialog}
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
			onclick={() => (showLeaveDialog = false)}
		>
			<div
				role="dialog"
				tabindex="-1"
				aria-modal="true"
				aria-labelledby="leave-dialog-title"
				class="bg-white rounded-2xl p-6 max-w-sm w-full shadow-2xl border border-slate-200 flex flex-col gap-4 text-center animate-in fade-in zoom-in-95"
				onclick={(e) => e.stopPropagation()}
			>
				{#if gameState.status === 'PLAYING' && !isSpectator}
					<div>
						<h3 id="leave-dialog-title" class="text-lg font-bold text-slate-900">Leave Match?</h3>
						<p class="text-xs text-slate-500 mt-1">
							Go back to the menu to rejoin later with code <span class="font-mono font-bold text-slate-700">{roomCode}</span>, or forfeit to end the match now.
						</p>
					</div>

					<div class="flex flex-col gap-2 pt-1">
						<Button variant="default" size="sm" onclick={handleReturnToMenu} class="w-full">
							Back to Menu
						</Button>
						<div class="flex items-center justify-center gap-2">
							<Button variant="outline" size="sm" onclick={() => (showLeaveDialog = false)} class="flex-1">
								Cancel
							</Button>
							<Button variant="destructive" size="sm" onclick={handleConfirmLeave} class="flex-1">
								Forfeit Match
							</Button>
						</div>
					</div>
				{:else}
					<div>
						<h3 id="leave-dialog-title" class="text-lg font-bold text-slate-900">Leave Room?</h3>
						<p class="text-xs text-slate-500 mt-1">Are you sure you want to leave this game session and return to the main menu?</p>
					</div>

					<div class="flex items-center justify-center gap-2 pt-2">
						<Button variant="outline" size="sm" onclick={() => (showLeaveDialog = false)} class="flex-1">
							Cancel
						</Button>
						<Button variant="destructive" size="sm" onclick={handleConfirmLeave} class="flex-1">
							Leave Room
						</Button>
					</div>
				{/if}
			</div>
		</div>
	{/if}

	<!-- Modals -->
	<BlankDialog
		isOpen={showBlankDialog}
		onSelect={handleSelectBlankLetter}
		onCancel={handleCancelBlank}
	/>

	<SwapDialog
		isOpen={showSwapDialog}
		rack={currentPlayer?.rack || []}
		onConfirm={handleConfirmSwap}
		onCancel={() => (showSwapDialog = false)}
	/>

	<GameOverModal
		isOpen={showGameOverModal}
		{gameState}
		{currentUserId}
		onClose={() => (showGameOverModal = false)}
		onRestart={handleRestartGame}
	/>

	<ChallengeDialog
		isOpen={Boolean(gameState.pendingChallenge)}
		pendingChallenge={gameState.pendingChallenge || null}
		isChallenger={Boolean(gameState.pendingChallenge && gameState.pendingChallenge.challengerId === currentUserId)}
		{serverClockOffset}
		onAccept={handleAcceptChallenge}
		onChallenge={handleChallengePlay}
	/>
</main>
