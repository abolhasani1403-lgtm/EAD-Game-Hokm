// Local persistent registry. The public UUID alone never grants ownership.
const { mkdirSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const { createHash, timingSafeEqual } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
const validId = v => typeof v === 'string' && uuid.test(v);
function createRegistry(file = process.env.HOKM_PROFILE_DB || './data/profiles.sqlite') {
  if (file !== ':memory:') { file = resolve(file); mkdirSync(dirname(file), {recursive: true, mode: 0o700}); }
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout = 4000;
    CREATE TABLE IF NOT EXISTS player_profiles (
      player_id TEXT PRIMARY KEY, credential_hash BLOB NOT NULL,
      nickname TEXT NOT NULL, registered_at INTEGER NOT NULL
    )`);
  const insert = db.prepare('INSERT OR IGNORE INTO player_profiles VALUES (?, ?, ?, ?)');
  const lookup = db.prepare('SELECT credential_hash FROM player_profiles WHERE player_id = ?');
  const rename = db.prepare('UPDATE player_profiles SET nickname = ? WHERE player_id = ? AND nickname != ?');
  return {
    verify(id, secret, name) {
      if (!validId(id) || !validId(secret)) return false;
      const digest = createHash('sha256').update(secret).digest();
      insert.run(id, digest, name, Date.now());
      const record = lookup.get(id);
      if (!record || !timingSafeEqual(record.credential_hash, digest)) return false;
      rename.run(name, id, name);
      return true;
    },
    close: () => db.close()
  };
}
module.exports = {createRegistry, validId};
