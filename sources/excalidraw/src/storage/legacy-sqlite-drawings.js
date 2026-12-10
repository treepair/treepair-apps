// Version 1.0.0 kept drawings in the app database. The first time the files store opens, they become .excalidraw files
// and the old tables are dropped, so nothing is imported twice.
export async function importLegacyDrawings(treepair, saveNew) {
  const { rows: tables } = await treepair.db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('drawings', 'drawing_files')");
  if (!tables.some(table => table.name === "drawings")) return;
  const { rows: drawings } = await treepair.db.query("SELECT id, name, scene FROM drawings ORDER BY updated_at ASC");
  const hasImages = tables.some(table => table.name === "drawing_files");
  for (const drawing of drawings) {
    const scene = JSON.parse(drawing.scene);
    const files = {};
    if (hasImages) {
      const { rows } = await treepair.db.query("SELECT file_id AS id, mime_type AS mimeType, created, data AS dataURL FROM drawing_files WHERE drawing_id = ?", [drawing.id]);
      for (const row of rows) files[row.id] = row;
    }
    await saveNew(drawing.name, { elements: scene.elements ?? [], appState: scene.appState ?? {}, files });
  }
  await treepair.db.transaction([{ sql: "DROP TABLE IF EXISTS drawing_files", params: [] }, { sql: "DROP TABLE IF EXISTS drawings", params: [] }]);
}
