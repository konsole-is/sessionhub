// Claude separates the draft from sent messages with a non-breaking space after the sign.
export function claudeGap(rows: number, line: (y: number) => string) {
  for (let y = rows - 1; y >= 2; y--) {
    if (!line(y).startsWith('❯\u00a0') || !/^─+$/.test(line(y - 1))) continue;
    // Replies can have the same indentation as the effort indicator and command menu.
    let footer = y - 1;
    if (line(footer - 1).endsWith(' · /effort')) footer--;
    else if (line(y).startsWith('❯\u00a0/')) {
      while (footer > 0 && /^ {2}[❯ ] \//.test(line(footer - 1))) footer--;
    }
    let start = footer;
    while (start > 0 && !line(start - 1).trim()) start--;
    if (start > 0 && footer - start > 1) return { footer, gap: footer - start - 1 };
    break;
  }
}
