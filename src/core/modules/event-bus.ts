import { EventEmitter } from 'node:events';
import type { EventBusLike, ModuleLogger } from '../types.js';

/**
 * Lightweight pub/sub bus with listener error isolation so a failing subscriber
 * never breaks the publisher or other subscribers.
 */
export class EventBus implements EventBusLike {
  private readonly emitter = new EventEmitter();
  private readonly logger: ModuleLogger;

  constructor(logger: ModuleLogger) {
    this.logger = logger;
    this.emitter.setMaxListeners(50);
  }

  on<T = unknown>(
    event: string,
    listener: (payload: T) => void | Promise<void>,
  ): () => void {
    const wrapped = (payload: T): void => {
      try {
        const result = listener(payload);
        if (result instanceof Promise) {
          result.catch((err: unknown) => {
            this.logger.error(`Async event listener error on "${event}":`, err);
          });
        }
      } catch (err: unknown) {
        this.logger.error(`Event listener error on "${event}":`, err);
      }
    };

    this.emitter.on(event, wrapped);
    return () => {
      this.emitter.off(event, wrapped);
    };
  }

  once<T = unknown>(
    event: string,
    listener: (payload: T) => void | Promise<void>,
  ): void {
    const wrapped = (payload: T): void => {
      try {
        const result = listener(payload);
        if (result instanceof Promise) {
          result.catch((err: unknown) => {
            this.logger.error(`Async once listener error on "${event}":`, err);
          });
        }
      } catch (err: unknown) {
        this.logger.error(`Once listener error on "${event}":`, err);
      }
    };

    this.emitter.once(event, wrapped);
  }

  emit<T = unknown>(event: string, payload: T): void {
    this.emitter.emit(event, payload);
  }
}
