"use client";

import { cn } from "@/lib/utils";

/** Small, safe markdown renderer for assistant text: headings, lists, rules, bold, italic, code. No HTML is ever injected. */
function inline(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("**")) out.push(<b key={i++} className="font-semibold text-ink">{t.slice(2, -2)}</b>);
    else if (t.startsWith("`")) out.push(<code key={i++} className="rounded bg-canvas px-1 py-0.5 text-[0.92em] text-ink-2">{t.slice(1, -1)}</code>);
    else out.push(<i key={i++}>{t.slice(1, -1)}</i>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export default function Markdown({ text, className }: { text: string; className?: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const nodes: React.ReactNode[] = [];
  let list: { ordered: boolean; items: { depth: number; text: string }[] } | null = null;
  let para: string[] = [];
  let k = 0;

  const flushPara = () => {
    if (para.length) nodes.push(<p key={k++} className="leading-relaxed">{inline(para.join(" "))}</p>);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const Tag = list.ordered ? "ol" : "ul";
    nodes.push(
      <Tag key={k++} className={cn("space-y-1 pl-5", list.ordered ? "list-decimal" : "list-disc")}>
        {list.items.map((it, i) => (
          <li key={i} style={{ marginLeft: it.depth * 14 }} className="leading-relaxed marker:text-ink-4">{inline(it.text)}</li>
        ))}
      </Tag>,
    );
    list = null;
  };

  // A GitHub-style table: a header row, a |---|---| separator row, then body rows. Cells are rendered as text.
  const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  const isRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
  const isSep = (l: string) => isRow(l) && cells(l).every((c) => /^:?-{2,}:?$/.test(c));
  const flushTable = (rows: string[]) => {
    const head = cells(rows[0]);
    const align = cells(rows[1]).map((c) => (c.endsWith(":") ? (c.startsWith(":") ? "text-center" : "text-right") : "text-left"));
    nodes.push(
      <div key={k++} className="overflow-x-auto">
        <table className="w-full min-w-[320px] text-left text-[12.5px]">
          <thead className="text-[10.5px] uppercase tracking-wider text-ink-3">
            <tr>{head.map((c, i) => <th key={i} className={cn("pb-1.5 font-medium", align[i], i > 0 && "pl-3")}>{inline(c)}</th>)}</tr>
          </thead>
          <tbody>
            {rows.slice(2).map((r, ri) => (
              <tr key={ri} className="border-t border-line">
                {cells(r).map((c, ci) => <td key={ci} className={cn("py-1.5 text-ink-2", align[ci], ci === 0 && "font-medium text-ink", ci > 0 && "pl-3")}>{inline(c)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>,
    );
  };

  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    const line = raw.trimEnd();
    if (isRow(line) && li + 1 < lines.length && isSep(lines[li + 1].trimEnd())) {
      flushPara();
      flushList();
      const rows = [line, lines[li + 1].trimEnd()];
      let j = li + 2;
      while (j < lines.length && isRow(lines[j].trimEnd())) rows.push(lines[j++].trimEnd());
      flushTable(rows);
      li = j - 1;
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    const ul = line.match(/^(\s*)[-*•]\s+(.*)$/);
    const ol = line.match(/^(\s*)\d+[.)]\s+(.*)$/);
    if (!line.trim()) {
      flushPara();
      flushList();
    } else if (/^-{3,}$/.test(line.trim())) {
      flushPara();
      flushList();
      nodes.push(<hr key={k++} className="border-line" />);
    } else if (h) {
      flushPara();
      flushList();
      nodes.push(<p key={k++} className="pt-1 text-[12.5px] font-semibold text-ink">{inline(h[2])}</p>);
    } else if (ul || ol) {
      flushPara();
      const m = (ul ?? ol)!;
      const ordered = !!ol && !ul;
      if (list && list.ordered !== ordered) flushList();
      list = list ?? { ordered, items: [] };
      list.items.push({ depth: Math.min(Math.floor(m[1].length / 2), 2), text: m[2] });
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return <div className={cn("space-y-2 text-[13.5px] text-ink-2", className)}>{nodes}</div>;
}
