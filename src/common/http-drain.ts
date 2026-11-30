import { BeforeApplicationShutdown, Injectable, OnApplicationShutdown } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { Server } from 'node:http';

const SWEEP_MS = 100;

// Closing the HTTP server waits for open connections. Node closes the ones that are idle at that
// moment, but a keep-alive connection that was busy then stays open for another keep-alive timeout
// (about 6 s of Docker's 10). So while shutting down, idle connections are closed as they appear.
// Connections with a request in progress are never touched. The sweep waits until the server has
// stopped listening: before that, "idle" also covers a connection whose request is still on its way.
@Injectable()
export class HttpDrain implements BeforeApplicationShutdown, OnApplicationShutdown {
  private timer?: NodeJS.Timeout;

  constructor(private readonly host: HttpAdapterHost) {}

  beforeApplicationShutdown(): void {
    const server: Server | undefined = this.host.httpAdapter?.getHttpServer();
    if (!server) return;
    this.timer = setInterval(() => {
      if (!server.listening) server.closeIdleConnections();
    }, SWEEP_MS);
  }

  // Runs after the server has closed.
  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }
}
