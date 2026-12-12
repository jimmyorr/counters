// Writes the RELEASE_NOTES.md entry for a version with the Gemini API, from
// the commits since the last release. Used by the Release workflow when no
// entry exists yet; does nothing if one does.
// Usage: GEMINI_API_KEY=... node scripts/generate-release-notes.js [version]
// GEMINI_MODEL overrides the model.
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const NOTES = path.join(ROOT, "RELEASE_NOTES.md");
const MODEL = process.env.GEMINI_MODEL || "gemini-3.6-flash";
const MAX_CHARS = 500;

const version =
  process.argv[2] || require(path.join(ROOT, "package.json")).version;
const notes = fs.readFileSync(NOTES, "utf8");

if (notes.split("\n").some((l) => l.trim() === `## ${version}`)) {
  console.log(`RELEASE_NOTES.md already has ${version}; keeping it.`);
  process.exit(0);
}
if (!process.env.GEMINI_API_KEY) {
  console.error(
    `RELEASE_NOTES.md has no "## ${version}" entry and GEMINI_API_KEY isn't set. Add the notes by hand or set the secret.`
  );
  process.exit(1);
}

const git = (cmd) =>
  execSync(`git ${cmd}`, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

// Last release: the newest v* tag, else the newest "Release x.y.z" commit
function lastRelease() {
  try {
    return git("describe --tags --abbrev=0 --match 'v*' HEAD");
  } catch {
    return git("log -1 --format=%H --grep='^Release [0-9]' HEAD") || null;
  }
}

const base = lastRelease();
const range = base ? `${base}..HEAD` : "HEAD";
const commits = git(`log ${range} --no-merges --format='- %s%n%b'`)
  .split("\n")
  .filter((l) => l.trim() && !/^- Release \d/.test(l) && !/^Co-Authored-By|^Claude-Session/i.test(l))
  .join("\n");

// Recent entries as style examples
const examples = notes
  .split(/\n(?=## )/)
  .filter((s) => s.startsWith("## "))
  .slice(0, 4)
  .join("\n\n");

const prompt = `You write release notes for Counters, a minimalist app for counting things like game scores. They appear in the App Store, Google Play and GitHub.

Write the notes for version ${version} from these commits since the last release:

${commits || "(no commits)"}

Rules:
- At most ${MAX_CHARS} characters in total.
- Bullet points, each starting with "* " and a bolded category, e.g. "* **Counters:** Added ...".
- Sentence case. Describe what users notice, not code. Merge related commits; skip tooling, tests and refactors unless nothing else changed.
- If no change is visible to users, write one bullet: "* **Under the hood:** Improved how updates are built and delivered." or similar.
- Output only the bullets: no heading, no version number, no code fences.

Recent entries, for style:

${examples}`;

async function generate(extra = "") {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": process.env.GEMINI_API_KEY,
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt + extra }] }],
        generationConfig: { temperature: 0.3 },
      }),
    }
  );
  if (!res.ok) {
    throw new Error(`Gemini API ${res.status}: ${(await res.text()).slice(0, 500)}`);
  }
  const data = await res.json();
  const text = (data.candidates?.[0]?.content?.parts || [])
    .map((p) => p.text || "")
    .join("")
    .replace(/^```\w*\n?|\n?```$/g, "")
    .trim();
  const bullets = text
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim())
    .map((l) => l.replace(/^[-•]\s+/, "* "));
  return bullets.join("\n");
}

(async () => {
  let body = await generate();
  if (body.length > MAX_CHARS || !body.startsWith("* ")) {
    body = await generate(
      `\n\nYour previous answer was ${body.length} characters or badly formatted. Keep it under ${MAX_CHARS - 50} characters, bullets only.`
    );
  }
  if (!body.startsWith("* ") || body.length > MAX_CHARS) {
    throw new Error(`Generated notes don't fit the rules (${body.length} chars):\n${body}`);
  }

  const entry = `## ${version}\n\n${body}\n\n`;
  const updated = notes.replace(/^(# Release notes\s*\n\n)/, `$1${entry}`);
  if (updated === notes) throw new Error('RELEASE_NOTES.md has no "# Release notes" heading');
  fs.writeFileSync(NOTES, updated);
  console.log(`Wrote release notes for ${version} with ${MODEL}:\n\n${body}`);
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
