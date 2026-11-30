import type { HttpAdapterHost } from '@nestjs/core';
import { createServer } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { HttpDrain } from './http-drain';

describe('HttpDrain', () => {
  it('leaves a new connection alone while the server still accepts requests', async () => {
    const server = createServer((_req, res) => res.end('answered'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const drain = new HttpDrain({
      httpAdapter: { getHttpServer: () => server },
    } as unknown as HttpAdapterHost);
    const { port } = server.address() as AddressInfo;

    drain.beforeApplicationShutdown();
    try {
      const socket = await new Promise<Socket>((resolve) => {
        const opening = connect(port, '127.0.0.1', () => resolve(opening));
      });
      // Listening from the start: a swept socket must fail the test at once, not time it out.
      const answer = new Promise<string>((resolve) => {
        let text = '';
        socket.on('data', (chunk) => (text += chunk));
        socket.on('error', () => {});
        socket.on('close', () => resolve(text));
      });
      await sleep(300); // several sweeps, before the request bytes arrive
      socket.write('GET / HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\r\n');
      expect(await answer).toContain('answered');
    } finally {
      drain.onApplicationShutdown();
      server.close();
    }
  });
});
