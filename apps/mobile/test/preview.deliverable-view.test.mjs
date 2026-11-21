import test from "node:test";
import assert from "node:assert/strict";
import { deliverablePreviewAction, resourceRelativePath, viewableDeliverableMode } from "../src/preview/deliverable-view.ts";

test("session preview uses the existing viewer and leaves unsupported files download-only", () => {
  assert.equal(viewableDeliverableMode("notes.md", "text"), "markdown");
  assert.equal(viewableDeliverableMode("page.html", "text"), "html");
  assert.equal(viewableDeliverableMode("main.ts", "text"), "code");
  assert.equal(viewableDeliverableMode("readme.txt", "text"), "code");
  assert.equal(viewableDeliverableMode("shot.png", "binary"), "image");
  assert.equal(viewableDeliverableMode("sheet.xlsx", "binary"), "spreadsheet");
  assert.equal(viewableDeliverableMode("data.csv", "text"), "spreadsheet");
  assert.equal(viewableDeliverableMode("report.pdf", "binary"), null);
  assert.equal(viewableDeliverableMode("memo.docx", "binary"), null);
  assert.equal(viewableDeliverableMode("bundle.zip", "binary"), null);
  assert.equal(viewableDeliverableMode("clip.mp4", "binary"), null);

  assert.equal(deliverablePreviewAction("notes.md", "text", []), "view");
  assert.equal(deliverablePreviewAction("report.pdf", "binary", []), "pdf");
  assert.equal(deliverablePreviewAction("memo.docx", "binary", []), null);
  assert.equal(deliverablePreviewAction("memo.docx", "binary", ["file/preview"]), "pdf");
  assert.equal(deliverablePreviewAction("bundle.zip", "binary", ["file", "file/resource"]), null);
  assert.equal(resourceRelativePath("images/a b.png"), "images/a%20b.png");
  assert.equal(resourceRelativePath("dir/name%2Fhidden.png"), "dir/name%252Fhidden.png");
});
