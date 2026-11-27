import ScrabbleServer from './party/index';
import type * as Party from 'partykit/server';
import type { GameState } from './src/lib/types';

interface StoredRoomPayload {
	state: GameState;
	playerTokens?: Record<string, string>;
}

const VALID_ROOM_PATTERN = /^[A-Z0-9_-]{2,32}$/i;

export class ScrabbleDurableObject implements DurableObject {
	state: DurableObjectState;
	server: ScrabbleServer;
	connections: Map<WebSocket, { id: string; state: any }> = new Map();
	isStateLoaded: boolean = false;

	constructor(state: DurableObjectState, env: any) {
		this.state = state;

		const mockParty: Party.Party = {
			id: 'ROOM',
			name: 'main',
			env,
			storage: {} as any,
			getConnections: () => {
				const conns: Party.Connection[] = [];
				for (const [ws, data] of this.connections.entries()) {
					conns.push(this.wrapConnection(ws, data));
				}
				return conns;
			},
			getConnection: (id: string) => {
				for (const [ws, data] of this.connections.entries()) {
					if (data.id === id) return this.wrapConnection(ws, data);
				}
				return undefined;
			},
			broadcast: (msg: string, without?: string[]) => {
				for (const [ws, data] of this.connections.entries()) {
					if (!without || !without.includes(data.id)) {
						try {
							ws.send(msg);
						} catch {
							// Ignore closed socket send errors
						}
					}
				}
				this.persistState();
			},
			context: {} as any
		};

		this.server = new ScrabbleServer(mockParty);
		this.server.onStateChange = () => this.persistState();
	}

	async ensureStateLoaded() {
		if (this.isStateLoaded) return;
		await this.state.blockConcurrencyWhile(async () => {
			if (this.isStateLoaded) return;
			try {
				const saved = await this.state.storage.get<StoredRoomPayload | GameState>('scrabble_state');
				if (saved) {
					if ('state' in saved && saved.state?.code) {
						this.server.state = saved.state;
						this.server.playerTokens = saved.playerTokens || {};
					} else if ('code' in saved && saved.code) {
						this.server.state = saved;
					}
					// No WebSockets exist on cold DO boot; mark human seats disconnected until they rejoin.
					for (const player of Object.values(this.server.state.players)) {
						if (!player.isBot) {
							player.isConnected = false;
						}
					}
				}
			} catch (e) {
				console.error('Error loading durable object state:', e);
			}
			this.isStateLoaded = true;
		});
	}

	persistState() {
		try {
			if (this.server?.state) {
				const payload: StoredRoomPayload = {
					state: this.server.state,
					playerTokens: this.server.playerTokens
				};
				this.state.storage.put('scrabble_state', payload).catch((e) => {
					console.error('Error saving durable object state:', e);
				});
			}
		} catch (e) {
			console.error('Error scheduling durable object state save:', e);
		}
	}

	wrapConnection(ws: WebSocket, data: { id: string; state: any }): Party.Connection {
		return {
			id: data.id,
			socket: ws as any,
			get state() {
				return data.state;
			},
			set state(s: any) {
				data.state = s;
			},
			setState: (newState: any) => {
				data.state = typeof newState === 'function' ? newState(data.state) : { ...data.state, ...newState };
			},
			send: (msg: string) => {
				try {
					ws.send(msg);
				} catch {
					// Ignore closed socket send errors
				}
			},
			close: () => {
				try {
					ws.close();
				} catch {
					// Ignore close errors
				}
			},
			deserializeAttachment: () => null,
			serializeAttachment: () => {}
		};
	}

	async fetch(request: Request): Promise<Response> {
		await this.ensureStateLoaded();

		const url = new URL(request.url);
		const segments = url.pathname.split('/').filter(Boolean);
		const roomId = (segments[segments.length - 1] || 'ROOM').toUpperCase();
		this.server.party.id = roomId;
		this.server.state.code = roomId;

		if (request.headers.get('Upgrade') !== 'websocket') {
			return new Response(JSON.stringify({ status: 'ok', room: roomId, gameState: this.server.state.status }), {
				headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
			});
		}

		const pair = new WebSocketPair();
		const client = pair[0];
		const serverWs = pair[1];

		(serverWs as any).accept();

		const connData = { id: `conn_${Math.random().toString(36).slice(2, 9)}`, state: {} };
		this.connections.set(serverWs, connData);
		const conn = this.wrapConnection(serverWs, connData);

		let isClosed = false;
		const cleanupConnection = () => {
			if (isClosed) return;
			isClosed = true;
			this.connections.delete(serverWs);
			this.server.onClose?.(conn);
			this.persistState();
		};

		serverWs.addEventListener('message', async (event) => {
			await this.ensureStateLoaded();
			const msgStr = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data as any);
			this.server.onMessage(msgStr, conn);
		});

		serverWs.addEventListener('close', cleanupConnection);
		serverWs.addEventListener('error', cleanupConnection);

		return new Response(null, {
			status: 101,
			webSocket: client
		});
	}
}

export default {
	async fetch(request: Request, env: any, ctx: ExecutionContext): Promise<Response> {
		if (request.method === 'OPTIONS') {
			return new Response(null, {
				headers: {
					'Access-Control-Allow-Origin': '*',
					'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
					'Access-Control-Allow-Headers': '*'
				}
			});
		}

		const url = new URL(request.url);

		if (url.pathname === '/' || url.pathname === '/health') {
			return new Response(JSON.stringify({ status: 'ok', service: 'Scrabble Cloudflare Worker' }), {
				headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
			});
		}

		const segments = url.pathname.split('/').filter(Boolean);
		const lastSegment = segments[segments.length - 1] || '';

		if (!VALID_ROOM_PATTERN.test(lastSegment)) {
			return new Response('Not Found', { status: 404 });
		}

		const roomId = lastSegment.toUpperCase();
		const id = env.SCRABBLE_ROOMS.idFromName(roomId);
		const roomObj = env.SCRABBLE_ROOMS.get(id);

		return roomObj.fetch(request);
	}
};
