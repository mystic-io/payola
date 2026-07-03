import type {
  BoardConfig,
  Env,
  Message,
  WsServerMessage,
} from '../types';
import {
  DEFAULT_MAX_MESSAGE_LENGTH,
  DEFAULT_MIN_PAYMENT_AMOUNT,
  MAX_MESSAGES,
} from '../types';

// Characters chosen to avoid visually-confusing glyphs (no 0/O, 1/I/L).
const PAIRING_CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PAIRING_CODE_LENGTH = 6;

function generatePairingCode(): string {
  const bytes = new Uint8Array(PAIRING_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < PAIRING_CODE_LENGTH; i++) {
    code += PAIRING_CODE_CHARS[bytes[i] % PAIRING_CODE_CHARS.length];
  }
  return code;
}

export class BoardRoom {
  private state: DurableObjectState;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    void env;
  }

  async fetch(request: Request): Promise<Response> {
    const config = await this.getOrCreateConfig(request);

    const upgradeHeader = request.headers.get('Upgrade');
    if (upgradeHeader === 'websocket') {
      return this.handleWebSocketUpgrade(config);
    }

    if (request.method === 'GET') {
      return new Response(JSON.stringify(config), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (request.method === 'POST') {
      return this.handleDebugMessage(request, config);
    }

    return new Response('Not found', { status: 404 });
  }

  private async getOrCreateConfig(request: Request): Promise<BoardConfig> {
    const existing = await this.state.storage.get<BoardConfig>('config');
    if (existing) {
      return existing;
    }

    const config: BoardConfig = {
      id: request.headers.get('X-Board-Id') ?? 'unknown',
      createdAt: Date.now(),
      pairingCode: generatePairingCode(),
      minPaymentAmount: DEFAULT_MIN_PAYMENT_AMOUNT,
      maxMessageLength: DEFAULT_MAX_MESSAGE_LENGTH,
    };
    await this.state.storage.put('config', config);
    return config;
  }

  private async handleWebSocketUpgrade(config: BoardConfig): Promise<Response> {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.state.acceptWebSocket(server);

    const messages = (await this.state.storage.get<Message[]>('messages')) ?? [];
    const initFrame: WsServerMessage = {
      type: 'init',
      pairingCode: config.pairingCode,
      messages,
    };
    server.send(JSON.stringify(initFrame));

    return new Response(null, { status: 101, webSocket: client });
  }

  // Body: { text: string; paidAmount?: string; txRef?: string }
  private async handleDebugMessage(request: Request, config: BoardConfig): Promise<Response> {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (
      typeof body !== 'object' ||
      body === null ||
      !('text' in body) ||
      typeof (body as { text: unknown }).text !== 'string'
    ) {
      return new Response(JSON.stringify({ error: 'Missing or invalid "text" field' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }

    const text = (body as { text: string }).text;
    const paidAmount = (body as { paidAmount?: string }).paidAmount;
    const txRef = (body as { txRef?: string }).txRef;

    if (text.trim().length === 0) {
      return new Response(JSON.stringify({ error: 'Message text cannot be empty' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (text.length > config.maxMessageLength) {
      return new Response(
        JSON.stringify({ error: `Message text exceeds max length of ${config.maxMessageLength}` }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      );
    }

    const message: Message = {
      id: crypto.randomUUID(),
      text,
      paidAmount: paidAmount ?? '0.00',
      txRef: txRef ?? 'debug',
      timestamp: Date.now(),
    };

    const messages = (await this.state.storage.get<Message[]>('messages')) ?? [];
    messages.push(message);
    const trimmed = messages.length > MAX_MESSAGES ? messages.slice(messages.length - MAX_MESSAGES) : messages;
    await this.state.storage.put('messages', trimmed);

    const outgoing: WsServerMessage = { type: 'message', message };
    const payload = JSON.stringify(outgoing);
    for (const socket of this.state.getWebSockets()) {
      try {
        socket.send(payload);
      } catch (err) {
        console.error('Failed to send to WebSocket:', err);
      }
    }

    return new Response(JSON.stringify({ ok: true, message }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // Kiosk sockets are read-only/display-only; no client->server protocol needed.
    void ws;
    void message;
  }

  async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    wasClean: boolean
  ): Promise<void> {
    void ws;
    console.log('WebSocket closed:', { code, reason, wasClean });
  }

  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    void ws;
    console.error('WebSocket error:', error);
  }
}
