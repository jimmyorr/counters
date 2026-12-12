// Prints the RELEASE_NOTES.md entry for a version, so CI can reuse it for the
// GitHub Release and the store "What's new" text.
// Usage: node scripts/release-notes.js [version] [--plain]
// version defaults to package.json's. --plain strips Markdown for the stores.
// Exits 1 if RELEASE_NOTES.md has no "## <version>" entry.
const fs = require("fs");
const path = require("path");

const args = process.argv.slice(2);
const plain = args.includes("--plain");
const version =
  args.find((a) => !a.startsWith("--")) ||
  require(path.join(__dirname, "../package.json")).version;

const notes = fs.readFileSync(path.join(__dirname, "../RELEASE_NOTES.md"), "utf8");
const lines = notes.split("\n");
const start = lines.findIndex((l) => l.trim() === `## ${version}`);
if (start === -1) {
  console.error(
    `RELEASE_NOTES.md has no "## ${version}" entry. Add the notes for ${version} to the top of RELEASE_NOTES.md and commit them before releasing.`
  );
  process.exit(1);
}
let end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
if (end === -1) end = lines.length;

let body = lines.slice(start + 1, end).join("\n").trim();
if (plain) {
  body = body
    .replace(/^\* /gm, "• ")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1");
}
process.stdout.write(body + "\n");
