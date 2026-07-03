import type { Context } from 'hono';
import type { Env } from '../types';

/**
 * Upgrades the incoming request to a WebSocket and forwards it to the
 * BoardRoom Durable Object for the given boardId. The DO id is derived
 * deterministically from boardId via idFromName, so all clients of the
 * same board land on the same DO instance.
 */
export async function handleWebSocket(c: Context<{ Bindings: Env }>): Promise<Response> {
  const boardId = c.req.param('boardId');
  if (!boardId) {
    return c.json({ error: 'Missing boardId' }, 400);
  }

  const doId = c.env.BOARD_ROOM.idFromName(boardId);
  const stub = c.env.BOARD_ROOM.get(doId);

  const forwardedRequest = new Request(c.req.raw);
  forwardedRequest.headers.set('X-Board-Id', boardId);

  return stub.fetch(forwardedRequest);
}
