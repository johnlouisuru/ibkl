// WebSocket connection with automatic reconnect. The server keeps a player's
// stats for the rest of the match if the phone briefly loses signal.

export class Net {
  constructor({ onMessage, onStatus }) {
    this.onMessage = onMessage;
    this.onStatus = onStatus || (() => {});
    this.ws = null;
    this.joinMsg = null;
    this.retry = 0;
    this.closedByUser = false;
    this.rtt = 0;
    this.clockOffset = 0; // serverNow - localNow
    this.pingTimer = null;
  }

  connect(joinMsg) {
    this.joinMsg = joinMsg;
    this.closedByUser = false;
    this.open();
  }

  open() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    this.ws = ws;
    this.onStatus('connecting');

    ws.onopen = () => {
      this.retry = 0;
      this.onStatus('online');
      this.send(this.joinMsg);
      this.ping();
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.ping(), 3000);
    };
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.t === 'pong') {
        const t = performance.now();
        this.rtt = t - msg.ts;
        this.clockOffset = msg.serverNow - (Date.now() - this.rtt / 2);
        return;
      }
      if (msg.serverNow || msg.room?.serverNow) {
        // Coarse clock sync for countdowns until the first pong arrives.
        if (!this.rtt) this.clockOffset = (msg.serverNow || msg.room.serverNow) - Date.now();
      }
      this.onMessage(msg);
    };
    ws.onclose = () => {
      clearInterval(this.pingTimer);
      if (this.ws !== ws) return;
      if (this.closedByUser) return this.onStatus('offline');
      this.onStatus('reconnecting');
      const delay = Math.min(5000, 400 * 2 ** this.retry++);
      setTimeout(() => this.open(), delay);
    };
  }

  ping() {
    this.send({ t: 'ping', ts: performance.now() });
  }

  serverNow() {
    return Date.now() + this.clockOffset;
  }

  send(msg) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  close() {
    this.closedByUser = true;
    this.send({ t: 'leave' });
    clearInterval(this.pingTimer);
    this.ws?.close();
  }
}
