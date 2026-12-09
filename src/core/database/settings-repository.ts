import type { DatabaseSync } from 'node:sqlite';

export class SettingsRepository {
  constructor(private readonly database: DatabaseSync) {}

  get(key: string): string | undefined {
    const row = this.database
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(key) as { value: string } | undefined;
    return row?.value;
  }

  set(key: string, value: string): void {
    this.database
      .prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES (?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_at = CURRENT_TIMESTAMP`,
      )
      .run(key, value);
  }
}
