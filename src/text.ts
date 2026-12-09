import { unzipSync, strFromU8 } from "fflate";
import { extractText, getDocumentProxy } from "unpdf";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function xmlTexts(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`, "g");
  const out: string[] = [];
  for (const m of xml.matchAll(re)) out.push(decodeEntities(m[1] ?? ""));
  return out.join(" ");
}

export function pptxToText(data: Uint8Array): string {
  const files = unzipSync(data, { filter: (f) => /^ppt\/slides\/slide\d+\.xml$/.test(f.name) });
  return Object.keys(files)
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)?.[1]) - Number(b.match(/(\d+)\.xml$/)?.[1]))
    .map((name, i) => `--- Slide ${i + 1} ---\n${xmlTexts(strFromU8(files[name]!), "a:t")}`)
    .join("\n\n");
}

export function docxToText(data: Uint8Array): string {
  const files = unzipSync(data, { filter: (f) => f.name === "word/document.xml" });
  const xml = files["word/document.xml"];
  if (!xml) return "";
  return strFromU8(xml)
    .split(/<\/w:p>/)
    .map((p) => xmlTexts(p, "w:t"))
    .filter(Boolean)
    .join("\n");
}

export type Extracted = { kind: "text"; text: string } | { kind: "unsupported"; reason: string };

export async function extractFileText(name: string, mime: string, data: Uint8Array): Promise<Extracted> {
  const lower = name.toLowerCase();
  const is = (ext: string) => lower.endsWith(ext);
  try {
    if (mime === "application/pdf" || is(".pdf")) {
      const pdf = await getDocumentProxy(new Uint8Array(data));
      const { text } = await extractText(pdf, { mergePages: true });
      return { kind: "text", text: Array.isArray(text) ? text.join("\n") : text };
    }
    if (is(".pptx")) return { kind: "text", text: pptxToText(data) };
    if (is(".docx")) return { kind: "text", text: docxToText(data) };
    if (mime.includes("html") || is(".html") || is(".htm")) {
      return { kind: "text", text: htmlToText(Buffer.from(data).toString("utf8")) };
    }
    if (mime.startsWith("text/") || [".txt", ".md", ".csv", ".json", ".py", ".java", ".c", ".cpp", ".js", ".ts", ".sql", ".tex"].some(is)) {
      return { kind: "text", text: Buffer.from(data).toString("utf8") };
    }
  } catch (e) {
    return { kind: "unsupported", reason: `Could not parse ${name}: ${(e as Error).message}` };
  }
  return { kind: "unsupported", reason: `No text extractor for ${mime || "unknown type"} (${name}). Supported: PDF, PPTX, DOCX, HTML, plain text.` };
}
