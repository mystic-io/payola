import { Hono } from 'hono';
import type { Env } from './types';
import { handleKiosk } from './handlers/kiosk';
import { handleWebSocket } from './handlers/ws';
import { handleDebugMessage } from './handlers/debug-message';
import { handleBoardInfo } from './handlers/board-info';
import { handleMessagePayment, handleMessage } from './handlers/message';
import { handlePost } from './handlers/post';

const app = new Hono<{ Bindings: Env }>();

app.get('/', (c) => c.json({ service: 'payola', status: 'operational' }));

app.get('/kiosk/:boardId', handleKiosk);
app.get('/ws/:boardId', handleWebSocket);

/**
 * DEV-ONLY DEBUG ROUTE — bypasses payment so the WebSocket broadcast pipe
 * can be exercised locally without a funded wallet. Fail-closed: it only
 * exists when ENVIRONMENT is explicitly "development" (set in .dev.vars),
 * so a deployment that forgets to configure ENVIRONMENT still 404s here.
 */
app.post('/api/board/:boardId/debug-message', async (c, next) => {
  if (c.env.ENVIRONMENT !== 'development') {
    return c.json({ error: 'Not found' }, 404);
  }
  return next();
});
app.post('/api/board/:boardId/debug-message', handleDebugMessage);

app.get('/api/board/:boardId/info', handleBoardInfo);
app.use('/api/board/:boardId/message', handleMessagePayment);
app.post('/api/board/:boardId/message', handleMessage);
app.get('/post/:boardId', handlePost);

app.onError((err, c) => {
  console.error('Unhandled error:', err);
  return c.json({ error: 'Internal server error' }, 500);
});

app.notFound((c) => c.json({ error: `Route not found: ${c.req.method} ${c.req.path}` }, 404));

export default { fetch: app.fetch };
export { BoardRoom } from './do/board-room';
