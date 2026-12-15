/**
 * Reading a Playwright config's source text in a unit test: loading the config would start a run (it
 * starts Towers and makes directories), so the tests that hold a config to a rule read its text.
 */

/** The innermost object literal around offset `at` in `text`: from its `{` to its matching `}`. */
export function enclosingObject(text: string, at: number): string {
  let depth = 0;
  let start = -1;
  for (let i = at; i >= 0; i--) {
    if (text[i] === '}') depth++;
    else if (text[i] === '{') {
      if (depth === 0) { start = i; break; }
      depth--;
    }
  }
  if (start < 0) throw new Error(`no object encloses offset ${at}`);
  depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  throw new Error(`the object at offset ${start} is not closed`);
}
