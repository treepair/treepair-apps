// The only way the app reads and writes drawings. Swapping the backend (for example `storage.files` with .excalidraw
// files in the project's files folder) means replacing the factory below; nothing else in the app changes.
//
// A store is an object with these async methods:
//   list()                      -> [{ id, name, updatedAt }]  newest first; an empty name means "untitled"
//   create()                    -> { id, name, updatedAt }
//   rename(id, name)
//   remove(id)
//   read(id)                    -> { elements, appState, files } | null   (files: Excalidraw BinaryFiles)
//   write(id, { elements, appState, files })
import { createSqliteSceneStore } from "./sqlite-scene-store.js";

export function openSceneStore(treepair) {
  return createSqliteSceneStore(treepair.db);
}
