import type { LogLevel, ModuleLogger } from '../types.js';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const ANSI_RESET = '\u001b[0m';
const LEVEL_COLOR: Record<LogLevel, string> = {
  debug: '\u001b[90m',
  info: '\u001b[36m',
  warn: '\u001b[33m',
  error: '\u001b[31m',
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
    const formattedPrefix = process.stdout.isTTY
      ? `${LEVEL_COLOR[level]}${prefix}${ANSI_RESET}`
      : prefix;
    if (level === 'error') {
      console.error(formattedPrefix, message, ...args);
    } else if (level === 'warn') {
      console.warn(formattedPrefix, message, ...args);
    } else {
      console.log(formattedPrefix, message, ...args);
    }
  };

  return {
    debug: (message, ...args) => write('debug', message, args),
    info: (message, ...args) => write('info', message, args),
    warn: (message, ...args) => write('warn', message, args),
    error: (message, ...args) => write('error', message, args),
  };
}
