import type { Context } from 'hono';
import type { Env } from '../types';

/**
 * Forwards a plain GET request to the BoardRoom Durable Object for the
 * given boardId. The DO's GET-info branch responds with the board's
 * BoardConfig as JSON after running its lazy-init logic.
 */
export async function handleBoardInfo(c: Context<{ Bindings: Env }>): Promise<Response> {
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
