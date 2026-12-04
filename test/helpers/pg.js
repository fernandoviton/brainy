// In-memory Postgres for testing sql/setup.sql's behaviour (constraints,
// triggers, RLS and the plpgsql functions) against a real database engine.
//
//   const db = await startDb();       // Supabase-like bootstrap + setup.sql
//   const alice = await db.newUser();  // a row in auth.users
//   await db.as(alice).query('select brainy_complete_todo(p_name => $1)', ['x']);
//   await db.close();
//
// `as(user)` runs each statement as the `authenticated` role with
// auth.uid() = user, the way PostgREST does, so RLS and grants apply.
// `as(null)` runs as `anon`. Plain `db.query` / `db.exec` run as superuser.
const { fork } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SETUP_SQL = fs.readFileSync(path.join(__dirname, '../../sql/setup.sql'), 'utf8');

// The parts of a Supabase project that setup.sql relies on: the auth schema,
// the API roles with Supabase's default grants, and the storage schema.
const BOOTSTRAP = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select string_to_array(name, '/')
$$;
`;

class PgError extends Error {
  constructor({ message, code, detail, hint }) {
    super(message);
    this.code = code;
    this.detail = detail;
    this.hint = hint;
  }
}

// `setupSql` replaces sql/setup.sql (e.g. an older schema, to test upgrades).
async function startDb({ setupSql = SETUP_SQL } = {}) {
  const child = fork(path.join(__dirname, 'pg-worker.js'), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const pending = new Map();
  let nextId = 0;
  child.on('message', ({ id, rows, error }) => {
    const p = pending.get(id);
    pending.delete(id);
    if (error) p.reject(new PgError(error));
    else p.resolve(rows);
  });
  child.on('exit', () => {
    for (const p of pending.values()) p.reject(new Error('pg worker exited'));
    pending.clear();
  });

  function send(op, sql, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.send({ id, op, sql, params });
    });
  }

  const SUPER = 'reset role; select set_config(\'request.jwt.claim.sub\', \'\', false);';

  const db = {
    exec: (sql) => send('exec', `${SUPER}\n${sql}`),
    query: async (sql, params) => {
      await send('exec', SUPER);
      return send('query', sql, params);
    },
    async newUser() {
      const id = crypto.randomUUID();
      await db.query('insert into auth.users (id) values ($1)', [id]);
      return id;
    },
    as(userId) {
      const become = userId
        ? `set role authenticated; select set_config('request.jwt.claim.sub', '${userId}', false);`
        : `set role anon; select set_config('request.jwt.claim.sub', '', false);`;
      return {
        exec: async (sql) => { await send('exec', SUPER); return send('exec', `${become}\n${sql}`); },
        query: async (sql, params) => {
          await send('exec', `${SUPER}\n${become}`);
          return send('query', sql, params);
        },
      };
    },
    close: () => send('close'),
  };

  try {
    await send('exec', BOOTSTRAP);
    await send('exec', setupSql);
  } catch (err) {
    // The suite's afterAll never gets a db to close, and a live worker would
    // keep Jest from exiting: a broken setup.sql must fail, not hang.
    child.kill();
    throw err;
  }
  return db;
}

module.exports = { startDb, SETUP_SQL };
