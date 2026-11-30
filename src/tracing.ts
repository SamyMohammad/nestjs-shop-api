// Preloaded with `node --require ./dist/tracing.js dist/main.js`: the instrumentations patch
// modules as they are loaded, so they have to be in place before the app imports any of them.
import { startTracing } from './telemetry/start-tracing';

if (startTracing(process.env)) {
  // @nestjs/platform-express is an ES module, and its `import` of express bypasses the require
  // hook that the instrumentation relies on. Requiring express here first patches the one cached
  // module that Nest then receives. Without this there are no Express spans and no `http.route`.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('express');
}
