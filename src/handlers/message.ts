/**
 * Real x402-gated POST /api/board/:boardId/message endpoint.
 *
 * STRUCTURE:
 *   This file exports TWO functions that must be registered as a pair, in this
 *   exact order, on the SAME path (see src/index.ts):
 *
 *     app.use('/api/board/:boardId/message', handleMessagePayment);
 *     app.post('/api/board/:boardId/message', handleMessage);
 *
 *   `handleMessagePayment` is a Hono middleware that builds a fresh, per-request
 *   x402 payment gate (price depends on the board's `minPaymentAmount`, which
 *   is only known after fetching the board's config from its Durable Object)
 *   and delegates to `next()`. `@x402/hono`'s `paymentMiddleware` requires the
 *   real Hono `next` callback (not a substitute) because it inspects/replaces
 *   `c.res` after `next()` resolves in order to attach settlement headers —
 *   so the two-function split isn't optional stylistic choice, it's required
 *   by how the SDK's control flow works. `handleMessage` is the downstream
 *   handler that actually stores the paid message via the BoardRoom DO; it
 *   only ever runs once payment has been verified.
 *
 * WHY THIS ROUTE-KEY FORMAT ("POST /api/board/:boardId/message" — a literal
 * Hono-style pattern, not the resolved `c.req.path`):
 *   Read `@x402/hono`'s and `@x402/core`'s compiled JS (parseRoutePattern in
 *   node_modules/@x402/core/dist/cjs/server/index.js). Route pattern strings
 *   are compiled with `:name` and `[name]` segments turned into `[^/]+`
 *   regex groups, exactly like Hono's own router — so a literal pattern
 *   string works directly and doesn't need per-request customization. Using
 *   the literal pattern (rather than interpolating the actual resolved
 *   `c.req.path`, e.g. "/api/board/demo1/message") is deliberately safer:
 *   if a boardId ever contained characters that are regex-special to
 *   parseRoutePattern (`:`, `[`, `]`, `*`), interpolating the resolved path
 *   into the pattern string would corrupt the compiled matcher. The static
 *   pattern sidesteps that entirely and is still re-matched against the
 *   live request under the hood, so it's both simpler and more correct.
 *
 * WHY paidAmount/txRef ARE COMPUTED THE WAY THEY ARE:
 *   `paidAmount` is simply `config.minPaymentAmount` — we already required
 *   exactly that price to reach the handler at all.
 *   `txRef`: investigated whether the resource server exposes a real
 *   post-settlement transaction hash we could thread into the stored
 *   Message. It does — `x402ResourceServer.onAfterSettle` fires with a
 *   `SettleResultContext` whose `result.transaction` is the actual on-chain
 *   tx hash (see `@x402/core`'s SettleResponse type: `{ transaction: string,
 *   network, payer, ... }`). BUT: tracing `@x402/hono`'s compiled
 *   `paymentMiddlewareFromHTTPServer` (dist/cjs/index.js) shows the order is
 *   strictly verify -> `await next()` (our handler runs and returns its
 *   response) -> THEN `processSettlement()` (which is what fires
 *   onAfterSettle) -> response headers patched with the settlement result.
 *   That means the real tx hash is only known strictly AFTER our handler has
 *   already built and returned the DO-store response — it cannot be
 *   threaded into the same DO write without either (a) reimplementing the
 *   verify/next/settle control flow ourselves instead of using the
 *   library's `paymentMiddleware` helper, or (b) adding a follow-up
 *   "amend this message's txRef" capability to the BoardRoom DO. Both are
 *   out of scope here (over-engineering for (a); board-room.ts is owned by
 *   another task for (b)). So this file uses the documented fallback: a
 *   SHA-256 hash (first 24 hex chars) of the incoming, already-verified
 *   `X-PAYMENT` / `payment-signature` header value, prefixed `x402-`. This
 *   is a deterministic reference to the specific verified payment
 *   authorization the client submitted — NOT the on-chain settlement
 *   transaction hash. It is logged (see `onAfterSettle` below) purely for
 *   debugging visibility, but is not written back into the stored message.
 *   This is a best-effort, prototype-scope reference; a future task could
 *   extend the DO with an update-by-id call to backfill the real tx hash
 *   once settlement completes.
 *
 * NETWORK: Base Sepolia testnet (`eip155:84532` / viem's `baseSepolia`), not
 * mainnet — this is a prototype, not handling real funds.
 *
 * STATUS: verified end-to-end against a live Base Sepolia payment (real
 * wallet -> verify -> settle on-chain -> DO store -> kiosk broadcast). The
 * verify -> next() -> settle ordering described above matches observed live
 * behavior.
 */

import type { Context, Next } from 'hono';
import { paymentMiddleware, x402ResourceServer } from '@x402/hono';
import { ExactEvmScheme } from '@x402/evm/exact/server';
import { x402Facilitator } from '@x402/core/facilitator';
import { registerExactEvmScheme as registerFacilitatorEvm } from '@x402/evm/exact/facilitator';
import { toFacilitatorEvmSigner } from '@x402/evm';
import { createWalletClient, http, publicActions } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import type { BoardConfig, Env, Message } from '../types';

const NETWORK = 'eip155:84532' as const; // Base Sepolia
const ROUTE_PATTERN = '/api/board/:boardId/message';
const BASE_SEPOLIA_RPC = 'https://sepolia.base.org';

// Per-request side channel from handleMessagePayment -> handleMessage. Keyed
// by the raw Request object (unique per in-flight request), so concurrent
// requests in the same isolate can't collide. Avoids relying on Hono
// Context `Variables` typing being shared across the two exported handlers.
// Carries the already-validated message text alongside the board config so
// the downstream handler never re-parses the body.
interface PendingPost {
  config: BoardConfig;
  text: string;
}
const pendingPosts = new WeakMap<Request, PendingPost>();

/**
 * Fetches the board's config from its BoardRoom DO via a plain GET request
 * (the DO's GET-info branch), reusing the idFromName/get/X-Board-Id pattern
 * already used by ws.ts / debug-message.ts / board-info.ts.
 */
async function fetchBoardConfig(c: Context<{ Bindings: Env }>, boardId: string): Promise<BoardConfig> {
  const doId = c.env.BOARD_ROOM.idFromName(boardId);
  const stub = c.env.BOARD_ROOM.get(doId);

  const configRequest = new Request(c.req.url, {
    method: 'GET',
    headers: { 'X-Board-Id': boardId },
  });

  const response = await stub.fetch(configRequest);
  if (!response.ok) {
    throw new Error(`Board config fetch failed with status ${response.status}`);
  }
  return (await response.json()) as BoardConfig;
}

/**
 * Best-effort, non-authoritative reference for the stored Message's txRef.
 * See the file-level comment for why the real on-chain settlement tx hash
 * isn't available at this point in the request lifecycle.
 */
async function computeFallbackTxRef(c: Context<{ Bindings: Env }>): Promise<string> {
  const paymentHeader = c.req.header('X-PAYMENT') ?? c.req.header('payment-signature');
  if (!paymentHeader) {
    return `x402-verified-${Date.now()}`;
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(paymentHeader));
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `x402-${hex.slice(0, 24)}`;
}

/**
 * x402 payment-gating middleware for POST /api/board/:boardId/message.
 * Must be registered via `app.use(...)` on the same path as `handleMessage`,
 * ahead of it in Hono's middleware chain (Hono runs app.use before app.post
 * for a matched path automatically when both are registered for that path).
 */
export async function handleMessagePayment(
  c: Context<{ Bindings: Env }>,
  next: Next
): Promise<Response | void> {
  const boardId = c.req.param('boardId');
  if (!boardId) {
    return c.json({ error: 'Missing boardId' }, 400);
  }

  if (!c.env.X402_PAY_TO) {
    console.error('X402_PAY_TO is not configured');
    return c.json({ error: 'Payment configuration error' }, 500);
  }
  if (!c.env.WALLET_MNEMONIC) {
    console.error('WALLET_MNEMONIC is not configured');
    return c.json({ error: 'Payment configuration error' }, 500);
  }

  let config: BoardConfig;
  try {
    config = await fetchBoardConfig(c, boardId);
  } catch (err) {
    console.error('Failed to load board config for payment gating:', err);
    return c.json({ error: 'Failed to load board configuration' }, 500);
  }

  // Validate the request body BEFORE constructing the payment gate, so an
  // invalid message (bad JSON, empty, over-length) is rejected with a 400
  // and never produces a 402 payment prompt — previously a poster could be
  // charged (payment settled) for a message the DO then rejected. Consuming
  // the JSON body here is safe: Hono caches the parsed body on the context,
  // and x402's exact-EVM verification reads only the X-PAYMENT header.
  let text: string;
  try {
    const body = (await c.req.json()) as { text?: unknown };
    if (typeof body.text !== 'string') {
      return c.json({ error: 'Missing or invalid "text" field' }, 400);
    }
    text = body.text;
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }
  if (text.trim().length === 0) {
    return c.json({ error: 'Message text cannot be empty' }, 400);
  }
  if (text.length > config.maxMessageLength) {
    return c.json({ error: `Message text exceeds max length of ${config.maxMessageLength}` }, 400);
  }

  pendingPosts.set(c.req.raw, { config, text });

  const account = mnemonicToAccount(c.env.WALLET_MNEMONIC);
  const combinedClient = createWalletClient({
    account,
    chain: baseSepolia,
    transport: http(BASE_SEPOLIA_RPC),
  }).extend(publicActions);
  // `combinedClient` (viem WalletClient+PublicClient) doesn't structurally
  // match @x402/evm's FacilitatorEvmSigner interface closely enough for TS
  // to accept a direct call, though it satisfies the runtime contract —
  // cast through `any` rather than fighting viem/x402's type overlap here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const signer = toFacilitatorEvmSigner(combinedClient as any);

  const localFacilitator = new x402Facilitator();
  registerFacilitatorEvm(localFacilitator, { signer, networks: NETWORK });
  localFacilitator.onVerifyFailure(async (ctx) => {
    console.error('x402 verify failed:', ctx.error);
  });
  localFacilitator.onSettleFailure(async (ctx) => {
    console.error('x402 settle failed:', ctx.error);
  });

  // x402ResourceServer's constructor type expects a FacilitatorClient
  // (fetch-based HTTP client shape); x402Facilitator is the in-process
  // facilitator implementation and satisfies the runtime contract but not
  // the same TS interface — same `any`-cast rationale as above.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const resourceServer = new x402ResourceServer(localFacilitator as any).register(NETWORK, new ExactEvmScheme());
  // Informational only — fires after our handler has already responded (see
  // file-level comment); logged for debugging, not written into the DO.
  resourceServer.onAfterSettle(async (ctx) => {
    console.log('x402 settlement completed:', {
      boardId,
      transaction: ctx.result.transaction,
      network: ctx.result.network,
      payer: ctx.result.payer,
    });
  });

  const price = `$${config.minPaymentAmount}`;
  const middleware = paymentMiddleware(
    {
      [`POST ${ROUTE_PATTERN}`]: {
        accepts: { scheme: 'exact', price, network: NETWORK, payTo: c.env.X402_PAY_TO },
        description: `Post a message to Payola board ${boardId}`,
      },
    },
    resourceServer
  );

  return middleware(c, next);
}

/**
 * Stores the paid message via the BoardRoom DO. Only runs once
 * `handleMessagePayment` has verified payment and called `next()`. Requires
 * `handleMessagePayment` to have run first on the same request (enforced by
 * the pendingBoardConfig lookup below).
 */
export async function handleMessage(c: Context<{ Bindings: Env }>): Promise<Response> {
  const boardId = c.req.param('boardId');
  if (!boardId) {
    return c.json({ error: 'Missing boardId' }, 400);
  }

  const pending = pendingPosts.get(c.req.raw);
  if (!pending) {
    console.error('handleMessage invoked without handleMessagePayment having run first');
    return c.json({ error: 'Payment gating was not applied to this request' }, 500);
  }
  pendingPosts.delete(c.req.raw);
  const { config, text } = pending;

  const txRef = await computeFallbackTxRef(c);

  const doId = c.env.BOARD_ROOM.idFromName(boardId);
  const stub = c.env.BOARD_ROOM.get(doId);

  const storeBody: Pick<Message, 'text' | 'paidAmount' | 'txRef'> = {
    text,
    paidAmount: config.minPaymentAmount,
    txRef,
  };

  const forwardedRequest = new Request(c.req.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Board-Id': boardId },
    body: JSON.stringify(storeBody),
  });

  const doResponse = await stub.fetch(forwardedRequest);
  // IMPORTANT: don't return doResponse directly. Responses obtained via
  // fetch()/stub.fetch() have immutable headers in the Workers runtime, but
  // @x402/hono's paymentMiddleware mutates this handler's response headers
  // in place (`res.headers.set(...)`) after next() resolves, to attach
  // settlement info. Returning the DO response as-is causes that mutation to
  // throw "TypeError: Can't modify immutable headers", which the middleware
  // catches and turns into a 402 — even though payment settlement and the
  // DO write both already succeeded. Wrapping in `new Response(...)` yields
  // a fresh, mutable Headers instance.
  return new Response(doResponse.body, {
    status: doResponse.status,
    statusText: doResponse.statusText,
    headers: doResponse.headers,
  });
}
