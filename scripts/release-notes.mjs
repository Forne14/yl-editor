// Pure helpers for the release tag message; release.mjs imports them.

// The lines of the `## [version]` section, up to the next `## ` heading. Throws when there is no such heading.
export function sectionLines(changelog, version) {
  const heading = `## [${version}]`;
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => line.startsWith(heading));
  if (start === -1) throw new Error(`CHANGELOG.md has no "${heading}" heading`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  return end === -1 ? rest : rest.slice(0, end);
}

// Bullets in document order. An indented `- ` line is a sub-item of the bullet above, kept on its own line; any other
// indented line continues the last sub-item, else the bullet. `underBreaking` is true for a bullet below a
// `### Breaking` heading, until the next `### ` heading.
export function bullets(lines) {
  const items = [];
  let underBreaking = false;
  for (const line of lines) {
    const last = items[items.length - 1];
    if (line.startsWith("### ")) underBreaking = /^### Breaking/i.test(line);
    else if (line.startsWith("- ")) items.push({ text: line.slice(2).trim(), subs: [], underBreaking });
    else if (last === undefined || !line.startsWith("  ") || line.trim() === "") continue;
    else if (/^\s+- /.test(line)) last.subs.push(line.trim().slice(2).trim());
    else if (last.subs.length > 0) last.subs[last.subs.length - 1] += ` ${line.trim()}`;
    else last.text += ` ${line.trim()}`;
  }
  return items;
}

// A bold Breaking marker that opens the bullet or a sentence in it, as the changelog writes them: `**Breaking:**`,
// `**Breaking** (#n): …`, `… done. **Breaking** for host CSS: …`. A mention mid-sentence or in a sub-item is not one.
const MARKER = /(^|[.;:]\s+)\*\*Breaking\b/;

// Every Breaking bullet (under a `### Breaking` heading, or marked inline), else the first five.
export function tagMessage(changelog, version, tag) {
  const items = bullets(sectionLines(changelog, version));
  const breaking = items.filter((item) => item.underBreaking || MARKER.test(item.text));
  const format = (list) =>
    list.map((item) => [`- ${item.text}`, ...item.subs.map((sub) => `  - ${sub}`)].join("\n")).join("\n");
  if (breaking.length > 0) return `${tag}: breaking changes\n\n${format(breaking)}`;
  return `${tag}\n\n${format(items.slice(0, 5))}`;
}
