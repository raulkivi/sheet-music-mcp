// The one way score SVG reaches the DOM. The SVG comes from Verovio in the page or from a server
// tool, and a host or server could hand over something else, so it is rebuilt before innerHTML
// sees it: scripts, foreign objects and attribute animation are cut out with their content, event
// attributes and every link that is not an internal reference or an inline image are dropped,
// style rules that would fetch something are removed, and every tag is re-written with quoted
// attributes, so what the browser parses is what was checked. No DOM needed: it is a small
// tokenizer, so it runs the same in Node tests and in the page.

const DENIED_ELEMENTS = new Set([
  "script", "foreignobject", "iframe", "object", "embed", "set", "animate", "handler", "listener", "audio", "video", "canvas",
  // HTML elements whose content the browser does not parse as markup; none belongs in a score.
  "textarea", "xmp", "noscript", "noembed", "noframes", "plaintext", "template",
]);
const LINK_ATTRIBUTES = new Set(["href", "src", "action", "formaction", "poster"]);
const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", colon: ":", tab: "\t", newline: "\n" };
// A named character reference decodeEntities does not know (the browser knows them all, and
// `&lpar;` is `(`): CSS text that still holds one is refused.
const UNDECODED_REFERENCE = /&[a-z][a-z0-9]*;/i;
const INLINE_IMAGE = /^data:image\/(png|jpe?g|gif|webp)[;,]/;
const RISKY_STYLE = /expression\s*\(|javascript:|@import|behavior\s*:|-moz-binding/i;
// CSS functions that fetch without url(): image-set("..."), cross-fade("..."), image("...") and src("...").
const FETCHING_FUNCTION = /image-set\s*\(|cross-fade\s*\(|(?<![\w-])(?:src|image)\s*\(/i;

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1]?.toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** What a browser would see in a link value: entities decoded, whitespace and control characters gone, lowercase. */
const effectiveLink = (value: string): string => decodeEntities(value).replace(/[\u0000-\u0020\u007f-\u009f]/g, "").toLowerCase();

function linkAllowed(value: string): boolean {
  const link = effectiveLink(value);
  return link.startsWith("#") || INLINE_IMAGE.test(link);
}

/** Whether a url(...) argument stays in the document: `#id`, or inline data where `allowData`. */
function urlTargetInside(argument: string, allowData: boolean): boolean {
  let target = argument.trimStart();
  if (target.startsWith("'") || target.startsWith('"')) target = target.slice(1).trimStart();
  return target.startsWith("#") || (allowData && target.toLowerCase().startsWith("data:"));
}

/**
 * True when CSS text could make the page fetch something. Text with a backslash or an unknown named
 * character reference is refused whole: either can spell any name checked here (`u\72l(` is `url(`).
 */
function cssFetches(css: string, allowData: boolean): boolean {
  if (css.includes("\\") || UNDECODED_REFERENCE.test(css) || RISKY_STYLE.test(css) || FETCHING_FUNCTION.test(css)) return true;
  const lower = css.toLowerCase();
  for (let at = lower.indexOf("url("); at !== -1; at = lower.indexOf("url(", at + 4)) {
    if (!urlTargetInside(css.slice(at + 4, at + 68), allowData)) return true;
  }
  return false;
}

function attributeAllowed(name: string, value: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith("on")) return false;
  if (LINK_ATTRIBUTES.has(lower.slice(lower.lastIndexOf(":") + 1))) return linkAllowed(value);
  const text = decodeEntities(value);
  if (lower === "style") return !cssFetches(text, true);
  // Presentation attributes (filter, mask, fill, cursor ...) are CSS values: internal references only.
  // Text without a parenthesis (also spelled `&lpar;`) holds no CSS function and is kept as it is.
  if (!text.includes("(") && !/&lpar;/i.test(text)) return true;
  return !cssFetches(text, false);
}

const escapeCdata = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// `<` and `>` are escaped too: outside the SVG namespace the browser reads style, title, textarea and
// similar elements as raw text that ends at the first matching end tag, even inside a quoted value.
const quote = (value: string): string => `"${value.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}"`;
const localName = (name: string): string => name.slice(name.lastIndexOf(":") + 1).toLowerCase();

/**
 * A style element's rules without the ones that fetch; nothing at all when the text has a CSS
 * escape. In SVG the browser decodes character references in style text, so they are decoded
 * before the check and the result is escaped again.
 */
function cleanCss(source: string): string {
  return escapeCdata(cleanDecodedCss(decodeEntities(source)));
}

function cleanDecodedCss(css: string): string {
  if (css.includes("\\") || UNDECODED_REFERENCE.test(css)) return "";
  return css
    .replace(/@import[^;]*;?/gi, "")
    .replace(/url\(([^)]*)(\)|$)/gi, (whole, argument: string) => (urlTargetInside(argument, true) ? whole : "none"))
    .replace(/(?:-webkit-)?(?:image-set|cross-fade)\s*\([^;{}]*|(?<![\w-])(?:src|image)\s*\([^;{}]*/gi, "none");
}

/** The end of a tag that starts at `from`: its attributes, whether it is self-closing, and where it stops. */
function readTag(source: string, from: number): { name: string; attributes: string[]; selfClosing: boolean; end: number } | undefined {
  const head = /^<([A-Za-z_][\w:.-]*)/.exec(source.slice(from, from + 200));
  if (!head) return undefined;
  const name = head[1] as string;
  let i = from + head[0].length;
  const attributes: string[] = [];
  const pair = /\s*([^\s=/>"'<]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/y;
  for (;;) {
    while (/\s/.test(source[i] ?? "")) i++;
    if (i >= source.length) return undefined;
    if (source[i] === ">") return { name, attributes, selfClosing: false, end: i + 1 };
    if (source[i] === "/") {
      if (source[i + 1] === ">") return { name, attributes, selfClosing: true, end: i + 2 };
      i++;
      continue;
    }
    pair.lastIndex = i;
    const match = pair.exec(source);
    if (!match) {
      i++;
      continue;
    }
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if (attributeAllowed(match[1] as string, value)) attributes.push(`${match[1]}=${quote(value)}`);
    i = pair.lastIndex;
  }
}

/** The index just after the end tag that closes the element opened at `from`; the source length if it never closes. */
function skipElement(source: string, from: number, name: string): number {
  const lower = localName(name);
  const tags = /<(\/?)([A-Za-z_][\w:.-]*)[^>]*?(\/?)>/g;
  tags.lastIndex = from;
  let depth = 1;
  for (let match = tags.exec(source); match; match = tags.exec(source)) {
    if (localName(match[2] as string) !== lower || match[3] === "/") continue;
    depth += match[1] === "/" ? -1 : 1;
    if (depth === 0) return tags.lastIndex;
  }
  return source.length;
}

/** `svg` with everything that could run or fetch removed; the drawing itself is kept as it was. */
export function sanitizeSvg(svg: string): string {
  let out = "";
  let i = 0;
  let inStyle = false;
  let styleText = "";
  const emit = (text: string): void => {
    if (inStyle) styleText += text;
    else out += text;
  };
  while (i < svg.length) {
    const lt = svg.indexOf("<", i);
    if (lt === -1) {
      emit(svg.slice(i));
      break;
    }
    emit(svg.slice(i, lt));
    i = lt;
    if (svg.startsWith("<!--", i)) {
      const end = svg.indexOf("-->", i + 4);
      i = end === -1 ? svg.length : end + 3;
    } else if (svg.startsWith("<![CDATA[", i)) {
      const end = svg.indexOf("]]>", i + 9);
      emit(escapeCdata(svg.slice(i + 9, end === -1 ? svg.length : end)));
      i = end === -1 ? svg.length : end + 3;
    } else if (svg.startsWith("<?", i)) {
      const end = svg.indexOf("?>", i + 2);
      i = end === -1 ? svg.length : end + 2;
    } else if (svg.startsWith("<!", i)) {
      const subset = svg.indexOf("[", i);
      const close = svg.indexOf(">", i);
      const end = subset !== -1 && (close === -1 || subset < close) ? svg.indexOf("]>", subset) + 1 : close;
      i = end <= 0 ? svg.length : end + 1;
    } else if (svg.startsWith("</", i)) {
      const end = svg.indexOf(">", i);
      const name = svg.slice(i + 2, end === -1 ? svg.length : end).trim();
      i = end === -1 ? svg.length : end + 1;
      if (DENIED_ELEMENTS.has(localName(name)) || !/^[A-Za-z_][\w:.-]*$/.test(name)) continue;
      if (inStyle && localName(name) === "style") {
        out += cleanCss(styleText);
        inStyle = false;
        styleText = "";
      }
      out += `</${name}>`;
    } else {
      const tag = readTag(svg, i);
      if (!tag) {
        emit("&lt;");
        i += 1;
        continue;
      }
      i = tag.end;
      if (DENIED_ELEMENTS.has(localName(tag.name))) {
        if (!tag.selfClosing) i = skipElement(svg, i, tag.name);
        continue;
      }
      out += `<${tag.name}${tag.attributes.map((a) => ` ${a}`).join("")}${tag.selfClosing ? "/" : ""}>`;
      if (localName(tag.name) === "style" && !tag.selfClosing) inStyle = true;
    }
  }
  return out + (inStyle ? cleanCss(styleText) : "");
}

/** Puts the sanitized SVG into `target`: the one place score markup is assigned to the DOM. */
export function setSvg(target: Element, svg: string): void {
  target.innerHTML = sanitizeSvg(svg);
}
