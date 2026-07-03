# Payola

A pay-per-post public bulletin board built on Cloudflare Workers. Pay a small amount via [x402](https://github.com/x402-foundation/x402), type a message, and watch it appear live on a paired kiosk display.

## How it works

1. Open `/kiosk/:boardId` fullscreen on a tablet/TV browser — it shows a pairing code and a live, empty message feed.
2. Open `/post/:boardId` on a phone (or any browser with a crypto wallet) — type a short message and tap "Pay & Post."
3. Approve the payment in your wallet. The message appears on the kiosk within about a second.

That's the whole product.

## Tech stack

- **Cloudflare Workers** + **Hono** — HTTP routing
- **Durable Objects** — one `BoardRoom` instance per board; holds the WebSocket connections, pairing code, and message history (capped at the last 50 messages) — no external database
- **x402** (`@x402/core`, `@x402/evm`, `@x402/hono`, `@x402/fetch`) — payment gating on the post endpoint, currently targeting **Base Sepolia testnet**
- **viem** — wallet/signing on both the client (browser wallet adapter) and server (embedded facilitator)
- Plain HTML/vanilla JS for both frontend pages — no build pipeline. The poster page loads its wallet/payment libraries live from `esm.sh` at runtime.

## Architecture

```
Poster (phone browser)                Kiosk (tablet/TV browser)
        │                                       │
        │ POST /api/board/:id/message           │ WS /ws/:id
        │ (x402-gated)                          │
        ▼                                       ▼
   ┌─────────────────── Cloudflare Worker (Hono) ───────────────────┐
   │   routes → forwards to Durable Object stub for boardId          │
   └───────────────────────────┬─────────────────────────────────────┘
                                ▼
                    ┌─────────────────────┐
                    │  BoardRoom (DO)      │
                    │  - pairing code      │
                    │  - connected sockets │
                    │  - message queue     │
                    └─────────────────────┘
                                │
                    broadcasts new message to
                    all connected kiosk sockets
```

One Durable Object = one board. Different `boardId`s are fully isolated (own pairing code, own message history, own price).

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/kiosk/:boardId` | Kiosk display page |
| GET | `/post/:boardId` | Poster form page |
| GET | `/ws/:boardId` | WebSocket upgrade → `BoardRoom` DO |
| GET | `/api/board/:boardId/info` | Returns board config (min payment, char limit) |
| POST | `/api/board/:boardId/message` | x402-gated. `{ text: string }` → on verified payment, stores + broadcasts the message |
| POST | `/api/board/:boardId/debug-message` | Dev-only — exists only when `ENVIRONMENT="development"` (set in `.dev.vars`); 404s everywhere else. Bypasses payment — for local testing without a funded wallet |

Boards are lazily created — the first request for a new `boardId` initializes its config with defaults (`minPaymentAmount: "0.01"`, `maxMessageLength: 120`, a random 6-character pairing code).

## Setup

```bash
npm install
cp .dev.vars.example .dev.vars   # then fill in real values, see below
npm run dev                      # wrangler dev --local
```

### Environment variables (`.dev.vars`)

| Variable | Purpose |
|---|---|
| `WALLET_MNEMONIC` | Seed phrase for the embedded facilitator wallet — signs/settles payments on Base Sepolia. Needs testnet ETH for gas. |
| `X402_PAY_TO` | Address that receives payouts. Can be the same address as the facilitator wallet. |
| `ENVIRONMENT` | `development` in `.dev.vars` — enables the debug (payment-bypass) route. Deployed Workers get `production` from `wrangler.toml` `[vars]`. |

Use a **fresh testnet-only wallet** — never a mainnet-funded one. Fund it with Base Sepolia ETH (gas) and, if `X402_PAY_TO` differs from the facilitator address, Base Sepolia USDC, via a faucet.

To actually post from `/post/:boardId`, you (the poster) need a **separate** wallet — a browser extension like MetaMask or Coinbase Wallet, connected to a Base Sepolia account funded with testnet USDC.

### Scripts

- `npm run dev` — local dev server (`wrangler dev --local`)
- `npm run deploy` — deploy to Cloudflare (`wrangler deploy --env production`)
- `npm run typecheck` — `tsc --noEmit`
- `npm run lint` — eslint
- `npm test` — vitest

## Deployment

Secrets live in Cloudflare, not `wrangler.toml`. One-time setup, then deploy:

```bash
npx wrangler login                        # if not already authenticated
npx wrangler secret put WALLET_MNEMONIC   # paste the facilitator seed phrase
npx wrangler secret put X402_PAY_TO       # paste the payout address
npm run deploy                            # wrangler deploy
```

Notes:
- `ENVIRONMENT="production"` is set via `[vars]` in `wrangler.toml`, which disables the debug route (it's fail-closed anyway — it only exists when `ENVIRONMENT` is exactly `development`).
- The Durable Object migration (`v1`, SQLite-backed `BoardRoom`) is applied automatically on first deploy.
- The deployed Worker still targets **Base Sepolia testnet** — real wallets on mainnet won't be able to pay. See the mainnet note under Known limitations before pointing real users at it.

## Known limitations / non-goals

This is a working prototype, not a production system:
- No auth — payment is the only gate.
- No external database — all state lives in Durable Object storage (messages capped at the last 50, oldest dropped).
- No rate limiting beyond whatever friction x402 payments naturally add.
- Base Sepolia testnet only, by design — swapping to Base Mainnet means changing `eip155:84532` → `eip155:8453` and the corresponding viem chain in `src/handlers/message.ts` and the poster page's client script.

## Project structure

```
src/
  index.ts              Hono app, route registration, Worker entrypoint
  types.ts              Shared types (Env, BoardConfig, Message, WS protocol)
  do/board-room.ts       BoardRoom Durable Object
  handlers/              Route handlers (kiosk, ws, board-info, message, post, debug-message)
  pages/                 Server-rendered HTML pages (kiosk.ts, post.ts)
```
