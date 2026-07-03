import type { Message, WsServerMessage } from '../types';

// Note: WsServerMessage / Message are imported for editor/type documentation
// only — the actual runtime page is a plain HTML string template with an
// inline <script> that speaks this same protocol shape at runtime.
void (null as unknown as WsServerMessage);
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
 * Renders the standalone kiosk display page for a given board.
 *
 * The page is a fully self-contained HTML document: inline <style>,
 * inline <script>, no external assets, no build step. It opens a
 * read-only WebSocket to /ws/:boardId and renders the pairing code plus
 * a live-appending message feed per the WsServerMessage protocol
 * defined in src/types.ts.
 */
export function renderKioskPage(boardId: string): string {
  const safeBoardIdHtml = escapeHtml(boardId);
  const safeBoardIdJs = escapeJsString(boardId);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<title>Payola Kiosk — ${safeBoardIdHtml}</title>
<style>
  :root {
    --bg: #060a08;
    --led: #39ff88;
    --led-soft: #4dff9c;
    --led-dim: #1f3b2c;
    --led-glow: rgba(57, 255, 136, 0.55);
    --text-dim: #5c7a6a;
    --text-dimmer: #3c4f45;
  }

  * {
    box-sizing: border-box;
  }

  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: var(--bg);
    color: #e8e8e8;
    font-family: 'Consolas', 'Menlo', 'Courier New', ui-monospace, monospace;
    letter-spacing: 0.02em;
    overflow: hidden;
  }

  #frame {
    position: relative;
    width: 100vw;
    height: 100dvh;
    height: 100vh;
    display: flex;
    flex-direction: column;
  }

  /* CRT texture: faint horizontal scanlines + edge vignette, purely
     decorative and non-interactive. */
  #scanlines {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 5;
    background: repeating-linear-gradient(
      to bottom,
      rgba(0, 0, 0, 0) 0px,
      rgba(0, 0, 0, 0) 1px,
      rgba(0, 0, 0, 0.32) 2px,
      rgba(0, 0, 0, 0) 3px
    );
    mix-blend-mode: multiply;
    opacity: 0.45;
  }

  #vignette {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 4;
    background: radial-gradient(ellipse at center, rgba(0, 0, 0, 0) 55%, rgba(0, 0, 0, 0.6) 100%);
  }

  #pairing-corner {
    position: absolute;
    top: 16px;
    right: 20px;
    font-size: 1.1rem;
    letter-spacing: 0.15em;
    color: var(--led-soft);
    background: rgba(0, 0, 0, 0.65);
    border: 1px solid var(--led-dim);
    box-shadow: 0 0 14px rgba(57, 255, 136, 0.15), inset 0 0 8px rgba(0, 0, 0, 0.6);
    padding: 6px 14px;
    border-radius: 3px;
    z-index: 10;
    display: none;
    text-shadow: 0 0 8px rgba(77, 255, 156, 0.45);
  }

  #pairing-corner .label {
    color: var(--text-dim);
    font-size: 0.65rem;
    display: block;
    letter-spacing: 0.2em;
    text-shadow: none;
  }

  #waiting-state {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    padding: 24px;
  }

  #waiting-state .label {
    color: var(--text-dim);
    font-size: 1.2rem;
    letter-spacing: 0.25em;
    margin-bottom: 28px;
    text-transform: uppercase;
  }

  #waiting-state .code-badge {
    border: 2px solid var(--led-dim);
    border-radius: 8px;
    padding: 0.4em 0.7em;
    background: rgba(57, 255, 136, 0.04);
    box-shadow: 0 0 40px rgba(57, 255, 136, 0.12), inset 0 0 30px rgba(0, 0, 0, 0.5);
  }

  #waiting-state .code {
    font-size: min(18vw, 9rem);
    font-weight: bold;
    color: var(--led);
    letter-spacing: 0.12em;
    text-shadow: 0 0 12px rgba(57, 255, 136, 0.75), 0 0 36px rgba(57, 255, 136, 0.4);
  }

  #waiting-state .hint {
    margin-top: 28px;
    color: var(--text-dimmer);
    font-size: 1rem;
    letter-spacing: 0.1em;
  }

  #feed {
    flex: 1;
    display: none;
    flex-direction: column;
    overflow-y: auto;
    padding: 72px 32px 32px 32px;
    gap: 16px;
  }

  .msg {
    border-left: 4px solid var(--led);
    padding: 10px 16px;
    background: rgba(57, 255, 136, 0.05);
    font-size: clamp(1.2rem, 3vw, 2rem);
    line-height: 1.4;
    letter-spacing: 0.01em;
    word-break: break-word;
  }

  .msg .meta {
    display: block;
    font-size: 0.6em;
    color: var(--text-dim);
    margin-top: 6px;
    letter-spacing: 0.08em;
  }

  /* New-arrival "ticker push": slides up into place while the
     background briefly flashes and fades, like a fresh line lighting
     up on an LED board. */
  @keyframes msg-slide-in {
    from {
      opacity: 0;
      transform: translateY(28px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  @keyframes msg-flash {
    0% {
      background: rgba(57, 255, 136, 0.38);
      box-shadow: 0 0 22px var(--led-glow), inset 0 0 14px rgba(57, 255, 136, 0.3);
    }
    100% {
      background: rgba(57, 255, 136, 0.05);
      box-shadow: none;
    }
  }

  .msg.msg-enter {
    animation: msg-slide-in 360ms ease-out, msg-flash 1200ms ease-out;
  }

  #status {
    position: absolute;
    bottom: 10px;
    left: 16px;
    font-size: 0.7rem;
    color: var(--text-dimmer);
    z-index: 10;
  }
</style>
</head>
<body>
<div id="scanlines"></div>
<div id="vignette"></div>
<div id="frame">
  <div id="pairing-corner">
    <span class="label">PAIR</span>
    <span id="pairing-corner-code">------</span>
  </div>

  <div id="waiting-state">
    <div class="label">Scan / Enter Pairing Code To Post</div>
    <div class="code-badge"><div class="code" id="pairing-code-large">------</div></div>
    <div class="hint">Waiting for the first message&hellip;</div>
  </div>

  <div id="feed"></div>

  <div id="status">connecting&hellip;</div>
</div>

<script>
(function () {
  var feedEl = document.getElementById('feed');
  var waitingEl = document.getElementById('waiting-state');
  var pairingLargeEl = document.getElementById('pairing-code-large');
  var pairingCornerEl = document.getElementById('pairing-corner');
  var pairingCornerCodeEl = document.getElementById('pairing-corner-code');
  var statusEl = document.getElementById('status');

  var hasMessages = false;

  function setPairingCode(code) {
    pairingLargeEl.textContent = code;
    pairingCornerCodeEl.textContent = code;
    pairingCornerEl.style.display = 'block';
  }

  function showFeed() {
    if (hasMessages) return;
    hasMessages = true;
    waitingEl.style.display = 'none';
    feedEl.style.display = 'flex';
  }

  function showWaiting() {
    hasMessages = false;
    waitingEl.style.display = 'flex';
    feedEl.style.display = 'none';
  }

  function renderMessage(message, animate) {
    var el = document.createElement('div');
    el.className = animate ? 'msg msg-enter' : 'msg';

    var textEl = document.createElement('div');
    textEl.textContent = message && message.text ? message.text : '';
    el.appendChild(textEl);

    if (message && message.timestamp) {
      var metaEl = document.createElement('span');
      metaEl.className = 'meta';
      var d = new Date(message.timestamp);
      metaEl.textContent = d.toLocaleTimeString();
      el.appendChild(metaEl);
    }

    if (animate) {
      // Drop the animation class once it's done so the element settles
      // into its normal resting style (and so re-layout/scroll doesn't
      // ever replay it). Purely cosmetic bookkeeping.
      el.addEventListener('animationend', function () {
        el.classList.remove('msg-enter');
      });
    }

    feedEl.appendChild(el);
    feedEl.scrollTop = feedEl.scrollHeight;
  }

  function renderInit(data) {
    setPairingCode(data.pairingCode || '------');

    feedEl.innerHTML = '';
    var messages = Array.isArray(data.messages) ? data.messages : [];

    if (messages.length === 0) {
      showWaiting();
    } else {
      showFeed();
      for (var i = 0; i < messages.length; i++) {
        renderMessage(messages[i], false);
      }
    }
  }

  function connect() {
    var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    var url = proto + location.host + '/ws/${safeBoardIdJs}';
    var ws = new WebSocket(url);

    ws.onopen = function () {
      statusEl.textContent = 'connected';
    };

    ws.onmessage = function (event) {
      var data;
      try {
        data = JSON.parse(event.data);
      } catch (e) {
        return;
      }

      if (!data || !data.type) return;

      if (data.type === 'init') {
        renderInit(data);
      } else if (data.type === 'message') {
        showFeed();
        renderMessage(data.message, true);
      }
    };

    ws.onclose = function () {
      statusEl.textContent = 'disconnected — retrying\\u2026';
      setTimeout(connect, 2000);
    };

    ws.onerror = function () {
      ws.close();
    };
  }

  connect();
})();
</script>
</body>
</html>`;
}
