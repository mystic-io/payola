import type { BoardConfig, Message } from '../types';

// Note: BoardConfig / Message are imported for editor/type documentation
// only — the actual runtime page is a plain HTML string template with an
// inline <script type="module"> that speaks this same protocol shape at
// runtime (fetched from /api/board/:boardId/info and posted to
// /api/board/:boardId/message).
void (null as unknown as BoardConfig);
void (null as unknown as Message);

/**
 * Escapes a string for safe embedding inside HTML text/attribute content.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Escapes a string for safe embedding inside a single-quoted JS string
 * literal within an inline <script> block.
 */
function escapeJsString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/</g, '\\u003C')
    .replace(/>/g, '\\u003E');
}

/**
 * Renders the standalone "poster" page for a given board: a minimal form
 * where someone types a message, pays via x402 using a connected browser
 * wallet (MetaMask, Coinbase Wallet, etc. — window.ethereum), and posts it
 * to the board. On success the message appears live on the kiosk page via
 * the board's WebSocket broadcast.
 *
 * Function over polish: this page intentionally does not chase the kiosk's
 * retro visual treatment — it just needs to work reliably on a phone
 * browser with a wallet extension/app.
 *
 * Payment flow notes:
 * this page imports viem + the @x402 client packages directly from esm.sh
 * as native ES modules (no bundler, per project convention of "no build
 * pipeline" for Day 1/2 pages). This was verified safe: the dependency
 * chain for `@x402/fetch`, `@x402/core/client`, and `@x402/evm/exact/client`
 * does NOT pull in `@x402/extensions` (the package that requires Node's
 * `url` module / Workers `nodejs_compat`) — that package is only reachable
 * via `@x402/hono`, which this page does not import. Both the installed
 * package.json dependency graphs and the actual compiled ESM source
 * (including esm.sh's resolved module graph) were checked directly for
 * `node:` specifiers / Node builtins and none were found.
 */
export function renderPostPage(boardId: string): string {
  const safeBoardIdHtml = escapeHtml(boardId);
  const safeBoardIdJs = escapeJsString(boardId);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Post — ${safeBoardIdHtml}</title>
<style>
  * {
    box-sizing: border-box;
  }

  html, body {
    margin: 0;
    padding: 0;
    background: #121212;
    color: #eaeaea;
    font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  }

  #container {
    max-width: 480px;
    margin: 0 auto;
    padding: 24px 16px 48px 16px;
  }

  h1 {
    font-size: 1.3rem;
    margin: 0 0 4px 0;
  }

  .board-id {
    color: #999;
    font-size: 0.85rem;
    margin: 0 0 20px 0;
  }

  .board-id code {
    color: #ccc;
    background: #1e1e1e;
    padding: 2px 6px;
    border-radius: 4px;
  }

  textarea {
    width: 100%;
    min-height: 100px;
    resize: vertical;
    background: #1e1e1e;
    color: #eaeaea;
    border: 1px solid #333;
    border-radius: 6px;
    padding: 12px;
    font-size: 1rem;
    font-family: inherit;
  }

  textarea:focus {
    outline: none;
    border-color: #5b8dee;
  }

  #counter {
    text-align: right;
    font-size: 0.8rem;
    color: #888;
    margin-top: 4px;
  }

  #counter.over {
    color: #ff6b6b;
  }

  #hint {
    font-size: 0.8rem;
    color: #888;
    margin-top: 6px;
  }

  button {
    display: block;
    width: 100%;
    margin-top: 18px;
    padding: 14px;
    font-size: 1rem;
    font-weight: 600;
    border: none;
    border-radius: 6px;
    background: #5b8dee;
    color: #fff;
    cursor: pointer;
  }

  button:disabled {
    background: #37415a;
    color: #8891a8;
    cursor: not-allowed;
  }

  #status {
    margin-top: 16px;
    padding: 12px;
    border-radius: 6px;
    font-size: 0.9rem;
    line-height: 1.4;
    display: none;
    word-break: break-word;
  }

  #status.pending {
    display: block;
    background: rgba(91, 141, 238, 0.12);
    border: 1px solid rgba(91, 141, 238, 0.4);
    color: #a9c2f5;
  }

  #status.success {
    display: block;
    background: rgba(77, 255, 156, 0.1);
    border: 1px solid rgba(77, 255, 156, 0.4);
    color: #7fe8ac;
  }

  #status.error {
    display: block;
    background: rgba(255, 107, 107, 0.1);
    border: 1px solid rgba(255, 107, 107, 0.4);
    color: #ff9b9b;
  }
</style>
</head>
<body>
<div id="container">
  <h1>Post a Message</h1>
  <p class="board-id">Board: <code>${safeBoardIdHtml}</code></p>

  <textarea id="text" placeholder="Type your message..." rows="4"></textarea>
  <div id="counter">0 / &hellip;</div>
  <div id="hint">Loading board settings&hellip;</div>

  <button id="post-btn" disabled>Loading&hellip;</button>

  <div id="status"></div>
</div>

<script type="module">
import { wrapFetchWithPayment } from 'https://esm.sh/@x402/fetch@2.17.0';
import { x402Client } from 'https://esm.sh/@x402/core@2.17.0/client';
import { registerExactEvmScheme } from 'https://esm.sh/@x402/evm@2.17.0/exact/client';
import { createWalletClient, custom } from 'https://esm.sh/viem@2.54.1';

(function () {
  var BOARD_ID = '${safeBoardIdJs}';
  var API_BASE = '/api/board/' + BOARD_ID;
  var BASE_SEPOLIA_CHAIN_ID_HEX = '0x14a34'; // 84532
  var BASE_SEPOLIA_NETWORK = 'eip155:84532';

  var textEl = document.getElementById('text');
  var counterEl = document.getElementById('counter');
  var hintEl = document.getElementById('hint');
  var btnEl = document.getElementById('post-btn');
  var statusEl = document.getElementById('status');

  var maxLength = null;
  var minPaymentAmount = null;
  var busy = false;

  function setStatus(kind, message) {
    statusEl.className = kind || '';
    statusEl.textContent = message || '';
  }

  function clearStatus() {
    statusEl.className = '';
    statusEl.textContent = '';
  }

  function updateCounterAndButton() {
    var len = textEl.value.length;

    if (maxLength != null) {
      counterEl.textContent = len + ' / ' + maxLength;
      counterEl.className = len > maxLength ? 'over' : '';
    } else {
      counterEl.textContent = len + ' / \\u2026';
      counterEl.className = '';
    }

    var tooLong = maxLength != null && len > maxLength;
    var empty = len === 0;
    btnEl.disabled = busy || tooLong || empty || maxLength == null;
  }

  textEl.addEventListener('input', updateCounterAndButton);

  function loadInfo() {
    fetch(API_BASE + '/info')
      .then(function (res) {
        if (!res.ok) {
          throw new Error('status ' + res.status);
        }
        return res.json();
      })
      .then(function (info) {
        maxLength = info && typeof info.maxMessageLength === 'number' ? info.maxMessageLength : 120;
        minPaymentAmount = info && info.minPaymentAmount ? info.minPaymentAmount : null;

        textEl.setAttribute('maxlength', String(maxLength));
        btnEl.textContent = minPaymentAmount ? 'Pay $' + minPaymentAmount + ' & Post' : 'Pay & Post';
        hintEl.textContent = 'Max ' + maxLength + ' characters.' + (minPaymentAmount ? ' Payment required: $' + minPaymentAmount + '.' : '');
        updateCounterAndButton();
      })
      .catch(function (err) {
        hintEl.textContent = '';
        setStatus('error', 'Could not load board settings (' + (err && err.message ? err.message : 'unknown error') + '). Try reloading the page.');
      });
  }

  function ensureWallet() {
    if (typeof window.ethereum === 'undefined') {
      throw new Error('NO_WALLET');
    }
  }

  function isUserRejection(err) {
    if (!err) return false;
    if (err.code === 4001) return true;
    var msg = (err.message || '').toLowerCase();
    return msg.indexOf('reject') !== -1 || msg.indexOf('denied') !== -1 || msg.indexOf('user cancel') !== -1;
  }

  async function ensureBaseSepolia() {
    try {
      await window.ethereum.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: BASE_SEPOLIA_CHAIN_ID_HEX }],
      });
      return;
    } catch (switchError) {
      if (isUserRejection(switchError)) {
        throw new Error('CANCELLED');
      }
      // 4902 = chain not added to wallet yet; try adding it. Any other
      // failure here (or a failure below) is surfaced clearly rather than
      // silently continuing on the wrong network.
      try {
        await window.ethereum.request({
          method: 'wallet_addEthereumChain',
          params: [
            {
              chainId: BASE_SEPOLIA_CHAIN_ID_HEX,
              chainName: 'Base Sepolia',
              nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
              rpcUrls: ['https://sepolia.base.org'],
              blockExplorerUrls: ['https://sepolia.basescan.org'],
            },
          ],
        });
      } catch (addError) {
        if (isUserRejection(addError)) {
          throw new Error('CANCELLED');
        }
        throw new Error('CHAIN_SWITCH_FAILED');
      }
    }
  }

  function friendlyError(err) {
    var msg = err && err.message ? err.message : '';

    if (msg === 'NO_WALLET') {
      return 'No wallet found \\u2014 open this page in a wallet browser (e.g. MetaMask, Coinbase Wallet) or install a wallet extension.';
    }
    if (msg === 'CANCELLED' || isUserRejection(err)) {
      return 'Payment cancelled.';
    }
    if (msg === 'CHAIN_SWITCH_FAILED') {
      return 'Could not switch your wallet to the Base Sepolia testnet. Please switch networks manually in your wallet and try again.';
    }
    if (msg) {
      return msg;
    }
    return 'Something went wrong, try again.';
  }

  async function submit() {
    if (busy) return;

    var text = textEl.value;

    if (maxLength == null) {
      setStatus('error', 'Board settings have not loaded yet. Please wait a moment and try again.');
      return;
    }
    if (text.length === 0) {
      setStatus('error', 'Message cannot be empty.');
      return;
    }
    if (text.length > maxLength) {
      setStatus('error', 'Message is too long (max ' + maxLength + ' characters).');
      return;
    }

    busy = true;
    updateCounterAndButton();
    setStatus('pending', 'Connecting wallet\\u2026');

    try {
      ensureWallet();

      var walletClient = createWalletClient({ transport: custom(window.ethereum) });
      var addresses = await walletClient.requestAddresses();
      var address = addresses && addresses[0];
      if (!address) {
        throw new Error('No wallet address returned.');
      }

      setStatus('pending', 'Switching to Base Sepolia network\\u2026');
      await ensureBaseSepolia();

      var signer = {
        address: address,
        signTypedData: function (typedData) {
          var payload = { account: address };
          for (var key in typedData) {
            if (Object.prototype.hasOwnProperty.call(typedData, key)) {
              payload[key] = typedData[key];
            }
          }
          return walletClient.signTypedData(payload);
        },
      };

      var client = new x402Client();
      registerExactEvmScheme(client, { signer: signer, networks: [BASE_SEPOLIA_NETWORK] });
      var fetchWithPay = wrapFetchWithPayment(fetch, client);

      setStatus('pending', 'Waiting for payment signature\\u2026');

      var res = await fetchWithPay(API_BASE + '/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text }),
      });

      var data = null;
      try {
        data = await res.json();
      } catch (parseErr) {
        data = null;
      }

      if (res.ok) {
        setStatus('success', 'Posted! Your message will appear on the kiosk shortly.');
        textEl.value = '';
      } else {
        var serverMsg = data && (data.error || data.message);
        setStatus('error', serverMsg ? String(serverMsg) : 'Server error (status ' + res.status + '). Try again.');
      }
    } catch (err) {
      setStatus('error', friendlyError(err));
    } finally {
      busy = false;
      updateCounterAndButton();
    }
  }

  btnEl.addEventListener('click', function (e) {
    e.preventDefault();
    clearStatus();
    submit();
  });

  updateCounterAndButton();
  loadInfo();
})();
</script>
</body>
</html>`;
}
