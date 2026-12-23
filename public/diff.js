// Zerlegt die Änderungen einer Datei in Zeilen mit Nummer: add | del | same | hunk | note
export function parsePatch(patch) {
  let before = 0;
  let after = 0;
  return patch.split('\n').map((line) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line);
    if (hunk) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      return { kind: 'hunk', text: hunk[3], number: null };
    }
    const text = line.slice(1);
    if (line[0] === '+') return { kind: 'add', text, number: after++ };
    if (line[0] === '-') return { kind: 'del', text, number: before++ };
    if (line[0] === '\\') return { kind: 'note', text: 'Kein Zeilenumbruch am Ende der Datei', number: null };
    before++;
    return { kind: 'same', text, number: after++ };
  });
}
