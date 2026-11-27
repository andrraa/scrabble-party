import type * as Party from 'partykit/server';
import type {
	GameState,
	Player,
	ClientMessage,
	ServerMessage,
	PlacedTileMove,
	ScrabbleTile
} from '../src/lib/types';
import {
	createEmptyBoard,
	createFreshTileBag,
	RACK_CAPACITY,
	BOARD_SIZE,
	getCellMultiplier
} from '../src/lib/engine/board-constants';
import { validateAndScoreMove, checkWordsInDictionary } from '../src/lib/engine/validator';
import { getDictionary, getWordsByLength } from './dictionary-loader';
import { findBestBotMove } from '../src/lib/engine/bot';

const CHALLENGE_TIMEOUT_MS = 30_000;
const MAX_HISTORY_ITEMS = 150;
const EMOTE_COOLDOWN_MS = 800;

export default class ScrabbleServer implements Party.Server {
	party: Party.Party;
	state: GameState;
	connPlayerMap: Map<string, string> = new Map();
	playerTokens: Record<string, string> = {};
	botTimeout: ReturnType<typeof setTimeout> | null = null;
	turnTimeout: ReturnType<typeof setTimeout> | null = null;
	challengeTimeout: ReturnType<typeof setTimeout> | null = null;
	lastEmoteAt: Map<string, number> = new Map();
	onStateChange?: () => void;

	constructor(party: Party.Party) {
		this.party = party;
		this.state = this.getInitialState();
	}

	private getDict(): Set<string> {
		return getDictionary();
	}

	private generateId(prefix: string): string {
		if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
			return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
		}
		return `${prefix}_${Math.random().toString(36).slice(2, 14)}`;
	}

	private isHostPlayer(playerId: string): boolean {
		return Boolean(playerId && (this.state.players[playerId]?.isHost || this.state.playerOrder[0] === playerId));
	}

	private pushHistory(item: GameState['moveHistory'][number]) {
		this.state.moveHistory.unshift(item);
		if (this.state.moveHistory.length > MAX_HISTORY_ITEMS) {
			this.state.moveHistory.length = MAX_HISTORY_ITEMS;
		}
	}

	getInitialState(): GameState {
		return {
			code: this.party.id.toUpperCase(),
			status: 'LOBBY',
			board: createEmptyBoard(),
			tileBag: createFreshTileBag(),
			remainingBagCount: 100,
			players: {},
			playerOrder: [],
			turnPlayerId: '',
			consecutivePasses: 0,
			moveHistory: [],
			winnerId: null,
			lastMoveTime: Date.now(),
			timerDuration: 90, // default 90s, or 0 for off
			allowDeadlock: true, // default true (Tournament Stalemate)
			challengeMode: false, // default false (Automatic mode), true = Challenge mode
			draftPlacements: [], // live realtime preview of opponent drafting
			lastMoveCoords: [],
			turnStartTime: Date.now(),
			pendingChallenge: null
		};
	}

	destroy() {
		this.clearTurnTimer();
		this.clearBotTimer();
		this.clearChallengeTimer();
	}

	onClose(conn: Party.Connection) {
		const playerId = (conn.state?.playerId as string) || this.connPlayerMap.get(conn.id);
		this.connPlayerMap.delete(conn.id);

		if (playerId && this.state.players[playerId]) {
			const isStillConnected = [...this.connPlayerMap.values()].some((pid) => pid === playerId);
			if (!isStillConnected && this.state.players[playerId].isConnected) {
				this.state.players[playerId].isConnected = false;

				if (this.state.status === 'PLAYING') {
					for (const c of this.party.getConnections()) {
						if (c.id !== conn.id) {
							this.sendNotification(
								c,
								`⚠️ ${this.state.players[playerId].name} disconnected`,
								'warning'
							);
						}
					}
				}

				this.broadcastState();
			}
		}
	}

	onMessage(message: string, sender: Party.Connection) {
		try {
			const data = JSON.parse(message) as ClientMessage;
			if (!data || typeof data.type !== 'string') {
				this.sendError(sender, 'Invalid message format');
				return;
			}
			this.handleClientMessage(data, sender);
		} catch (err: any) {
			this.sendError(sender, err?.message || 'Invalid format');
		}
	}

	handleClientMessage(msg: ClientMessage, conn: Party.Connection) {
		if (msg.type === 'JOIN') {
			this.handleJoin(msg.name, msg.playerId, msg.reconnectToken, conn);
			return;
		}

		// Never fall back to client-supplied msg.playerId for authenticated actions.
		const senderId = (conn.state?.playerId as string) || this.connPlayerMap.get(conn.id) || '';
		if (!senderId) {
			this.sendError(conn, 'Not authenticated in room.');
			return;
		}

		switch (msg.type) {
			case 'CHANGE_NAME':
				this.handleNameChange(msg.name, senderId, conn);
				break;
			case 'ADD_BOT':
				this.handleAddBot(senderId, conn);
				break;
			case 'REMOVE_BOT':
				this.handleRemoveBot(senderId, conn);
				break;
			case 'SET_TIMER':
				this.handleSetTimer(msg.seconds, senderId, conn);
				break;
			case 'SET_DEADLOCK':
				this.handleSetDeadlock(msg.enabled, senderId, conn);
				break;
			case 'SET_CHALLENGE_MODE':
				this.handleSetChallengeMode(msg.enabled, senderId, conn);
				break;
			case 'START_GAME':
				this.handleStartGame(senderId, conn);
				break;
			case 'DRAFT_MOVE':
				this.handleDraftMove(msg.placements, senderId, conn);
				break;
			case 'CHALLENGE_PLAY':
				this.handleChallengePlay(senderId, conn);
				break;
			case 'ACCEPT_PLAY':
				this.handleAcceptPlay(senderId, conn);
				break;
			case 'PLAY_MOVE':
				this.handlePlayMove(msg.placements, senderId, conn);
				break;
			case 'PASS_TURN':
				this.handlePassTurn(senderId, conn);
				break;
			case 'SWAP_TILES':
				this.handleSwapTiles(msg.tileIds, senderId, conn);
				break;
			case 'SEND_EMOTE':
				this.handleSendEmote(msg.emote, senderId, conn);
				break;
			case 'LEAVE_GAME':
				this.handleLeaveGame(senderId, conn);
				break;
			case 'TIMER_EXPIRED':
				this.handleTimerExpired(senderId, conn);
				break;
			case 'RESTART_GAME':
				this.handleRestartGame(senderId, conn);
				break;
		}
	}

	handleJoin(
		name: string,
		requestedPlayerId: string | undefined,
		reconnectToken: string | undefined,
		conn: Party.Connection
	) {
		let cleanName = (typeof name === 'string' ? name : 'Player').trim().slice(0, 20) || 'Player';

		// 1. Reconnect existing human player ONLY with matching secret reconnectToken
		if (
			requestedPlayerId &&
			requestedPlayerId !== 'bot_ai' &&
			this.state.players[requestedPlayerId] &&
			reconnectToken &&
			this.playerTokens[requestedPlayerId] === reconnectToken
		) {
			const existing = this.state.players[requestedPlayerId];
			const wasConnected = existing.isConnected;
			existing.isConnected = true;

			if (this.state.status === 'LOBBY' && typeof name === 'string' && name.trim()) {
				const otherPlayers = Object.values(this.state.players).filter((p) => p.id !== requestedPlayerId);
				let nextName = cleanName;
				if (otherPlayers.some((p) => p.name.toLowerCase() === nextName.toLowerCase())) {
					nextName = `${nextName} 2`.slice(0, 20);
				}
				existing.name = nextName;
			}

			conn.setState({ playerId: requestedPlayerId });
			this.connPlayerMap.set(conn.id, requestedPlayerId);

			if (!wasConnected && this.state.status === 'PLAYING') {
				for (const c of this.party.getConnections()) {
					if (c.id !== conn.id) {
						this.sendNotification(c, `✅ ${existing.name} reconnected`, 'success');
					}
				}
			}

			this.broadcastState();
			return;
		}

		// 2. Join as new Player 1 (Host) or Player 2 if a seat is open
		const currentCount = this.state.playerOrder.length;
		if (currentCount < 2) {
			const playerId = this.generateId('p');
			const token = this.generateId('tok');
			const isHost = currentCount === 0;

			const existingPlayers = Object.values(this.state.players);
			if (existingPlayers.some((p) => p.name.toLowerCase() === cleanName.toLowerCase())) {
				cleanName = `${cleanName} 2`.slice(0, 20);
			}

			const newPlayer: Player = {
				id: playerId,
				name: cleanName,
				rack: this.state.status === 'PLAYING' ? this.drawTiles(RACK_CAPACITY) : [],
				score: 0,
				isHost,
				isConnected: true,
				consecutivePasses: 0
			};

			this.playerTokens[playerId] = token;
			this.state.players[playerId] = newPlayer;
			this.state.playerOrder.push(playerId);
			conn.setState({ playerId });
			this.connPlayerMap.set(conn.id, playerId);

			for (const c of this.party.getConnections()) {
				if (c.id !== conn.id) {
					this.sendNotification(c, `👋 ${cleanName} joined`, 'info');
				}
			}

			this.broadcastState();
		} else {
			// 3. Spectator mode (room already full)
			const existingSpecId = (conn.state?.playerId as string) || this.connPlayerMap.get(conn.id);
			const spectatorId = existingSpecId?.startsWith('spec_') ? existingSpecId : this.generateId('spec');
			conn.setState({ playerId: spectatorId });
			this.connPlayerMap.set(conn.id, spectatorId);
			this.syncSender(conn, spectatorId);
			this.sendNotification(conn, 'Joined as Spectator', 'info');
		}
	}

	handleAddBot(senderId: string, conn: Party.Connection) {
		if (!this.isHostPlayer(senderId) || this.state.status !== 'LOBBY') return;
		if (this.state.playerOrder.length >= 2 || this.state.players['bot_ai']) return;

		const botId = 'bot_ai';
		const botPlayer: Player = {
			id: botId,
			name: 'ScrabbleBot 🤖',
			rack: [],
			score: 0,
			isHost: false,
			isConnected: true,
			isBot: true,
			consecutivePasses: 0
		};

		this.state.players[botId] = botPlayer;
		this.state.playerOrder.push(botId);
		this.state.allowDeadlock = true; // Automatically enable tournament mode when playing vs bot

		for (const c of this.party.getConnections()) {
			this.sendNotification(c, '🤖 ScrabbleBot joined (Tournament Mode on)', 'info');
		}

		this.broadcastState();
	}

	handleRemoveBot(senderId: string, _conn: Party.Connection) {
		if (!this.isHostPlayer(senderId) || this.state.status !== 'LOBBY') return;
		if (!this.state.players['bot_ai']) return;

		delete this.state.players['bot_ai'];
		this.state.playerOrder = this.state.playerOrder.filter((pid) => pid !== 'bot_ai');

		for (const c of this.party.getConnections()) {
			this.sendNotification(c, '🤖 ScrabbleBot removed from lobby', 'info');
		}

		this.broadcastState();
	}

	handleNameChange(name: string, senderId: string, _conn: Party.Connection) {
		if (this.state.status !== 'LOBBY') return;
		let cleanName = (typeof name === 'string' ? name : 'Player').trim().slice(0, 20);
		if (!cleanName || !this.state.players[senderId]) return;

		const otherPlayers = Object.values(this.state.players).filter((p) => p.id !== senderId);
		if (otherPlayers.some((p) => p.name.toLowerCase() === cleanName.toLowerCase())) {
			cleanName = `${cleanName} 2`.slice(0, 20);
		}

		const oldName = this.state.players[senderId].name;
		this.state.players[senderId].name = cleanName;

		for (const c of this.party.getConnections()) {
			this.sendNotification(c, `✏️ ${oldName} is now "${cleanName}"`, 'info');
		}

		this.broadcastState();
	}

	handleDraftMove(placements: PlacedTileMove[], senderId: string, conn: Party.Connection) {
		if (
			this.state.status !== 'PLAYING' ||
			this.state.turnPlayerId !== senderId ||
			this.state.pendingChallenge
		) {
			return;
		}
		if (!Array.isArray(placements) || placements.length > RACK_CAPACITY) return;

		const sanitized: PlacedTileMove[] = [];
		for (const p of placements) {
			if (
				!p ||
				!Number.isInteger(p.row) ||
				!Number.isInteger(p.col) ||
				p.row < 0 ||
				p.row >= BOARD_SIZE ||
				p.col < 0 ||
				p.col >= BOARD_SIZE ||
				!p.tile ||
				typeof p.tile.id !== 'string' ||
				typeof p.tile.letter !== 'string'
			) {
				return;
			}
			sanitized.push({
				row: p.row,
				col: p.col,
				tile: {
					id: p.tile.id.slice(0, 32),
					letter: p.tile.letter.slice(0, 1).toUpperCase(),
					value: Number.isFinite(p.tile.value) ? Math.max(0, Math.min(10, p.tile.value)) : 0,
					isBlank: Boolean(p.tile.isBlank),
					...(p.tile.isBlank && typeof p.tile.assignedLetter === 'string'
						? { assignedLetter: p.tile.assignedLetter.slice(0, 1).toUpperCase() }
						: {})
				}
			});
		}

		this.state.draftPlacements = sanitized;

		// Send lightweight DRAFT_UPDATE ONLY to other connections (breaks feedback loop).
		const msg: ServerMessage = { type: 'DRAFT_UPDATE', placements: sanitized };
		const serialized = JSON.stringify(msg);
		for (const c of this.party.getConnections()) {
			if (c.id !== conn.id) {
				c.send(serialized);
			}
		}
	}

	handleLeaveGame(senderId: string, conn: Party.Connection) {
		const leavingPlayer = this.state.players[senderId];
		if (!leavingPlayer) return;

		this.connPlayerMap.delete(conn.id);
		delete this.playerTokens[senderId];

		if (this.state.status === 'PLAYING') {
			const otherPlayerId = this.state.playerOrder.find((pid) => pid !== senderId);

			this.state.status = 'FINISHED';
			this.state.winnerId = otherPlayerId || null;
			this.state.draftPlacements = [];
			this.state.pendingChallenge = null;
			this.state.lastMoveCoords = [];
			this.clearTurnTimer();
			this.clearBotTimer();
			this.clearChallengeTimer();

			this.pushHistory({
				id: `leave_${Date.now()}`,
				playerId: leavingPlayer.id,
				playerName: leavingPlayer.name,
				type: 'PASS',
				totalScore: 0,
				timestamp: Date.now()
			});

			for (const c of this.party.getConnections()) {
				if (c.id !== conn.id) {
					this.sendNotification(
						c,
						`🚪 ${leavingPlayer.name} left. You win by forfeit!`,
						'success'
					);
				}
			}
		} else if (this.state.status === 'LOBBY') {
			delete this.state.players[senderId];
			this.state.playerOrder = this.state.playerOrder.filter((pid) => pid !== senderId);

			// Never promote bot_ai to Host; remove bot if no human remains.
			const remainingHumanId = this.state.playerOrder.find((pid) => !this.state.players[pid]?.isBot);
			if (!remainingHumanId && this.state.players['bot_ai']) {
				delete this.state.players['bot_ai'];
				this.state.playerOrder = this.state.playerOrder.filter((pid) => pid !== 'bot_ai');
			} else if (leavingPlayer.isHost && remainingHumanId && this.state.players[remainingHumanId]) {
				this.state.players[remainingHumanId].isHost = true;
			}

			for (const c of this.party.getConnections()) {
				if (c.id !== conn.id) {
					this.sendNotification(c, `🚪 ${leavingPlayer.name} left the lobby`, 'info');
				}
			}
		}

		this.broadcastState();
	}

	handleSetTimer(seconds: number, senderId: string, _conn: Party.Connection) {
		if (!this.isHostPlayer(senderId) || this.state.status !== 'LOBBY') {
			return;
		}
		if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return;
		this.state.timerDuration = Math.max(0, Math.min(300, Math.round(seconds)));
		this.broadcastState();
	}

	handleSetDeadlock(enabled: boolean, senderId: string, _conn: Party.Connection) {
		if (!this.isHostPlayer(senderId) || this.state.status !== 'LOBBY') {
			return;
		}
		this.state.allowDeadlock = Boolean(enabled);
		this.broadcastState();
	}

	handleSetChallengeMode(enabled: boolean, senderId: string, _conn: Party.Connection) {
		if (!this.isHostPlayer(senderId) || this.state.status !== 'LOBBY') {
			return;
		}
		this.state.challengeMode = Boolean(enabled);
		this.broadcastState();
	}

	checkDeadlock(): boolean {
		if (!this.state.allowDeadlock) return false;
		if (
			this.state.playerOrder.length === 2 &&
			this.state.playerOrder.every((id) => (this.state.players[id]?.consecutivePasses || 0) >= 3)
		) {
			for (const c of this.party.getConnections()) {
				this.sendNotification(c, '🏁 Match ended due to consecutive passes (Tournament Stalemate)!', 'info');
			}
			this.finishGame(null);
			this.broadcastState();
			return true;
		}
		return false;
	}

	clearTurnTimer() {
		if (this.turnTimeout) {
			clearTimeout(this.turnTimeout);
			this.turnTimeout = null;
		}
	}

	clearBotTimer() {
		if (this.botTimeout) {
			clearTimeout(this.botTimeout);
			this.botTimeout = null;
		}
	}

	clearChallengeTimer() {
		if (this.challengeTimeout) {
			clearTimeout(this.challengeTimeout);
			this.challengeTimeout = null;
		}
	}

	resetTurnTimer() {
		this.clearTurnTimer();
		if (this.state.status !== 'PLAYING' || this.state.timerDuration <= 0 || this.state.pendingChallenge) return;

		const currentTurnId = this.state.turnPlayerId;
		const currentTurnStart = this.state.turnStartTime;

		this.turnTimeout = setTimeout(() => {
			if (
				this.state.status === 'PLAYING' &&
				!this.state.pendingChallenge &&
				this.state.turnPlayerId === currentTurnId &&
				this.state.turnStartTime === currentTurnStart
			) {
				this.handleTimerExpired('');
			}
		}, this.state.timerDuration * 1000);
	}

	handleTimerExpired(senderId: string, _conn?: Party.Connection) {
		if (this.state.status !== 'PLAYING' || this.state.timerDuration <= 0 || this.state.pendingChallenge) return;

		// Only participants or server internal call ('') may trigger expiration.
		if (senderId !== '') {
			if (!this.state.players[senderId]) return;
			const elapsed = Date.now() - this.state.turnStartTime;
			if (elapsed < this.state.timerDuration * 1000 - 800) {
				return;
			}
		}

		this.clearTurnTimer();

		const player = this.state.players[this.state.turnPlayerId];
		if (!player) return;

		player.consecutivePasses = (player.consecutivePasses || 0) + 1;
		this.state.consecutivePasses++;
		this.state.draftPlacements = [];

		this.pushHistory({
			id: `timeout_${Date.now()}`,
			playerId: player.id,
			playerName: player.name,
			type: 'PASS',
			totalScore: 0,
			timestamp: Date.now()
		});

		for (const c of this.party.getConnections()) {
			this.sendNotification(
				c,
				`⏱️ ${player.name}'s time is up! Turn passed.`,
				'warning'
			);
		}

		if (this.checkDeadlock()) {
			return;
		}

		this.switchTurn();
		this.broadcastState();
	}

	handleSendEmote(emote: string, senderId: string, _conn: Party.Connection) {
		const player = this.state.players[senderId];
		if (!player || typeof emote !== 'string') return;
		const cleanEmote = emote.trim().slice(0, 30);
		if (!cleanEmote) return;

		const now = Date.now();
		const prev = this.lastEmoteAt.get(senderId) || 0;
		if (now - prev < EMOTE_COOLDOWN_MS) return;
		this.lastEmoteAt.set(senderId, now);

		const msg: ServerMessage = {
			type: 'EMOTE_EVENT',
			playerId: player.id,
			playerName: player.name,
			emote: cleanEmote
		};
		const serialized = JSON.stringify(msg);
		for (const c of this.party.getConnections()) {
			c.send(serialized);
		}
	}

	private startNewMatch(senderId: string, conn: Party.Connection) {
		if (!this.isHostPlayer(senderId)) {
			this.sendError(conn, 'Only host can start the game.');
			return;
		}

		if (this.state.playerOrder.length < 2) {
			this.sendError(conn, 'Waiting for Player 2 to join.');
			return;
		}

		this.clearTurnTimer();
		this.clearBotTimer();
		this.clearChallengeTimer();

		const bag = createFreshTileBag();
		this.state.board = createEmptyBoard();
		this.state.tileBag = bag;
		this.state.consecutivePasses = 0;
		this.state.moveHistory = [];
		this.state.winnerId = null;
		this.state.draftPlacements = [];
		this.state.lastMoveCoords = [];
		this.state.pendingChallenge = null;
		this.state.status = 'PLAYING';

		for (const pid of this.state.playerOrder) {
			this.state.players[pid].rack = this.drawTiles(RACK_CAPACITY);
			this.state.players[pid].score = 0;
			this.state.players[pid].consecutivePasses = 0;
		}

		this.state.remainingBagCount = this.state.tileBag.length;
		this.state.turnPlayerId = this.state.playerOrder[0];
		this.state.turnStartTime = Date.now();
		this.state.lastMoveTime = Date.now();

		this.resetTurnTimer();
		this.broadcastState();
		this.triggerBotTurnIfActive();
	}

	handleStartGame(senderId: string, conn: Party.Connection) {
		if (this.state.status !== 'LOBBY') {
			this.sendError(conn, 'Game has already started.');
			return;
		}
		this.startNewMatch(senderId, conn);
	}

	handleRestartGame(senderId: string, conn: Party.Connection) {
		if (this.state.status !== 'FINISHED') {
			this.sendError(conn, 'Match is still in progress.');
			return;
		}
		this.startNewMatch(senderId, conn);
	}

	handlePlayMove(placements: PlacedTileMove[], senderId: string, conn?: Party.Connection) {
		if (this.state.status !== 'PLAYING') {
			if (conn) this.sendError(conn, 'Game is not active.');
			return;
		}

		if (this.state.pendingChallenge) {
			if (conn) this.sendError(conn, 'Must resolve the pending challenge first.');
			return;
		}

		if (this.state.turnPlayerId !== senderId) {
			if (conn) this.sendError(conn, "It's not your turn!");
			return;
		}

		const player = this.state.players[senderId];
		if (!player) return;

		if (!Array.isArray(placements) || placements.length === 0 || placements.length > RACK_CAPACITY) {
			if (conn) this.sendError(conn, 'Invalid tile placement count.');
			return;
		}

		this.state.draftPlacements = [];

		// Resolve every placement against server-authoritative rack tiles (prevents value/blank spoofing).
		const rackCopy = [...player.rack];
		const authoritativePlacements: PlacedTileMove[] = [];

		for (const p of placements) {
			if (!p || !p.tile) {
				if (conn) this.sendError(conn, 'Invalid placement payload.');
				return;
			}

			let rackIdx = -1;
			if (typeof p.tile.id === 'string') {
				rackIdx = rackCopy.findIndex((t) => t.id === p.tile.id);
			}
			if (rackIdx === -1) {
				const requestedLetter = typeof p.tile.letter === 'string' ? p.tile.letter.toUpperCase() : '';
				rackIdx = rackCopy.findIndex((t) =>
					p.tile.isBlank ? Boolean(t.isBlank) : !t.isBlank && t.letter === requestedLetter
				);
			}

			if (rackIdx === -1) {
				if (conn) this.sendError(conn, `Missing tile "${p.tile.letter}" in rack.`);
				return;
			}

			const [rackTile] = rackCopy.splice(rackIdx, 1);
			const assignedLetter = rackTile.isBlank
				? (typeof p.tile.assignedLetter === 'string' ? p.tile.assignedLetter.trim().toUpperCase().slice(0, 1) : '')
				: undefined;

			authoritativePlacements.push({
				row: p.row,
				col: p.col,
				tile: {
					id: rackTile.id,
					letter: rackTile.letter,
					value: rackTile.isBlank ? 0 : rackTile.value,
					isBlank: Boolean(rackTile.isBlank),
					...(rackTile.isBlank ? { assignedLetter } : {})
				}
			});
		}

		const isFirstMove = !this.state.board.some((row) => row.some((cell) => cell.isLocked));
		const result = validateAndScoreMove(
			this.state.board,
			authoritativePlacements,
			this.getDict(),
			isFirstMove,
			Boolean(this.state.challengeMode)
		);

		// 1-Strike Rule: invalid geometry or (in auto mode) invalid dictionary word passes turn
		if (!result.valid) {
			player.consecutivePasses = (player.consecutivePasses || 0) + 1;
			this.state.consecutivePasses++;

			this.pushHistory({
				id: `invalid_${Date.now()}`,
				playerId: player.id,
				playerName: player.name,
				type: 'PASS',
				totalScore: 0,
				timestamp: Date.now()
			});

			for (const c of this.party.getConnections()) {
				this.sendNotification(
					c,
					`❌ ${result.error || 'Invalid move'} — Turn passed!`,
					'warning'
				);
			}

			if (this.checkDeadlock()) {
				return;
			}

			this.switchTurn();
			this.broadcastState();
			return;
		}

		if (this.state.challengeMode) {
			// CHALLENGE MODE: Place tiles on board as unverified (isLocked: false) pending challenge
			for (const p of authoritativePlacements) {
				const finalLetter = p.tile.isBlank ? (p.tile.assignedLetter || 'A') : p.tile.letter;
				const placedTile: ScrabbleTile = {
					id: p.tile.id,
					letter: finalLetter,
					value: p.tile.isBlank ? 0 : p.tile.value,
					isBlank: p.tile.isBlank,
					assignedLetter: p.tile.assignedLetter
				};

				this.state.board[p.row][p.col] = {
					...this.state.board[p.row][p.col],
					tile: placedTile,
					isLocked: false
				};
			}

			player.rack = rackCopy;
			player.score += result.totalScore;

			const opponentId = this.state.playerOrder.find((pid) => pid !== senderId) || '';
			const isBotOpponent = opponentId === 'bot_ai';

			this.state.pendingChallenge = {
				playerId: player.id,
				playerName: player.name,
				challengerId: opponentId,
				placements: authoritativePlacements,
				words: result.words.map((w) => ({ word: w.word, score: w.score })),
				totalScore: result.totalScore,
				isBingo: result.isBingo,
				...(isBotOpponent ? {} : { expiresAt: Date.now() + CHALLENGE_TIMEOUT_MS })
			};

			// Pause turn timer during challenge decision window
			this.clearTurnTimer();
			this.clearChallengeTimer();

			if (isBotOpponent) {
				const { allValid } = checkWordsInDictionary(this.state.pendingChallenge.words, this.getDict());
				this.clearBotTimer();
				this.botTimeout = setTimeout(() => {
					if (!this.state.pendingChallenge || this.state.status !== 'PLAYING') return;
					if (allValid) {
						this.handleAcceptPlay('bot_ai');
					} else {
						this.handleChallengePlay('bot_ai');
					}
				}, 1200);
			} else if (opponentId) {
				this.challengeTimeout = setTimeout(() => {
					if (
						this.state.status === 'PLAYING' &&
						this.state.pendingChallenge?.challengerId === opponentId
					) {
						this.handleAcceptPlay(opponentId);
					}
				}, CHALLENGE_TIMEOUT_MS);
			}

			this.broadcastState();
		} else {
			// AUTOMATIC MODE: Lock immediately and award score.
			for (const p of authoritativePlacements) {
				const finalLetter = p.tile.isBlank ? (p.tile.assignedLetter || 'A') : p.tile.letter;
				const placedTile: ScrabbleTile = {
					id: p.tile.id,
					letter: finalLetter,
					value: p.tile.isBlank ? 0 : p.tile.value,
					isBlank: p.tile.isBlank,
					assignedLetter: p.tile.assignedLetter
				};

				this.state.board[p.row][p.col] = {
					...this.state.board[p.row][p.col],
					tile: placedTile,
					isLocked: true
				};
			}

			player.rack = rackCopy;
			player.score += result.totalScore;
			const wordsSummary = result.words.map((w) => ({ word: w.word, score: w.score }));

			this.commitAcceptedMove(
				player,
				authoritativePlacements,
				wordsSummary,
				result.totalScore,
				result.isBingo
			);
			this.broadcastState();
		}
	}

	private commitAcceptedMove(
		player: Player | undefined,
		placements: PlacedTileMove[],
		words: { word: string; score: number }[],
		totalScore: number,
		isBingo: boolean,
		extraNotice?: string
	) {
		for (const p of placements) {
			if (this.state.board[p.row][p.col].tile) {
				this.state.board[p.row][p.col].isLocked = true;
			}
		}

		this.state.lastMoveCoords = placements.map((p) => ({ row: p.row, col: p.col }));

		if (player) {
			const neededTiles = RACK_CAPACITY - player.rack.length;
			const newTiles = this.drawTiles(neededTiles);
			player.rack.push(...newTiles);
			player.consecutivePasses = 0;
		}
		this.state.consecutivePasses = 0;
		this.state.remainingBagCount = this.state.tileBag.length;

		const wordsListStr = words.map((w) => w.word).join(', ');
		this.pushHistory({
			id: `move_${Date.now()}`,
			playerId: player?.id || '',
			playerName: player?.name || '',
			type: 'PLAY',
			words,
			totalScore,
			timestamp: Date.now()
		});

		const successMsg = extraNotice
			? extraNotice
			: isBingo
				? `🎉 BINGO! ${player?.name} played "${wordsListStr}" (+${totalScore} pts)`
				: `${player?.name} played "${wordsListStr}" (+${totalScore} pts)`;

		for (const c of this.party.getConnections()) {
			this.sendNotification(c, successMsg, extraNotice ? 'info' : 'success');
		}

		if (player && this.state.tileBag.length === 0 && player.rack.length === 0) {
			this.finishGame(player.id);
		} else {
			this.switchTurn();
		}
	}

	handleAcceptPlay(senderId: string, conn?: Party.Connection) {
		if (this.state.status !== 'PLAYING' || !this.state.pendingChallenge) {
			if (conn) this.sendError(conn, 'No pending challenge to accept.');
			return;
		}

		if (this.state.pendingChallenge.challengerId !== senderId) {
			if (conn) this.sendError(conn, 'Only the opposing player can accept this play.');
			return;
		}

		this.clearChallengeTimer();
		const challenge = this.state.pendingChallenge;
		const player = this.state.players[challenge.playerId];
		this.state.pendingChallenge = null;

		this.commitAcceptedMove(
			player,
			challenge.placements,
			challenge.words,
			challenge.totalScore,
			challenge.isBingo
		);
		this.broadcastState();
	}

	handleChallengePlay(senderId: string, conn?: Party.Connection) {
		if (this.state.status !== 'PLAYING' || !this.state.pendingChallenge) {
			if (conn) this.sendError(conn, 'No pending challenge to resolve.');
			return;
		}

		if (this.state.pendingChallenge.challengerId !== senderId) {
			if (conn) this.sendError(conn, 'Only the opposing player can challenge this play.');
			return;
		}

		this.clearChallengeTimer();
		const challenge = this.state.pendingChallenge;
		const player = this.state.players[challenge.playerId];
		const challenger = this.state.players[senderId];

		const { allValid, invalidWords } = checkWordsInDictionary(challenge.words, this.getDict());

		if (!allValid) {
			// SUCCESSFUL CHALLENGE: Remove tiles from board & return clean tiles (resetting blanks)
			for (const p of challenge.placements) {
				this.state.board[p.row][p.col] = {
					row: p.row,
					col: p.col,
					multiplier: getCellMultiplier(p.row, p.col),
					tile: null,
					isLocked: false
				};
			}

			if (player) {
				const cleanTiles: ScrabbleTile[] = challenge.placements.map((p) => ({
					id: p.tile.id,
					letter: p.tile.isBlank ? '_' : p.tile.letter,
					value: p.tile.isBlank ? 0 : p.tile.value,
					isBlank: Boolean(p.tile.isBlank)
				}));
				player.rack.push(...cleanTiles);
				player.score = Math.max(0, player.score - challenge.totalScore);
				player.consecutivePasses = (player.consecutivePasses || 0) + 1;
			}
			this.state.consecutivePasses++;
			this.state.pendingChallenge = null;

			this.pushHistory({
				id: `challenge_success_${Date.now()}`,
				playerId: challenge.playerId,
				playerName: challenge.playerName,
				type: 'PASS',
				totalScore: 0,
				timestamp: Date.now()
			});

			const invalidStr = invalidWords.join(', ');
			for (const c of this.party.getConnections()) {
				this.sendNotification(
					c,
					`✅ Challenge Successful! "${invalidStr}" is NOT a valid word. Tiles returned to ${challenge.playerName}.`,
					'warning'
				);
			}

			if (player && this.checkDeadlock()) {
				return;
			}

			this.switchTurn();
			this.broadcastState();
		} else {
			// FAILED CHALLENGE: Lock play, draw replacements, then penalize challenger -5 pts
			this.state.pendingChallenge = null;
			const wordsListStr = challenge.words.map((w) => w.word).join(', ');
			const notice = `❌ Challenge Failed! "${wordsListStr}" is valid. ${challenger?.name} penalized -5 pts.`;

			this.commitAcceptedMove(
				player,
				challenge.placements,
				challenge.words,
				challenge.totalScore,
				challenge.isBingo,
				notice
			);

			if (challenger) {
				challenger.score = Math.max(0, challenger.score - 5);
				this.pushHistory({
					id: `penalty_${Date.now()}`,
					playerId: challenger.id,
					playerName: challenger.name,
					type: 'CHALLENGE_PENALTY',
					totalScore: -5,
					timestamp: Date.now()
				});
			}

			this.broadcastState();
		}
	}

	handlePassTurn(senderId: string, conn?: Party.Connection) {
		if (this.state.status !== 'PLAYING' || this.state.turnPlayerId !== senderId) {
			if (conn) this.sendError(conn, 'Cannot pass right now.');
			return;
		}

		if (this.state.pendingChallenge) {
			if (conn) this.sendError(conn, 'Must resolve the pending challenge first.');
			return;
		}

		const player = this.state.players[senderId];
		if (!player) return;

		player.consecutivePasses++;
		this.state.consecutivePasses++;
		this.state.draftPlacements = [];

		this.pushHistory({
			id: `pass_${Date.now()}`,
			playerId: player.id,
			playerName: player.name,
			type: 'PASS',
			totalScore: 0,
			timestamp: Date.now()
		});

		if (this.checkDeadlock()) {
			return;
		}

		this.switchTurn();
		this.broadcastState();
	}

	handleSwapTiles(tileIds: string[], senderId: string, conn?: Party.Connection) {
		if (this.state.status !== 'PLAYING' || this.state.turnPlayerId !== senderId) {
			if (conn) this.sendError(conn, 'Cannot swap tiles right now.');
			return;
		}

		if (this.state.pendingChallenge) {
			if (conn) this.sendError(conn, 'Must resolve the pending challenge first.');
			return;
		}

		if (this.state.tileBag.length < 7) {
			if (conn) this.sendError(conn, 'Need ≥7 tiles in bag to swap.');
			return;
		}

		const player = this.state.players[senderId];
		if (!player) return;

		if (!Array.isArray(tileIds) || tileIds.length === 0 || tileIds.length > player.rack.length) {
			if (conn) this.sendError(conn, 'Invalid tile selection.');
			return;
		}

		const uniqueIds = new Set(tileIds);
		if (uniqueIds.size !== tileIds.length) {
			if (conn) this.sendError(conn, 'Duplicate tile selection.');
			return;
		}

		const remainingRack: ScrabbleTile[] = [];
		const tilesToReturn: ScrabbleTile[] = [];

		for (const t of player.rack) {
			if (uniqueIds.has(t.id)) {
				tilesToReturn.push(t);
			} else {
				remainingRack.push(t);
			}
		}

		if (tilesToReturn.length !== tileIds.length) {
			if (conn) this.sendError(conn, 'Selected tiles not found in rack.');
			return;
		}

		this.state.draftPlacements = [];

		const newTiles = this.drawTiles(tilesToReturn.length);
		player.rack = [...remainingRack, ...newTiles];

		this.state.tileBag.push(...tilesToReturn);
		this.shuffleBag();
		this.state.remainingBagCount = this.state.tileBag.length;

		this.pushHistory({
			id: `swap_${Date.now()}`,
			playerId: player.id,
			playerName: player.name,
			type: 'SWAP',
			swappedCount: tilesToReturn.length,
			totalScore: 0,
			timestamp: Date.now()
		});

		player.consecutivePasses = (player.consecutivePasses || 0) + 1;
		this.state.consecutivePasses++;

		if (this.checkDeadlock()) {
			return;
		}

		this.switchTurn();
		this.broadcastState();
	}

	triggerBotTurnIfActive() {
		if (this.state.status !== 'PLAYING' || this.state.turnPlayerId !== 'bot_ai') return;

		this.clearBotTimer();
		this.botTimeout = setTimeout(() => {
			if (this.state.status !== 'PLAYING' || this.state.turnPlayerId !== 'bot_ai') return;

			const botPlayer = this.state.players['bot_ai'];
			if (!botPlayer) return;

			const move = findBestBotMove(this.state.board, botPlayer.rack, this.getDict(), getWordsByLength());
			if (move.action === 'PLAY' && move.placements && move.placements.length > 0) {
				this.handlePlayMove(move.placements, 'bot_ai');
			} else if (move.action === 'SWAP' && move.tileIds && this.state.tileBag.length >= 7) {
				this.handleSwapTiles(move.tileIds, 'bot_ai');
			} else {
				this.handlePassTurn('bot_ai');
			}
		}, 1400);
	}

	switchTurn() {
		const order = this.state.playerOrder;
		if (order.length < 2) return;
		const currentIndex = order.indexOf(this.state.turnPlayerId);
		const nextIndex = (currentIndex + 1) % order.length;
		this.state.turnPlayerId = order[nextIndex];
		this.state.turnStartTime = Date.now();
		this.state.lastMoveTime = Date.now();
		this.state.draftPlacements = [];

		this.resetTurnTimer();
		this.triggerBotTurnIfActive();
	}

	drawTiles(count: number): ScrabbleTile[] {
		const drawn: ScrabbleTile[] = [];
		for (let i = 0; i < count; i++) {
			if (this.state.tileBag.length === 0) break;
			const tile = this.state.tileBag.pop()!;
			drawn.push(tile);
		}
		return drawn;
	}

	shuffleBag() {
		const bag = this.state.tileBag;
		for (let i = bag.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[bag[i], bag[j]] = [bag[j], bag[i]];
		}
	}

	finishGame(finisherId: string | null) {
		this.state.status = 'FINISHED';
		this.state.draftPlacements = [];
		this.state.pendingChallenge = null;
		this.clearTurnTimer();
		this.clearBotTimer();
		this.clearChallengeTimer();

		if (finisherId) {
			let unplayedTotal = 0;
			for (const pid of this.state.playerOrder) {
				if (pid !== finisherId) {
					const remainingSum = this.state.players[pid].rack.reduce((sum, t) => sum + t.value, 0);
					this.state.players[pid].score = Math.max(0, this.state.players[pid].score - remainingSum);
					unplayedTotal += remainingSum;
				}
			}
			this.state.players[finisherId].score += unplayedTotal;
		} else {
			for (const pid of this.state.playerOrder) {
				const remainingSum = this.state.players[pid].rack.reduce((sum, t) => sum + t.value, 0);
				this.state.players[pid].score = Math.max(0, this.state.players[pid].score - remainingSum);
			}
		}

		let highestScore = -Infinity;
		let winner: string | null = null;
		let isTie = false;
		for (const pid of this.state.playerOrder) {
			const p = this.state.players[pid];
			if (p.score > highestScore) {
				highestScore = p.score;
				winner = p.id;
				isTie = false;
			} else if (p.score === highestScore) {
				isTie = true;
			}
		}
		this.state.winnerId = isTie ? null : winner;
	}

	broadcastState() {
		this.state.remainingBagCount = this.state.tileBag.length;

		for (const conn of this.party.getConnections()) {
			const playerId = (conn.state?.playerId as string) || this.connPlayerMap.get(conn.id) || '';
			this.syncSender(conn, playerId);
		}

		this.onStateChange?.();
	}

	syncSender(conn: Party.Connection, forPlayerId: string) {
		const targetPlayerId = forPlayerId || (conn.state?.playerId as string) || this.connPlayerMap.get(conn.id) || '';

		const sanitizedState: GameState = {
			...this.state,
			tileBag: [],
			players: {}
		};

		for (const [pid, player] of Object.entries(this.state.players)) {
			sanitizedState.players[pid] = {
				...player,
				rack:
					pid === targetPlayerId
						? player.rack
						: player.rack.map((_, idx) => ({ id: `hidden-${idx}`, letter: '?', value: 0 }))
			};
		}

		const token = targetPlayerId ? this.playerTokens[targetPlayerId] : undefined;
		const msg: ServerMessage = {
			type: 'SYNC_STATE',
			state: sanitizedState,
			yourPlayerId: targetPlayerId,
			...(token ? { yourReconnectToken: token } : {}),
			serverNow: Date.now()
		};

		conn.send(JSON.stringify(msg));
	}

	sendError(conn: Party.Connection, message: string) {
		const msg: ServerMessage = { type: 'ERROR', message };
		conn.send(JSON.stringify(msg));
	}

	sendNotification(
		conn: Party.Connection,
		message: string,
		toastType: 'info' | 'success' | 'warning' | 'error' = 'info'
	) {
		const msg: ServerMessage = { type: 'NOTIFICATION', message, toastType };
		conn.send(JSON.stringify(msg));
	}
}
