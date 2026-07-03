import type { Context } from 'hono';
import { renderPostPage } from '../pages/post';
import type { Env } from '../types';

export function handlePost(c: Context<{ Bindings: Env }>): Response {
  const boardId = c.req.param('boardId');
  if (!boardId) {
    return c.text('Not found', 404);
  }
  return c.html(renderPostPage(boardId));
}
