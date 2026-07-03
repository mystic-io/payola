import type { Context } from 'hono';
import { renderKioskPage } from '../pages/kiosk';
import type { Env } from '../types';

export function handleKiosk(c: Context<{ Bindings: Env }>): Response {
  const boardId = c.req.param('boardId');
  if (!boardId) {
    return c.text('Not found', 404);
  }
  return c.html(renderKioskPage(boardId));
}
