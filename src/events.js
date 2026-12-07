/**
 * Server-Sent Events hub. SSE keeps the dashboard instantly up to date with
 * one long-lived HTTP connection per tab and zero client dependencies.
 *
 * Events are not replayed. If a client reconnects, it refetches the current
 * state, which also covers the gap while disconnected.
 */
export class EventHub {
  constructor() {
    this.clients = new Set();
    this.heartbeat = setInterval(() => this.#ping(), 20_000);
    this.heartbeat.unref?.();
  }

  connect(req, res) {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const client = { res };
    this.clients.add(client);

    const cleanup = () => {
      if (!this.clients.has(client)) return;
      this.clients.delete(client);
      try {
        res.end();
      } catch {
        // The socket is already gone.
      }
    };

    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('error', cleanup);

    // Retry hint, then an initial event. The client treats `hello` as a
    // no-op but it flushes proxies and confirms the stream is alive.
    res.write('retry: 3000\n\n');
    res.write(`data: ${JSON.stringify({ type: 'hello', now: new Date().toISOString() })}\n\n`);
  }

  broadcast(payload) {
    if (this.clients.size === 0) return;
    const frame = `data: ${JSON.stringify(payload)}\n\n`;

    for (const client of this.clients) {
      try {
        client.res.write(frame);
      } catch {
        this.clients.delete(client);
        try {
          client.res.end();
        } catch {
          // Ignore.
        }
      }
    }
  }

  #ping() {
    for (const client of this.clients) {
      try {
        client.res.write(': keep-alive\n\n');
      } catch {
        this.clients.delete(client);
      }
    }
  }

  close() {
    clearInterval(this.heartbeat);
    for (const client of this.clients) {
      try {
        client.res.end();
      } catch {
        // Ignore.
      }
    }
    this.clients.clear();
  }
}
