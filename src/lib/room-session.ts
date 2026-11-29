const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export interface StoredRoomSession {
	playerId: string;
	reconnectToken?: string;
	updatedAt: number;
}

function normalizeCode(roomCode: string): string {
	return roomCode.trim().toUpperCase();
}

function isValidPlayerId(playerId: unknown): playerId is string {
	return typeof playerId === 'string' && playerId.length > 0 && !playerId.startsWith('spec_');
}

export function loadRoomSession(roomCode: string): StoredRoomSession | null {
	const code = normalizeCode(roomCode);
	if (!code) return null;

	const storageKey = `scrabble_session_${code}`;
	try {
		const raw = localStorage.getItem(storageKey);
		if (raw) {
			const parsed = JSON.parse(raw) as Partial<StoredRoomSession>;
			if (
				isValidPlayerId(parsed.playerId) &&
				typeof parsed.updatedAt === 'number' &&
				Date.now() - parsed.updatedAt <= SESSION_TTL_MS
			) {
				return {
					playerId: parsed.playerId,
					reconnectToken: typeof parsed.reconnectToken === 'string' ? parsed.reconnectToken : undefined,
					updatedAt: parsed.updatedAt
				};
			}
			localStorage.removeItem(storageKey);
		}
	} catch {
		// Ignore storage access or parse errors
	}

	try {
		const legacyPid = sessionStorage.getItem(`scrabble_pid_${code}`);
		if (isValidPlayerId(legacyPid)) {
			const legacyToken = sessionStorage.getItem(`scrabble_token_${code}`) || undefined;
			return {
				playerId: legacyPid,
				reconnectToken: legacyToken,
				updatedAt: Date.now()
			};
		}
	} catch {
		// Ignore storage access errors
	}

	return null;
}

export function saveRoomSession(roomCode: string, playerId: string, reconnectToken?: string): void {
	const code = normalizeCode(roomCode);
	if (!code || !isValidPlayerId(playerId)) return;

	const payload: StoredRoomSession = {
		playerId,
		...(reconnectToken ? { reconnectToken } : {}),
		updatedAt: Date.now()
	};

	try {
		localStorage.setItem(`scrabble_session_${code}`, JSON.stringify(payload));
	} catch {
		// Ignore storage write errors
	}

	try {
		sessionStorage.setItem(`scrabble_pid_${code}`, playerId);
		if (reconnectToken) {
			sessionStorage.setItem(`scrabble_token_${code}`, reconnectToken);
		}
	} catch {
		// Ignore storage write errors
	}
}

export function clearRoomSession(roomCode: string): void {
	const code = normalizeCode(roomCode);
	if (!code) return;

	try {
		localStorage.removeItem(`scrabble_session_${code}`);
	} catch {
		// Ignore storage errors
	}

	try {
		sessionStorage.removeItem(`scrabble_pid_${code}`);
		sessionStorage.removeItem(`scrabble_token_${code}`);
	} catch {
		// Ignore storage errors
	}
}
