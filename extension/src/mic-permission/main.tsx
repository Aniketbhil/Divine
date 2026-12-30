import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import MicPermissionApp from "./MicPermissionApp";
import "./MicPermissionApp.css";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <MicPermissionApp />
  </StrictMode>,
);
