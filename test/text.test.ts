import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { docxToText, extractFileText, htmlToText, pptxToText } from "../src/text.js";

describe("text extraction", () => {
  it("converts html", () => {
    expect(htmlToText("<p>Hello &amp; <b>world</b></p><script>x()</script><p>2&nbsp;pm</p>")).toBe("Hello & world\n2 pm");
  });

  it("reads pptx slides in numeric order", () => {
    const slide = (t: string) => strToU8(`<p:sld><a:t>${t}</a:t><a:t>more &amp; more</a:t></p:sld>`);
    const zip = zipSync({ "ppt/slides/slide10.xml": slide("ten"), "ppt/slides/slide2.xml": slide("two"), "ppt/slides/slide1.xml": slide("one") });
    const t = pptxToText(zip);
    expect(t.indexOf("one")).toBeLessThan(t.indexOf("two"));
    expect(t.indexOf("two")).toBeLessThan(t.indexOf("ten"));
    expect(t).toContain("more & more");
  });

  it("reads docx paragraphs", () => {
    const zip = zipSync({ "word/document.xml": strToU8("<w:p><w:t>A</w:t><w:t>B</w:t></w:p><w:p><w:t>C</w:t></w:p>") });
    expect(docxToText(zip)).toBe("A B\nC");
  });

  it("reports unsupported types instead of throwing", async () => {
    const r = await extractFileText("a.zip", "application/zip", new Uint8Array([1]));
    expect(r.kind).toBe("unsupported");
  });

  it("reports corrupt pdfs instead of throwing", async () => {
    const r = await extractFileText("a.pdf", "application/pdf", new Uint8Array([1, 2, 3]));
    expect(r.kind).toBe("unsupported");
  });
});
