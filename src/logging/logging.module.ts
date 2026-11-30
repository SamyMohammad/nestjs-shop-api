import { Global, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { pino, type DestinationStream, type Logger } from 'pino';
import { CONFIG, type Config } from '../config/config';
import { createLogger } from './logger';

// Where the JSON lines go. Tests replace it to read them back.
export const LOG_DESTINATION = Symbol('LOG_DESTINATION');
export const APP_LOGGER = Symbol('APP_LOGGER');

@Global()
@Module({
  providers: [
    {
      provide: LOG_DESTINATION,
      // stdout, written synchronously so that no line is lost when the process exits.
      useFactory: () => pino.destination({ dest: 1, sync: true }),
    },
    {
      provide: APP_LOGGER,
      inject: [CONFIG, LOG_DESTINATION],
      useFactory: (config: Config, destination: DestinationStream) =>
        createLogger(config.logLevel, destination),
    },
  ],
  exports: [APP_LOGGER],
})
class LogOutputModule {}

@Module({
  imports: [
    LogOutputModule,
    LoggerModule.forRootAsync({
      inject: [APP_LOGGER],
      // `useExisting`: configureApp() mounts the request logger itself, ahead of the body parser.
      // nestjs-pino then only binds that logger to the request, so `Logger` calls carry its id.
      // nestjs-pino keeps one root logger per process, which is the one app in production.
      useFactory: (logger: Logger) => ({ pinoHttp: { logger }, useExisting: true as const }),
    }),
  ],
  exports: [LogOutputModule],
})
export class LoggingModule {}
