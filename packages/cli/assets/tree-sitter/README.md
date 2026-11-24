Grammars for the code panel and `view` (loaded by @opentui/core's tree-sitter worker).

- `*.wasm`: prebuilt by [`tree-sitter-wasms`](https://www.npmjs.com/package/tree-sitter-wasms) 0.1.13 (json, java, html, css, bash, python) and by `@tree-sitter-grammars/tree-sitter-yaml` 0.7.1 (yaml: the one in tree-sitter-wasms hangs the parser).
- `highlights.scm` / `injections.scm`: the queries of each grammar's own package (`tree-sitter-json`, `-java`, `-html`, `-css`, `-bash`, `-python`, `@tree-sitter-grammars/tree-sitter-yaml`), all MIT.

JavaScript, TypeScript and Markdown come with @opentui/core. UVL, Langium and the fallback are in `src/ui/highlighters/`.
