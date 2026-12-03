// Gemini: turns what the bookmarklet read off a gemini.google.com chat into the message list
// used by the .md/.html exports.
//
// Unlike ChatGPT and Claude, Gemini doesn't load a chat as one block of data the page can hand
// over, so the bookmarklet reads the conversation as it's shown on screen: your prompts as text,
// Gemini's replies as their displayed HTML. This file converts those replies back to Markdown.
// Parsing happens in an inert document (DOMParser) — nothing from the chat is ever run or shown
// as live HTML.

function htmlToMarkdown(html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html");
  const out = renderBlock(doc.body);
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

const GEM_SKIP = new Set(["BUTTON", "MAT-ICON", "SVG", "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SOURCE-FOOTNOTE", "SOURCES-CAROUSEL-INLINE", "MODEL-THOUGHTS"]);
const GEM_BLOCK = new Set(["P", "DIV", "SECTION", "ARTICLE", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "PRE", "BLOCKQUOTE", "TABLE", "HR", "RESPONSE-ELEMENT", "CODE-BLOCK"]);

function renderBlock(el) {
  let out = "";
  el.childNodes.forEach(n => { out += renderNode(n, false); });
  return out;
}

function renderInline(el, inPre) {
  let out = "";
  el.childNodes.forEach(n => { out += renderNode(n, inPre); });
  return out;
}

function renderNode(n, inPre) {
  if (n.nodeType === 3) return inPre ? n.textContent : n.textContent.replace(/\s+/g, " ");
  if (n.nodeType !== 1) return "";
  const tag = n.tagName;
  if (GEM_SKIP.has(tag)) return "";
  if (n.classList && (n.classList.contains("code-block-decoration") || n.classList.contains("cdk-visually-hidden"))) return "";
  if (n.dataset && n.dataset.math) {
    const block = n.classList.contains("math-block");
    return block ? `\n\n$$${n.dataset.math}$$\n\n` : `$${n.dataset.math}$`;
  }
  switch (tag) {
    case "BR": return "\n";
    case "HR": return "\n\n---\n\n";
    case "P": return `\n\n${renderInline(n).trim()}\n\n`;
    case "H1": case "H2": case "H3": case "H4": case "H5": case "H6":
      return `\n\n${"#".repeat(+tag[1])} ${renderInline(n).trim()}\n\n`;
    case "STRONG": case "B": { const t = renderInline(n).trim(); return t ? `**${t}**` : ""; }
    case "EM": case "I": { const t = renderInline(n).trim(); return t ? `*${t}*` : ""; }
    case "DEL": case "S": { const t = renderInline(n).trim(); return t ? `~~${t}~~` : ""; }
    case "CODE": return inPre ? n.textContent : "`" + n.textContent + "`";
    case "A": {
      const text = renderInline(n).trim(), href = n.getAttribute("href") || "";
      return /^https?:/i.test(href) && text && text !== href ? `[${text}](${href})` : (text || href);
    }
    case "IMG": return n.getAttribute("alt") ? `[image: ${n.getAttribute("alt")}]` : "[image]";
    case "PRE": {
      const lang = (n.getAttribute("data-lang") || (n.querySelector("code") && (n.querySelector("code").className.match(/language-([\w+-]+)/) || [])[1]) || "").trim().toLowerCase();
      const code = n.textContent.replace(/\n+$/, "");
      return `\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`;
    }
    case "BLOCKQUOTE": {
      const inner = renderBlock(n).replace(/\n{3,}/g, "\n\n").trim();
      return `\n\n${inner.split("\n").map(l => "> " + l).join("\n")}\n\n`;
    }
    case "UL": case "OL": return `\n\n${renderList(n, tag === "OL")}\n\n`;
    case "TABLE": return `\n\n${renderTable(n)}\n\n`;
    default: {
      const inner = renderBlock(n);
      return GEM_BLOCK.has(tag) ? `\n\n${inner}\n\n` : inner;
    }
  }
}

function renderList(list, ordered) {
  let i = parseInt(list.getAttribute("start"), 10) || 1;
  const lines = [];
  Array.from(list.children).filter(c => c.tagName === "LI").forEach(li => {
    const body = renderBlock(li).replace(/\n{2,}/g, "\n").trim();
    const parts = body.split("\n");
    const marker = ordered ? `${i++}. ` : "- ";
    lines.push(marker + (parts[0] || ""));
    parts.slice(1).forEach(p => lines.push(" ".repeat(marker.length) + p));
  });
  return lines.join("\n");
}

function renderTable(table) {
  const rows = Array.from(table.querySelectorAll("tr")).filter(tr => tr.closest("table") === table);
  if (!rows.length) return "";
  const cells = rows.map(tr => Array.from(tr.children).filter(c => /^T[HD]$/.test(c.tagName))
    .map(c => renderInline(c).replace(/\s+/g, " ").trim().replace(/\|/g, "\\|")));
  const width = Math.max(...cells.map(r => r.length));
  const pad = r => { const x = r.slice(); while (x.length < width) x.push(""); return x; };
  const line = r => `| ${pad(r).join(" | ")} |`;
  return [line(cells[0]), `| ${Array(width).fill("---").join(" | ")} |`, ...cells.slice(1).map(line)].join("\n");
}

// data: { title, turns: [{ role: "user", text, files: [], images: n } | { role: "assistant", html }] }
function geminiTurnsToMessages(data) {
  const messages = [];
  (data && Array.isArray(data.turns) ? data.turns : []).forEach(t => {
    if (t.role === "user") {
      const attachments = (t.files || []).filter(Boolean);
      for (let k = 0; k < (t.images || 0); k++) attachments.push("(image)");
      const text = (t.text || "").replace(/^\s*You said\s*\n?/i, "").trim();
      if (text || attachments.length) messages.push({ role: "user", time: null, attachments, text });
    } else if (t.role === "assistant") {
      const text = htmlToMarkdown(t.html);
      if (text) messages.push({ role: "assistant", time: null, attachments: [], text });
    }
  });
  return messages;
}
