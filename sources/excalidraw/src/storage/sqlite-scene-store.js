// Scene store on the app's SQLite database: one JSON text per drawing, each image in its own row.
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS drawings(id TEXT PRIMARY KEY, name TEXT NOT NULL, scene TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS drawing_files(drawing_id TEXT NOT NULL, file_id TEXT NOT NULL, mime_type TEXT NOT NULL, created INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(drawing_id, file_id))",
];
const EMPTY_SCENE = JSON.stringify({ elements: [], appState: {} });
// The host allows 256 operations per transaction.
const MAX_OPERATIONS = 250;

export class ImageTooLargeError extends Error {}

export function createSqliteSceneStore(db) {
  let ready = null;
  const prepare = () => (ready ??= (async () => { for (const sql of SCHEMA) await db.run(sql); })());
  const known = new Map();

  async function transaction(ops) {
    for (let from = 0; from < ops.length; from += MAX_OPERATIONS) await db.transaction(ops.slice(from, from + MAX_OPERATIONS));
  }

  return {
    async list() {
      await prepare();
      const { rows } = await db.query("SELECT id, name, updated_at AS updatedAt FROM drawings ORDER BY updated_at DESC");
      return rows;
    },

    async create() {
      await prepare();
      const now = Date.now();
      const id = crypto.randomUUID();
      await db.run("INSERT INTO drawings(id, name, scene, created_at, updated_at) VALUES(?, '', ?, ?, ?)", [id, EMPTY_SCENE, now, now]);
      return { id, name: "", updatedAt: now };
    },

    async rename(id, name) {
      await prepare();
      await db.run("UPDATE drawings SET name = ? WHERE id = ?", [name, id]);
    },

    async remove(id) {
      await prepare();
      known.delete(id);
      await db.transaction([
        { sql: "DELETE FROM drawing_files WHERE drawing_id = ?", params: [id] },
        { sql: "DELETE FROM drawings WHERE id = ?", params: [id] },
      ]);
    },

    async read(id) {
      await prepare();
      const { rows } = await db.query("SELECT scene FROM drawings WHERE id = ?", [id]);
      if (!rows.length) return null;
      const scene = JSON.parse(rows[0].scene);
      const stored = await db.query("SELECT file_id AS id, mime_type AS mimeType, created, data AS dataURL FROM drawing_files WHERE drawing_id = ?", [id]);
      known.set(id, new Set(stored.rows.map(row => row.id)));
      return { elements: scene.elements ?? [], appState: scene.appState ?? {}, files: Object.fromEntries(stored.rows.map(row => [row.id, row])) };
    },

    async write(id, { elements, appState, files }) {
      await prepare();
      const live = elements.filter(element => !element.isDeleted);
      const used = new Set(live.filter(element => element.type === "image" && element.fileId).map(element => element.fileId));
      const present = known.get(id) ?? new Set((await db.query("SELECT file_id AS id FROM drawing_files WHERE drawing_id = ?", [id])).rows.map(row => row.id));
      const ops = [{ sql: "UPDATE drawings SET scene = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify({ elements: live, appState }), Date.now(), id] }];
      for (const fileId of used) {
        const file = files[fileId];
        if (present.has(fileId) || !file) continue;
        if (file.dataURL.length > MAX_IMAGE_BYTES) throw new ImageTooLargeError(fileId);
        ops.push({ sql: "INSERT OR IGNORE INTO drawing_files(drawing_id, file_id, mime_type, created, data) VALUES(?, ?, ?, ?, ?)", params: [id, fileId, file.mimeType, file.created ?? Date.now(), file.dataURL] });
      }
      for (const fileId of present) if (!used.has(fileId)) ops.push({ sql: "DELETE FROM drawing_files WHERE drawing_id = ? AND file_id = ?", params: [id, fileId] });
      await transaction(ops);
      known.set(id, new Set([...used].filter(fileId => present.has(fileId) || files[fileId])));
    },
  };
}
