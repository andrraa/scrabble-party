import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type * as Party from 'partykit/server';
import ScrabbleServer from './index';
import type { ServerMessage } from '../src/lib/types';

function createHarness() {
	const conns = new Map<string, { conn: Party.Connection; messages: ServerMessage[] }>();

	const mockParty: Party.Party = {
		id: 'TESTRM',
		name: 'main',
		env: {},
		storage: {} as any,
		getConnections: () => [...conns.values()].map((entry) => entry.conn),
		getConnection: (id: string) => conns.get(id)?.conn,
		broadcast: (msg: string, without?: string[]) => {
			for (const [id, entry] of conns.entries()) {
				if (!without || !without.includes(id)) {
					entry.conn.send(msg);
				}
			}
		},
		context: {} as any
	};

	const server = new ScrabbleServer(mockParty);

	function connectClient(connId: string) {
		let state: any = {};
		const messages: ServerMessage[] = [];
		const conn: Party.Connection = {
			id: connId,
			socket: {} as any,
			get state() {
				return state;
			},
			set state(s: any) {
				state = s;
			},
			setState: (newState: any) => {
				state = typeof newState === 'function' ? newState(state) : { ...state, ...newState };
			},
			send: (raw: string) => {
				messages.push(JSON.parse(raw) as ServerMessage);
			},
			close: () => {},
			deserializeAttachment: () => null,
			serializeAttachment: () => {}
		};
		conns.set(connId, { conn, messages });
		return {
			conn,
			messages,
			send: (msg: any) => server.onMessage(JSON.stringify(msg), conn),
			lastSync: () => [...messages].reverse().find((m) => m.type === 'SYNC_STATE')
		};
	}

	return { server, connectClient };
}

describe('ScrabbleServer security & state machine', () => {
	const serversToCleanup: ScrabbleServer[] = [];

	afterEach(() => {
		while (serversToCleanup.length > 0) {
			serversToCleanup.pop()!.destroy();
		}
	});

	it('masks opponent rack IDs and prevents impersonation / seat hijack', () => {
		const { server, connectClient } = createHarness();
		serversToCleanup.push(server);

		const p1 = connectClient('c1');
		const p2 = connectClient('c2');
		const attacker = connectClient('c3');

		p1.send({ type: 'JOIN', name: 'Alice' });
		p2.send({ type: 'JOIN', name: 'Bob' });

		const p1Sync = p1.lastSync()!;
		const p2Sync = p2.lastSync()!;
		assert.equal(p1Sync.type, 'SYNC_STATE');
		assert.equal(p2Sync.type, 'SYNC_STATE');

		const p1Id = p1Sync.yourPlayerId;
		const p1Token = p1Sync.yourReconnectToken;
		const p2Id = p2Sync.yourPlayerId;
		assert.ok(p1Token, 'host receives reconnect token');

		p1.send({ type: 'START_GAME' });

		// Verify opponent rack leaks zero letter info in IDs or letters
		const p1AfterStart = p1.lastSync()!;
		assert.equal(p1AfterStart.type, 'SYNC_STATE');
		const p2RackSeenByP1 = p1AfterStart.state.players[p2Id].rack;
		assert.equal(p2RackSeenByP1.length, 7);
		for (const tile of p2RackSeenByP1) {
			assert.equal(tile.letter, '?');
			assert.equal(tile.value, 0);
			assert.match(tile.id, /^hidden-\d+$/);
		}
		assert.equal(p1AfterStart.yourReconnectToken, p1Token);
		assert.equal(p2.lastSync()!.yourReconnectToken !== p1Token, true);

		// Unauthenticated socket cannot impersonate p1 via msg.playerId
		attacker.send({ type: 'LEAVE_GAME', playerId: p1Id });
		assert.equal(server.state.status, 'PLAYING');

		// Attacker cannot hijack p1 seat via JOIN without valid reconnectToken
		attacker.send({ type: 'JOIN', name: 'Alice', playerId: p1Id });
		const attackerSync = attacker.lastSync()!;
		assert.equal(attackerSync.type, 'SYNC_STATE');
		assert.ok(attackerSync.yourPlayerId.startsWith('spec_'));
	});

	it('ignores forged client tile.value and emits DRAFT_UPDATE only to opponent', () => {
		const { server, connectClient } = createHarness();
		serversToCleanup.push(server);

		const p1 = connectClient('c1');
		const p2 = connectClient('c2');
		p1.send({ type: 'JOIN', name: 'Alice' });
		p2.send({ type: 'JOIN', name: 'Bob' });
		p1.send({ type: 'START_GAME' });

		const p1Id = p1.lastSync()!.yourPlayerId;
		// Force predictable rack on p1
		server.state.players[p1Id].rack = [
			{ id: 'tile-1', letter: 'C', value: 3, isBlank: false },
			{ id: 'tile-2', letter: 'A', value: 1, isBlank: false },
			{ id: 'tile-3', letter: 'T', value: 1, isBlank: false }
		];

		const p1CountBeforeDraft = p1.messages.length;
		p1.send({
			type: 'DRAFT_MOVE',
			placements: [{ row: 7, col: 7, tile: { id: 'tile-1', letter: 'C', value: 3 } }]
		});

		// Sender receives zero echo; opponent receives lightweight DRAFT_UPDATE
		assert.equal(p1.messages.length, p1CountBeforeDraft);
		assert.equal(p2.messages[p2.messages.length - 1].type, 'DRAFT_UPDATE');

		// Submit PLAY_MOVE with spoofed value = 99999
		p1.send({
			type: 'PLAY_MOVE',
			placements: [
				{ row: 7, col: 6, tile: { id: 'tile-1', letter: 'C', value: 99999 } },
				{ row: 7, col: 7, tile: { id: 'tile-2', letter: 'A', value: 99999 } },
				{ row: 7, col: 8, tile: { id: 'tile-3', letter: 'T', value: 99999 } }
			]
		});

		// Authoritative score for CAT across center DW = (3+1+1)*2 = 10
		assert.equal(server.state.players[p1Id].score, 10);
	});

	it('handles Challenge Mode timer lock, blank reset, and bot host safety', () => {
		const { server, connectClient } = createHarness();
		serversToCleanup.push(server);

		const p1 = connectClient('c1');
		const p2 = connectClient('c2');
		p1.send({ type: 'JOIN', name: 'Alice' });
		p2.send({ type: 'JOIN', name: 'Bob' });
		p1.send({ type: 'SET_CHALLENGE_MODE', enabled: true });
		p1.send({ type: 'SET_TIMER', seconds: 10 });
		p1.send({ type: 'START_GAME' });

		const p1Id = p1.lastSync()!.yourPlayerId;
		const p2Id = p2.lastSync()!.yourPlayerId;

		server.state.players[p1Id].rack = [
			{ id: 'tile-1', letter: 'Z', value: 10, isBlank: false },
			{ id: 'tile-2', letter: '_', value: 0, isBlank: true }
		];

		// Play invalid word "ZQ" using blank
		p1.send({
			type: 'PLAY_MOVE',
			placements: [
				{ row: 7, col: 7, tile: { id: 'tile-1', letter: 'Z', value: 10 } },
				{ row: 7, col: 8, tile: { id: 'tile-2', letter: '_', value: 0, isBlank: true, assignedLetter: 'Q' } }
			]
		});

		assert.ok(server.state.pendingChallenge);
		// Simulate elapsed time and try TIMER_EXPIRED while challenge is pending -> must be ignored
		server.state.turnStartTime = Date.now() - 60_000;
		p2.send({ type: 'TIMER_EXPIRED' });
		assert.ok(server.state.pendingChallenge, 'pendingChallenge remains active');
		assert.equal(server.state.turnPlayerId, p1Id);

		// Challenger challenges invalid word -> blank must return clean ('_', no assignedLetter)
		p2.send({ type: 'CHALLENGE_PLAY' });
		assert.equal(server.state.pendingChallenge, null);
		assert.equal(server.state.turnPlayerId, p2Id);
		const returnedBlank = server.state.players[p1Id].rack.find((t) => t.id === 'tile-2');
		assert.ok(returnedBlank);
		assert.equal(returnedBlank.letter, '_');
		assert.equal(returnedBlank.assignedLetter, undefined);
	});

	it('never promotes bot_ai to host when human leaves lobby', () => {
		const { server, connectClient } = createHarness();
		serversToCleanup.push(server);

		const p1 = connectClient('c1');
		p1.send({ type: 'JOIN', name: 'Alice' });
		p1.send({ type: 'ADD_BOT' });
		assert.equal(server.state.playerOrder.length, 2);

		p1.send({ type: 'LEAVE_GAME' });
		assert.equal(server.state.playerOrder.length, 0);
		assert.equal(server.state.players['bot_ai'], undefined);
	});

	it('reclaims original seat instead of spectator when rejoining with playerId and reconnectToken', () => {
		const { server, connectClient } = createHarness();
		serversToCleanup.push(server);

		const p1 = connectClient('c1');
		const p2 = connectClient('c2');
		p1.send({ type: 'JOIN', name: 'Alice' });
		p2.send({ type: 'JOIN', name: 'Bob' });
		p1.send({ type: 'START_GAME' });

		const p1SyncBefore = p1.lastSync()!;
		const p1Id = p1SyncBefore.yourPlayerId;
		const p1Token = p1SyncBefore.yourReconnectToken!;
		const p1RackIds = p1SyncBefore.state.players[p1Id].rack.map((t) => t.id);

		// Simulate navigating back / closing tab (socket closes without LEAVE_GAME)
		server.onClose(p1.conn);
		assert.equal(server.state.players[p1Id].isConnected, false);

		// Rejoin on a fresh connection using persisted playerId & reconnectToken
		const p1Rejoined = connectClient('c1-rejoin');
		p1Rejoined.send({
			type: 'JOIN',
			name: 'Alice',
			playerId: p1Id,
			reconnectToken: p1Token
		});

		const rejoinSync = p1Rejoined.lastSync()!;
		assert.equal(rejoinSync.yourPlayerId, p1Id);
		assert.equal(server.state.players[p1Id].isConnected, true);
		assert.deepEqual(
			rejoinSync.state.players[p1Id].rack.map((t) => t.id),
			p1RackIds
		);
	});
});
