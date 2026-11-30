import { SQL } from 'bun';
import { fileURLToPath } from 'node:url';

export function testDatabase() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('Укажите TEST_DATABASE_URL для отдельной тестовой PostgreSQL.');

  const schema = 'test_' + crypto.randomUUID().replaceAll('-', '');
  const connection = new URL(url);
  connection.searchParams.set('schema', schema);
  const connectionString = connection.toString();

  return {
    connectionString,
    async migrate() {
      const migration = Bun.spawn([process.execPath, 'run', 'db:deploy'], {
        cwd: fileURLToPath(new URL('../', import.meta.url)),
        env: { ...process.env, DATABASE_URL: connectionString },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        migration.exited, new Response(migration.stdout).text(), new Response(migration.stderr).text(),
      ]);
      if (exitCode !== 0) throw new Error(`Миграции тестовой базы: ${stdout}\n${stderr}`);
    },
    async close() {
      const sql = new SQL(url);
      try {
        await sql`DROP SCHEMA IF EXISTS ${sql(schema)} CASCADE`;
      } finally {
        await sql.close();
      }
    },
  };
}
