import { renderMermaidSVG } from "beautiful-mermaid";

// Return an image to an isolated viewer. Never add generated markup to the DOM.
self.onmessage = ({ data }) => {
  const svg = renderMermaidSVG(data, { font: "system-ui" }).replace(/@import\s+url\([^)]*\);/gi, "");
  self.postMessage(svg);
};
