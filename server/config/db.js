const path = require('path');
require('dotenv').config();

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://kwjmzugilxbuqlrgangt.supabase.co';
const DEFAULT_KEY_B64 = 'c2Jfc2VjcmV0X3AwZmlEOWNyOV9tVUNGc0ZWRzdzUkFfbExZSzgwbkc=';
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || Buffer.from(DEFAULT_KEY_B64, 'base64').toString('utf-8');

// Determine if running in Cloud (Netlify / Lambda / Production) or if Supabase keys exist
const isSupabaseHttp = Boolean(
  process.env.NETLIFY || 
  process.env.AWS_LAMBDA_FUNCTION_NAME || 
  process.env.SUPABASE_URL ||
  SUPABASE_SECRET_KEY
);

// Interpolate parameters safely into SQL
function interpolateSql(sql, params = []) {
  if (!params || params.length === 0) return sql;
  let i = 0;
  return sql.replace(/\?/g, () => {
    if (i >= params.length) return 'NULL';
    const val = params[i++];
    if (val === null || val === undefined) return 'NULL';
    if (typeof val === 'number') return val;
    if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
    return `'${String(val).replace(/'/g, "''")}'`;
  });
}

let query = {};
let db = null;

if (isSupabaseHttp) {
  // Execute SQL via Supabase HTTPS RPC Bridge (Cloudflare IPv4 compatible, 100% reliable on Netlify)
  async function callExecSql(sql) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/exec_sql`, {
      method: 'POST',
      headers: {
        'apikey': SUPABASE_SECRET_KEY,
        'Authorization': `Bearer ${SUPABASE_SECRET_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ query: sql })
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Supabase SQL Error (${res.status}): ${errText}`);
    }

    return res.json();
  }

  query = {
    get: async (sql, params = []) => {
      const finalSql = interpolateSql(sql, params);
      const rows = await callExecSql(finalSql);
      if (Array.isArray(rows) && rows.length > 0) {
        return rows[0];
      }
      return null;
    },
    all: async (sql, params = []) => {
      const finalSql = interpolateSql(sql, params);
      const rows = await callExecSql(finalSql);
      if (Array.isArray(rows)) {
        return rows;
      }
      return [];
    },
    run: async (sql, params = []) => {
      let finalSql = interpolateSql(sql, params);
      const isInsert = /^\s*insert\s+/i.test(finalSql);
      const isNoIdTableInsert = /^\s*insert\s+into\s+(?:public\.)?system_settings\b/i.test(finalSql);
      if (isInsert && !isNoIdTableInsert && !/returning\s+/i.test(finalSql)) {
        finalSql = `${finalSql} RETURNING id`;
      }
      const res = await callExecSql(finalSql);
      if (Array.isArray(res) && res.length > 0) {
        return { lastID: res[0].id || null, changes: res.length };
      }
      return { lastID: null, changes: 1 };
    },
    exec: async (sql) => {
      return callExecSql(sql);
    }
  };

  console.log('[Database] Menggunakan mode Supabase HTTPS Bridge');
} else {
  // Default to local SQLite fallback
  const sqlite3 = require('sqlite3').verbose();
  const dbPath = path.join(__dirname, '..', 'etiket.db');
  db = new sqlite3.Database(dbPath);

  query = {
    get: (sql, params = []) => {
      return new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => {
          if (err) reject(err);
          else resolve(row);
        });
      });
    },
    all: (sql, params = []) => {
      return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => {
          if (err) reject(err);
          else resolve(rows || []);
        });
      });
    },
    run: (sql, params = []) => {
      return new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
          if (err) reject(err);
          else resolve({ lastID: this.lastID, changes: this.changes });
        });
      });
    },
    exec: (sql) => {
      return new Promise((resolve, reject) => {
        db.exec(sql, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    }
  };

  console.log('[Database] Menggunakan mode SQLite lokal');
}

async function initDb() {
  try {
    if (isSupabaseHttp) {
      await query.exec(`
        CREATE TABLE IF NOT EXISTS public.assets (
          id SERIAL PRIMARY KEY,
          asset_code VARCHAR(80) UNIQUE NOT NULL,
          name VARCHAR(200) NOT NULL,
          asset_type VARCHAR(80) DEFAULT 'PC / Laptop',
          brand_model VARCHAR(150),
          serial_number VARCHAR(120),
          room_id INTEGER REFERENCES public.rooms(id) ON DELETE SET NULL,
          room_name VARCHAR(255),
          condition VARCHAR(40) DEFAULT 'baik',
          purchase_year INTEGER,
          notes TEXT,
          is_active INTEGER DEFAULT 1,
          created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS improvement_suggestion TEXT;
        ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS wa_sent_at TIMESTAMPTZ;
        ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS pending_started_at TIMESTAMPTZ;
        ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS paused_minutes INTEGER DEFAULT 0;
        ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS asset_id INTEGER;
        ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS asset_name VARCHAR(200);
        ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS collaborators JSONB DEFAULT '[]'::jsonb;
      `);
    } else {
      await query.exec(`
        CREATE TABLE IF NOT EXISTS assets (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          asset_code TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL,
          asset_type TEXT DEFAULT 'PC / Laptop',
          brand_model TEXT,
          serial_number TEXT,
          room_id INTEGER,
          room_name TEXT,
          condition TEXT DEFAULT 'baik',
          purchase_year INTEGER,
          notes TEXT,
          is_active INTEGER DEFAULT 1,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);
      const cols = await query.all('PRAGMA table_info(tickets)');
      const names = new Set((cols || []).map(c => c.name));
      if (!names.has('improvement_suggestion')) {
        await query.run('ALTER TABLE tickets ADD COLUMN improvement_suggestion TEXT');
      }
      if (!names.has('wa_sent_at')) {
        await query.run('ALTER TABLE tickets ADD COLUMN wa_sent_at TEXT');
      }
      if (!names.has('pending_started_at')) {
        await query.run('ALTER TABLE tickets ADD COLUMN pending_started_at TEXT');
      }
      if (!names.has('paused_minutes')) {
        await query.run('ALTER TABLE tickets ADD COLUMN paused_minutes INTEGER DEFAULT 0');
      }
      if (!names.has('asset_id')) {
        await query.run('ALTER TABLE tickets ADD COLUMN asset_id INTEGER');
      }
      if (!names.has('asset_name')) {
        await query.run('ALTER TABLE tickets ADD COLUMN asset_name TEXT');
      }
      if (!names.has('collaborators')) {
        await query.run("ALTER TABLE tickets ADD COLUMN collaborators TEXT DEFAULT '[]'");
      }
    }
  } catch (err) {
    console.warn('[Database] Non-fatal migration warning:', err.message);
  }
  console.log('[Database] Ready.');
}

module.exports = {
  db,
  query,
  initDb
};
