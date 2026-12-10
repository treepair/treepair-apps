// The only way the app reads and writes drawings: one standard .excalidraw file per drawing, in the project's files
// folder (`storage.files`). A drawing's id is its file name.
//
// A store is an object with these async methods:
//   list()                      -> [{ id, name, updatedAt }]  newest first; an empty name means "untitled"
//   create()                    -> { id, name, updatedAt }
//   rename(id, name)            -> { id }  the id changes because it is the file name
//   remove(id)
//   read(id)                    -> { elements, appState, files } | null   (files: Excalidraw BinaryFiles)
//   write(id, { elements, appState, files })
import { serializeAsJSON } from "@excalidraw/excalidraw";
import { importLegacyDrawings } from "./legacy-sqlite-drawings.js";

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export class ImageTooLargeError extends Error {}

const EXTENSION = ".excalidraw";
const MAX_NAME_LENGTH = 100 - EXTENSION.length;
// Drawings created without a name get these file names; they are listed with an empty name so the screen translates it.
const UNTITLED = "drawing";
const UNTITLED_PATTERN = /^drawing( \d+)?$/;

const baseOf = fileName => fileName.slice(0, -EXTENSION.length);
const serialize = (elements, appState, files) => serializeAsJSON(elements, appState, files, "local");

function cleanName(name) {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/^\.+/, "").trim().replace(/[ .]+$/, "").slice(0, MAX_NAME_LENGTH).replace(/[ .]+$/, "");
}

export function createFileSceneStore(treepair) {
  let ready = null;
  const prepare = () => (ready ??= importLegacyDrawings(treepair, saveNew));

  async function names() {
    return (await treepair.files.list()).filter(file => file.name.endsWith(EXTENSION));
  }

  async function freeName(wanted, except) {
    const taken = new Set((await names()).map(file => file.name.toLowerCase()));
    if (except) taken.delete(except.toLowerCase());
    for (let n = 1; ; n += 1) {
      const candidate = `${wanted}${n > 1 ? ` ${n}` : ""}${EXTENSION}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  }

  // Also used by the one-time import of the drawings an earlier version kept in the app database.
  async function saveNew(name, scene) {
    const id = await freeName(cleanName(name) || UNTITLED);
    await write(id, scene);
    return id;
  }

  async function write(id, { elements, appState, files }) {
    const live = elements.filter(element => !element.isDeleted);
    const used = {};
    for (const element of live) {
      const file = element.type === "image" && element.fileId ? files[element.fileId] : null;
      if (!file) continue;
      if (file.dataURL.length > MAX_IMAGE_BYTES) throw new ImageTooLargeError(element.fileId);
      used[element.fileId] = file;
    }
    await treepair.files.write(id, serialize(live, appState, used));
  }

  return {
    async list() {
      await prepare();
      return (await names())
        .sort((a, b) => b.modifiedAt - a.modifiedAt)
        .map(file => ({ id: file.name, name: UNTITLED_PATTERN.test(baseOf(file.name)) ? "" : baseOf(file.name), updatedAt: file.modifiedAt }));
    },

    async create() {
      await prepare();
      const id = await freeName(UNTITLED);
      await treepair.files.write(id, serialize([], {}, {}));
      return { id, name: "", updatedAt: Date.now() };
    },

    async rename(id, name) {
      await prepare();
      const wanted = cleanName(name) || UNTITLED;
      if (wanted.toLowerCase() === baseOf(id).toLowerCase()) return { id };
      const text = await treepair.files.read(id);
      if (text === null) throw new Error("drawing file is missing");
      const target = await freeName(wanted, id);
      await treepair.files.write(target, text);
      if (target.toLowerCase() !== id.toLowerCase()) await treepair.files.remove(id);
      return { id: target };
    },

    async remove(id) {
      await prepare();
      await treepair.files.remove(id);
    },

    async read(id) {
      await prepare();
      const text = await treepair.files.read(id);
      if (text === null) return null;
      const scene = JSON.parse(text);
      return { elements: scene.elements ?? [], appState: scene.appState ?? {}, files: scene.files ?? {} };
    },

    async write(id, scene) {
      await prepare();
      await write(id, scene);
    },
  };
}
