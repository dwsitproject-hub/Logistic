import http from 'http';
import net from 'net';
import { describe, expect, it } from 'vitest';
import { applyHttpKeepAlive, parseKeepAliveMs } from './httpKeepAlive';

describe('parseKeepAliveMs', () => {
  it('reads a plain number of milliseconds', () => {
    expect(parseKeepAliveMs('65000')).toBe(65000);
    expect(parseKeepAliveMs(' 65000 ')).toBe(65000);
  });

  it('keeps the default (null) when the setting is absent, empty or unusable', () => {
    for (const raw of [undefined, '', '0', 'abc', '-5', '65s', '1.5', '999', '600001']) {
      expect(parseKeepAliveMs(raw)).toBeNull();
    }
  });
});

describe('applyHttpKeepAlive', () => {
  it('leaves Node defaults alone when HTTP_KEEPALIVE_TIMEOUT_MS is not set', () => {
    const server = { keepAliveTimeout: 5000, headersTimeout: 60000 };
    expect(applyHttpKeepAlive(server, {})).toBeNull();
    expect(server).toEqual({ keepAliveTimeout: 5000, headersTimeout: 60000 });
  });

  it('sets the idle timeout and keeps headersTimeout above it', () => {
    const server = { keepAliveTimeout: 5000, headersTimeout: 60000 };
    expect(applyHttpKeepAlive(server, { HTTP_KEEPALIVE_TIMEOUT_MS: '65000' })).toBe(65000);
    expect(server.keepAliveTimeout).toBe(65000);
    expect(server.headersTimeout).toBe(66000);
  });

  it('does not lower a headersTimeout that is already higher', () => {
    const server = { keepAliveTimeout: 5000, headersTimeout: 120000 };
    applyHttpKeepAlive(server, { HTTP_KEEPALIVE_TIMEOUT_MS: '65000' });
    expect(server.headersTimeout).toBe(120000);
  });

  it('really changes when an idle connection is closed (a real server, short times)', async () => {
    const closedAfter = async (env: NodeJS.ProcessEnv): Promise<number> => {
      const server = http.createServer((_req, res) => res.end('ok'));
      server.keepAliveTimeout = 300; // stands in for Node's 5 s default
      applyHttpKeepAlive(server, env);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as net.AddressInfo).port;
      const idleMs = await new Promise<number>((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1');
        let answeredAt = 0;
        socket.on('connect', () => socket.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: keep-alive\r\n\r\n'));
        socket.on('data', () => { if (!answeredAt) answeredAt = Date.now(); });
        socket.on('end', () => resolve(Date.now() - answeredAt));
        socket.on('error', reject);
      });
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      return idleMs;
    };

    const withoutSetting = await closedAfter({});
    const withSetting = await closedAfter({ HTTP_KEEPALIVE_TIMEOUT_MS: '3000' });
    // Node closes at keepAliveTimeout + ~1 s (its own buffer), so 300 -> ~1.3 s and 3000 -> ~4 s.
    expect(withoutSetting).toBeLessThan(2000);
    expect(withSetting).toBeGreaterThan(2500);
  }, 15_000);
});
