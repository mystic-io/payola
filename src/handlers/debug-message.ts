/**
 * TEMPORARY DEBUG ROUTE — REMOVE OR REPLACE BEFORE DAY 2.
 * Stands in for the real x402-gated POST /api/board/:boardId/message endpoint.
 * No payment verification, no auth — exists only to confirm the WebSocket
 * broadcast pipe works end-to-end during Day 1 development.
 */

import type { Context } from 'hono';
import type { Env } from '../types';

export async function handleDebugMessage(c: Context<{ Bindings: Env }>): Promise<Response> {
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
