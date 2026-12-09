import type { LogLevel, ModuleLogger } from '../types.js';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export function createLogger(
  scope: string,
  minLevel: LogLevel = 'info',
): ModuleLogger {
  const minPriority = LEVEL_PRIORITY[minLevel];

  const write = (level: LogLevel, message: string, args: unknown[]): void => {
    if (LEVEL_PRIORITY[level] < minPriority) return;
    const timestamp = new Date().toISOString();
    const prefix = `${timestamp} [${level.toUpperCase()}] [${scope}]`;
    if (level === 'error') {
      console.error(prefix, message, ...args);
    } else if (level === 'warn') {
      console.warn(prefix, message, ...args);
    } else {
      console.log(prefix, message, ...args);
    }
  };

  return {
    debug: (message, ...args) => write('debug', message, args),
    info: (message, ...args) => write('info', message, args),
    warn: (message, ...args) => write('warn', message, args),
    error: (message, ...args) => write('error', message, args),
  };
}
