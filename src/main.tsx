import React from "react";
import ReactDOM from "react-dom/client";
import './i18n'; 
import App from "./App";
import "./index.css"; // Importante: Garanta que o Tailwind esteja aqui!
import { installDragDrop } from "#dragdrop";

// No Windows, faz o drag and drop interno funcionar no WebView2. No Linux não faz nada.
installDragDrop();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);