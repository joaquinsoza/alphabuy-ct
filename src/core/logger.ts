import pino from 'pino';
import { getConfig } from './config.js';

let loggerInstance: pino.Logger | null = null;

export function getLogger(name?: string): pino.Logger {
  if (!loggerInstance) {
    const config = getConfig();
    loggerInstance = pino({
      level: config.logLevel,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname',
        },
      },
    });
  }

  return name ? loggerInstance.child({ module: name }) : loggerInstance;
}

export function createLogger(name: string): pino.Logger {
  return getLogger(name);
}
