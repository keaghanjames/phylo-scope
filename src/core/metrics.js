// Text metrics for the PDF standard fonts, shared by layout (browser + node) and PDF export,
// so the space reserved for labels matches what is drawn.
import { jsPDF } from "jspdf";

let doc = null;
const cache = new Map();

export const FONTS = {
  Helvetica: { pdf: "helvetica", css: "Helvetica, Arial, sans-serif" },
  Times: { pdf: "times", css: "'Times New Roman', Times, serif" },
  Courier: { pdf: "courier", css: "'Courier New', Courier, monospace" },
};

export function textWidth(text, size, family = "Helvetica", italic = false, bold = false) {
  if (!text) return 0;
  const key = family + (italic ? "i" : "") + (bold ? "b" : "") + "|" + text;
  let w = cache.get(key);
  if (w === undefined) {
    if (!doc) doc = new jsPDF({ unit: "pt" });
    const style = bold && italic ? "bolditalic" : bold ? "bold" : italic ? "italic" : "normal";
    doc.setFont((FONTS[family] || FONTS.Helvetica).pdf, style);
    w = doc.getStringUnitWidth(String(text));
    if (cache.size > 20000) cache.clear();
    cache.set(key, w);
  }
  return w * size;
}
