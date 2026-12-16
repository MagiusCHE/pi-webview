import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "vite";

test("the web build resolves the status font under the IDE resource root", async (t) => {
  mkdirSync(".tmp", { recursive: true });
  const outDir = mkdtempSync(resolve(".tmp", "status-font-"));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  await build({ logLevel: "silent", build: { outDir } });

  // VS Code rebases the HTML links, but serves each stylesheet unchanged.
  const html = readFileSync(join(outDir, "index.html"), "utf8");
  const href = html.match(/href="(\/assets\/[^"?]+\.css)"/)?.[1];
  assert.ok(href);
  const sheet = pathToFileURL(join(outDir, href));
  const css = readFileSync(sheet, "utf8");
  assert.match(css, /\.stats-slot\s*\{[^}]*font-family:[^}]*Pi Status Icons/);
  assert.match(css, /\.modal-status-value\s*\{[^}]*font-family:[^}]*Pi Status Icons/);
  const face = css.match(/@font-face\s*\{[^}]*Pi Status Icons[^}]*\}/)?.[0];
  assert.ok(face);
  assert.match(face, /unicode-range:\s*U\+F0001-F1D17/i);
  const src = face.match(/url\(["']?([^"')]+)["']?\)/)?.[1];
  assert.ok(src);
  const font = new URL(src, sheet);
  const fonts = join(outDir, "fonts");
  assert.equal(
    font.href,
    pathToFileURL(join(fonts, "materialdesignicons-7.4.47.woff2")).href,
  );
  // Pin the original @mdi/font file whose cmap includes U+F0241 (flash).
  assert.equal(
    createHash("sha256").update(readFileSync(font)).digest("hex"),
    "662fefa8f2f8a95c18588d21774789c107c64e771cbe65a69af46291c4311afc",
  );
  for (const name of ["materialdesignicons-LICENSE.txt", "Apache-2.0.txt"]) {
    assert.deepEqual(
      readFileSync(join(fonts, name)),
      readFileSync(join("src/web/public/fonts", name)),
    );
  }
});
