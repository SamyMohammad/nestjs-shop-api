import { Global, Module } from '@nestjs/common';
import { CONFIG, loadConfig } from './config';

// @Global: every module can inject CONFIG without importing ConfigModule.
@Global()
@Module({
  providers: [{ provide: CONFIG, useFactory: () => loadConfig(process.env) }],
  exports: [CONFIG],
})
export class ConfigModule {}
