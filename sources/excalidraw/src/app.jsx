import React, { useCallback, useEffect, useRef, useState } from "react";
import { Excalidraw, getSceneVersion, loadFromBlob, serializeAsJSON } from "@excalidraw/excalidraw";
import { setLanguage, t } from "./i18n.js";
import { saveFile } from "./save-file.js";
import { ImageTooLargeError, MAX_IMAGE_BYTES, createFileSceneStore } from "./storage/scene-store.js";

const SAVE_DELAY_MS = 700;
const EXCALIDRAW_LANGUAGES = { en: "en", es: "es-ES", "pt-BR": "pt-BR" };
const treepair = window.treepair;
const store = createFileSceneStore(treepair);

const displayName = drawing => drawing?.name || t("untitled");
const keptAppState = appState => ({ viewBackgroundColor: appState.viewBackgroundColor, scrollX: appState.scrollX, scrollY: appState.scrollY, zoom: appState.zoom });

export function App() {
  const [context, setContext] = useState(null);
  const [drawings, setDrawings] = useState(null);
  const [currentId, setCurrentId] = useState(null);
  const [scene, setScene] = useState(null);
  const [status, setStatus] = useState({ key: "saved", error: false });
  const [renaming, setRenaming] = useState(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const pending = useRef(null);
  const timer = useRef(null);
  const savedVersion = useRef(null);
  const api = useRef(null);
  const fileInput = useRef(null);
  const idRef = useRef(null);
  idRef.current = currentId;

  const fail = useCallback((error, key = "saveFailed") => {
    console.error("excalidraw app:", error);
    setStatus({ key: error instanceof ImageTooLargeError ? "imageTooLarge" : key, error: true });
  }, []);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const job = pending.current;
    pending.current = null;
    if (!job) return;
    try {
      await store.write(job.id, job.scene);
      setStatus({ key: "saved", error: false });
    } catch (error) {
      fail(error);
    }
  }, [fail]);

  const refresh = useCallback(async (select) => {
    let list = await store.list();
    if (!list.length) list = [await store.create()];
    setDrawings(list);
    const remembered = select ?? (await treepair.kv.get("current"));
    return list.some(item => item.id === remembered) ? remembered : list[0].id;
  }, []);

  const open = useCallback(async (id) => {
    await flush();
    const loaded = await store.read(id);
    savedVersion.current = loaded ? getSceneVersion(loaded.elements) : 0;
    setCurrentId(id);
    setScene(loaded ?? { elements: [], appState: {}, files: {} });
    setConfirmingDelete(false);
    setRenaming(null);
    await treepair.kv.set("current", id);
  }, [flush]);

  const start = useCallback(async () => {
    try {
      setDrawings(null);
      await open(await refresh());
    } catch (error) {
      fail(error, "loadFailed");
    }
  }, [open, refresh, fail]);

  useEffect(() => {
    let cancelled = false;
    let off = () => {};
    (async () => {
      const first = await treepair.getContext();
      if (cancelled) return;
      setLanguage(first.language);
      document.documentElement.dataset.theme = first.theme || "dark";
      setContext(first);
      off = treepair.onContextChange(next => {
        setLanguage(next.language);
        document.documentElement.dataset.theme = next.theme || "dark";
        setContext(previous => {
          if (previous && next.workspaceId !== previous.workspaceId) void start();
          return next;
        });
      });
    })();
    return () => { cancelled = true; off(); };
  }, [start]);

  useEffect(() => { if (context) void start(); }, [context === null]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onHide = () => { void flush(); };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onHide);
    return () => { window.removeEventListener("pagehide", onHide); document.removeEventListener("visibilitychange", onHide); };
  }, [flush]);

  function onChange(elements, appState, files) {
    const version = getSceneVersion(elements);
    if (version === savedVersion.current || !idRef.current) return;
    savedVersion.current = version;
    pending.current = { id: idRef.current, scene: { elements, appState: keptAppState(appState), files } };
    setStatus({ key: "saving", error: false });
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, SAVE_DELAY_MS);
  }

  async function createDrawing() {
    try {
      await flush();
      const created = await store.create();
      await open(await refresh(created.id));
    } catch (error) { fail(error); }
  }

  async function finishRename(save) {
    const target = renaming;
    setRenaming(null);
    if (!save || !target) return;
    try {
      await flush();
      const { id } = await store.rename(target.id, target.name.trim());
      await open(await refresh(id));
    } catch (error) { fail(error); }
  }

  async function removeDrawing() {
    try {
      const id = currentId;
      pending.current = null;
      clearTimeout(timer.current);
      await store.remove(id);
      await open(await refresh());
    } catch (error) { fail(error); }
  }

  async function exportFile() {
    const current = drawings?.find(item => item.id === currentId);
    const elements = api.current.getSceneElements();
    const json = serializeAsJSON(elements, api.current.getAppState(), api.current.getFiles(), "local");
    const result = await saveFile(`${displayName(current).replace(/[\\/:*?"<>|]+/g, "-")}.excalidraw`, new Blob([json], { type: "application/json" }));
    if (result === "saved") setStatus({ key: "fileSaved", error: false });
  }

  async function importFile(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const loaded = await loadFromBlob(file, null, null);
      await flush();
      const created = await store.create();
      await store.write(created.id, { elements: loaded.elements, appState: keptAppState(loaded.appState), files: loaded.files });
      const { id } = await store.rename(created.id, file.name.replace(/\.(excalidraw|json)$/i, ""));
      await open(await refresh(id));
    } catch (error) { fail(error, "importFailed"); }
  }

  if (!drawings || !currentId || !scene) {
    return <div className="message">{status.error ? t(status.key, { mb: MAX_IMAGE_BYTES / 1048576 }) : ""}</div>;
  }
  const current = drawings.find(item => item.id === currentId);
  return <div className="shell">
    <div className="bar">
      {renaming
        ? <input type="text" autoFocus aria-label={t("rename")} value={renaming.name} maxLength={80} onFocus={event => event.target.select()} onChange={event => setRenaming({ ...renaming, name: event.target.value })} onBlur={() => finishRename(true)} onKeyDown={event => { if (event.key === "Enter") finishRename(true); if (event.key === "Escape") finishRename(false); }} />
        : <span className="picker">
          <select aria-label={t("drawings")} value={currentId} onChange={event => open(event.target.value)}>{drawings.map(item => <option key={item.id} value={item.id}>{displayName(item)}</option>)}</select>
          <button type="button" className="trash" aria-label={t("delete")} title={t("delete")} onClick={() => setConfirmingDelete(true)}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" /><path d="M10 11v6M14 11v6" /></svg></button>
        </span>}
      <button type="button" onClick={() => setRenaming({ id: currentId, name: current.name })}>{t("rename")}</button>
      <button type="button" onClick={createDrawing}>{t("newDrawing")}</button>
      {confirmingDelete && <><button type="button" className="danger" onClick={removeDrawing}>{t("confirmDelete")}</button><button type="button" onClick={() => setConfirmingDelete(false)}>{t("cancel")}</button></>}
      <span className="spacer" />
      <span className={`status${status.error ? " error" : ""}`} role="status">{t(status.key, { mb: MAX_IMAGE_BYTES / 1048576 })}</span>
      <button type="button" onClick={() => fileInput.current.click()}>{t("import")}</button>
      <button type="button" onClick={exportFile}>{t("saveAs")}</button>
      <input ref={fileInput} type="file" accept=".excalidraw,.json" hidden onChange={importFile} />
    </div>
    <div className="canvas">
      <Excalidraw
        key={currentId}
        excalidrawAPI={instance => { api.current = instance; }}
        initialData={{ elements: scene.elements, appState: scene.appState, files: scene.files, scrollToContent: !scene.appState.zoom }}
        theme={context.theme === "light" ? "light" : "dark"}
        langCode={EXCALIDRAW_LANGUAGES[context.language] ?? "en"}
        onChange={onChange}
        UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false, toggleTheme: false } }}
      />
    </div>
  </div>;
}
