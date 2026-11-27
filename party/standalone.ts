import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import ScrabbleServer from './index';
import type * as Party from 'partykit/server';

const PORT = parseInt(process.env.PORT || '1999', 10);
const ROOM_IDLE_TTL_MS = 10 * 60 * 1000;

interface RoomEntry {
	server: ScrabbleServer;
	connections: Set<Party.Connection>;
	cleanupTimer: ReturnType<typeof setTimeout> | null;
}

const rooms = new Map<string, RoomEntry>();

function getOrCreateRoom(roomId: string): RoomEntry {
	const normalizedId = roomId.toUpperCase();
	const existing = rooms.get(normalizedId);
	if (existing) {
		if (existing.cleanupTimer) {
			clearTimeout(existing.cleanupTimer);
			existing.cleanupTimer = null;
		}
		return existing;
	}

	const connections = new Set<Party.Connection>();

	const mockParty: Party.Party = {
		id: normalizedId,
		name: 'main',
		env: {},
		storage: {} as any,
		getConnections: () => connections.values(),
		getConnection: (id: string) => [...connections].find((c) => c.id === id),
		broadcast: (msg: string, without?: string[]) => {
			for (const c of connections) {
				if (!without || !without.includes(c.id)) {
					c.send(msg);
				}
			}
		},
		context: {} as any
	};

	const server = new ScrabbleServer(mockParty);
	const roomObj: RoomEntry = { server, connections, cleanupTimer: null };
	rooms.set(normalizedId, roomObj);
	return roomObj;
}

const httpServer = createServer((req, res) => {
	res.setHeader('Access-Control-Allow-Origin', '*');
	res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
	res.setHeader('Access-Control-Allow-Headers', '*');

	if (req.method === 'OPTIONS') {
		res.writeHead(204);
		res.end();
		return;
	}

	if (req.url === '/' || req.url === '/health') {
		res.writeHead(200, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify({ status: 'ok', activeRooms: rooms.size, service: 'Scrabble Party Realtime' }));
		return;
	}

	res.writeHead(404);
	res.end('Not Found');
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

httpServer.on('upgrade', (request, socket, head) => {
	try {
		const host = request.headers.host || 'localhost';
		const url = new URL(request.url || '/', `http://${host}`);
		const segments = url.pathname.split('/').filter(Boolean);
		const roomId = segments[segments.length - 1] || 'DEFAULT';

		wss.handleUpgrade(request, socket, head, (ws) => {
			wss.emit('connection', ws, request, roomId);
		});
	} catch {
		socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
		socket.destroy();
	}
});

wss.on('connection', (ws: WebSocket, _request, roomId: string) => {
	const normalizedId = roomId.toUpperCase();
	const room = getOrCreateRoom(normalizedId);
	const connId = `conn_${Math.random().toString(36).slice(2, 9)}`;

	let connState: any = {};

	const connection: Party.Connection = {
		id: connId,
		socket: ws as any,
		state: connState,
		setState: (newState: any) => {
			connState = typeof newState === 'function' ? newState(connState) : { ...connState, ...newState };
			connection.state = connState;
		},
		send: (msg: string) => {
			if (ws.readyState === WebSocket.OPEN) {
				ws.send(msg);
			}
		},
		close: () => ws.close(),
		deserializeAttachment: () => null,
		serializeAttachment: () => {}
	};

	room.connections.add(connection);

	ws.on('message', (data) => {
		const messageStr = data.toString();
		room.server.onMessage(messageStr, connection);
	});

	let closed = false;
	const cleanup = () => {
		if (closed) return;
		closed = true;
		room.connections.delete(connection);
		room.server.onClose?.(connection);

		if (room.connections.size === 0 && !room.cleanupTimer) {
			room.cleanupTimer = setTimeout(() => {
				if (room.connections.size === 0) {
					room.server.destroy();
					rooms.delete(normalizedId);
				}
			}, ROOM_IDLE_TTL_MS);
		}
	};

	ws.on('close', cleanup);
	ws.on('error', (err) => {
		console.error(`WebSocket error in room ${normalizedId}:`, err);
		cleanup();
	});
});

httpServer.listen(PORT, '0.0.0.0', () => {
	console.log(`🎮 Scrabble Realtime WebSocket Server running on http://0.0.0.0:${PORT}`);
});
