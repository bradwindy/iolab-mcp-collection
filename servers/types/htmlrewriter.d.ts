// `HTMLRewriter` is a Workers-runtime global (https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/),
// not part of the DOM lib — normally typed via `@cloudflare/workers-types` or a locally generated
// `worker-configuration.d.ts`, neither of which this package has (see types/env.d.ts). Hand-typed
// here with only the surface ia-mcp/src/htmlText.ts and wikimedia-mcp/src/html.ts actually use. Names are prefixed `HtmlRewriter*` to
// avoid colliding with the real DOM `Element` global this package also has via `"dom"` lib. Must
// live in its own ambient script file — see cloudflare-workers.d.ts beside this file for why a
// `declare global` block can't share a file with an `export {}` module.
declare class HTMLRewriter {
  on(selector: string, handlers: HtmlRewriterElementHandlers): this;
  transform(response: Response): Response;
}

interface HtmlRewriterElementHandlers {
  element?(element: HtmlRewriterElement): void;
  text?(text: HtmlRewriterTextChunk): void;
}

interface HtmlRewriterElement {
  tagName: string;
  getAttribute(name: string): string | null;
  /**
   * Throws `TypeError: Parser error: No end tag.` when the element is void (`<br>`, `<hr>`,
   * `<img>`) — verified in this repo's workerd runtime. There is no `canHaveContent` property in
   * this version to test first, so callers must catch. See `trackEndTag` in wikimedia-mcp/src/html.ts.
   */
  onEndTag(handler: () => void): void;
}

interface HtmlRewriterTextChunk {
  text: string;
  lastInTextNode: boolean;
}
