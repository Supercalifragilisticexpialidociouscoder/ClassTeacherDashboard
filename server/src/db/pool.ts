import pg from 'pg';

// numeric -> number (marks are numeric(6,2), well within double precision)
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
// int8 (count(*), bigserial) -> number
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export type Pool = pg.Pool;
export type Client = pg.PoolClient;
export type Queryable = pg.Pool | pg.PoolClient;

export function createPool(connectionString: string, max = 10): Pool {
  return new pg.Pool({ connectionString, max });
}

/** Runs fn inside a READ COMMITTED transaction. Row locks (FOR UPDATE) are used where races matter. */
export async function tx<T>(pool: Pool, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function one<T = any>(q: Queryable, sql: string, params: unknown[] = []): Promise<T | null> {
  const r = await q.query(sql, params);
  return (r.rows[0] as T) ?? null;
}

export async function many<T = any>(q: Queryable, sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await q.query(sql, params);
  return r.rows as T[];
}

/** Authoritative clock: the database's transaction timestamp, never the client's. */
export async function dbNow(q: Queryable): Promise<Date> {
  const r = await q.query('SELECT now() AS now');
  return r.rows[0].now as Date;
}
