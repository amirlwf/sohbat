import { buildApp } from './app.js';
import { configFromEnv } from './config.js';

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST?.trim() || '127.0.0.1';

if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error('PORT must be an integer between 1 and 65535');
}

const app = await buildApp({ config: configFromEnv() });

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.smartLogger.info('app.shutdown_signal', 'shutdown signal received', {
    context: { signal },
  });
  await app.close();
  process.exit(0);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void shutdown(signal);
  });
}

process.once('unhandledRejection', (error) => {
  app.smartLogger.fatal('process.unhandled_rejection', 'unhandled promise rejection', { error });
  void app.smartLogger.flush().finally(() => process.exit(1));
});

process.once('uncaughtException', (error) => {
  app.smartLogger.fatal('process.uncaught_exception', 'uncaught exception', { error });
  void app.smartLogger.flush().finally(() => process.exit(1));
});

await app.listen({ port, host });
app.smartLogger.info('app.listening', 'SohBat API listening', {
  context: { host, port },
});
