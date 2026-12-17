// Inspect only the CSS import prelude. Quoted strings, comments and URL
// arguments are opaque. Stop at the first rule outside the prelude.
export function* stylesheetImports(source) {
  const tokens = /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*(?:"|$)|'(?:\\[\s\S]|[^'\\])*(?:'|$)|\s+|@[\w-]+|./gu;
  let line = 1, start = 1, directive = "", depth = 0, target;
  for (const [token] of source.matchAll(tokens)) {
    const here = line;
    line += token.match(/\r\n?|\n/g)?.length ?? 0;
    if (token.startsWith("/*") || /^\s/.test(token)) continue;
    if (!directive) {
      if (!/^@(charset|layer|import)$/i.test(token)) return;
      directive = token.toLowerCase();
      start = here;
      target = null;
    } else if (!depth && token === ";") {
      if (directive === "@import" && target && /^(['"])\.\.?\/[^\\\r\n?#%\0]+\.css\1$/.test(target)) {
        yield {specifier:target.slice(1,-1), line:start, kind:"import", typeOnly:false,
          computed:false, bindings:[], moduleLoad:"asset", moduleLoadReason:"css-import"};
      }
      directive = "";
    } else {
      if (token === "{" || token === "}") return;
      if (token === "(") depth++;
      if (token === ")" && --depth < 0) return;
      target ??= token;
    }
  }
}
