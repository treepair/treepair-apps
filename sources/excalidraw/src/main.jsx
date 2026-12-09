import "./asset-path.js";
import React from "react";
import { createRoot } from "react-dom/client";
import "@excalidraw/excalidraw/index.css";
import "./styles.css";
import { App } from "./app.jsx";

createRoot(document.getElementById("root")).render(<App />);
