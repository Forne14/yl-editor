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

// Bullets in document order. Indented lines continue the bullet above. `underBreaking` is true for a bullet that sits
// below a `### Breaking` heading, until the next `### ` heading.
export function bullets(lines) {
  const items = [];
  let underBreaking = false;
  for (const line of lines) {
    if (line.startsWith("### ")) underBreaking = /^### Breaking/i.test(line);
    else if (line.startsWith("- ")) items.push({ text: line.slice(2).trim(), underBreaking });
    else if (line.startsWith("  ") && items.length > 0 && line.trim() !== "")
      items[items.length - 1].text += ` ${line.trim()}`;
  }
  return items;
}

// Every Breaking bullet (under a `### Breaking` heading, or carrying a bold `**Breaking` marker), else the first five.
export function tagMessage(changelog, version, tag) {
  const items = bullets(sectionLines(changelog, version));
  const breaking = items.filter((item) => item.underBreaking || item.text.includes("**Breaking"));
  const format = (list) => list.map((item) => `- ${item.text}`).join("\n");
  if (breaking.length > 0) return `${tag}: breaking changes\n\n${format(breaking)}`;
  return `${tag}\n\n${format(items.slice(0, 5))}`;
}
