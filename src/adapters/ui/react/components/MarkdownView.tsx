import React, { useEffect, useMemo, useRef, useState } from 'react';

function escapeHtml(str: unknown): string {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function highlightCode(escaped: string, lang: string): string {
  const l = (lang || '').toLowerCase();
  if (l === 'xml' || l === 'html') {
    return escaped
      .replace(/(&lt;\/?[A-Za-z0-9_:-]+|\/?&gt;)/g, '<span class="tok-tag">$1</span>')
      .replace(/(&quot;[^&]*?&quot;)/g, '<span class="tok-str">$1</span>');
  }
  return escaped
    .replace(/(\/\/.*$)/gm, '<span class="tok-cmt">$1</span>')
    .replace(/(&quot;[^&\n]*?&quot;|'[^'\n]*?')/g, '<span class="tok-str">$1</span>')
    .replace(
      /\b(public|private|global|class|interface|trigger|extends|implements|static|final|void|return|if|else|for|while|try|catch|throw|new|with|sharing|without|SELECT|FROM|WHERE|IN|AND|OR|LIMIT|ORDER|BY|const|let|var|async|await|function|export|import|true|false|null)\b/g,
      '<span class="tok-kw">$1</span>'
    )
    .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="tok-num">$1</span>');
}

function formatInlineMarkdown(escapedLine: string): string {
  return escapedLine
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer" style="color:var(--accent);text-decoration:underline;">$1</a>'
    )
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');
}

function renderCodeBlockHtml(lang: string, codeLines: string[]): string {
  const raw = codeLines.join('\n');
  const l = (lang || '').trim().toLowerCase();
  if (l === 'mermaid' && typeof window !== 'undefined' && window.mermaid) {
    return `<div class="mermaid-wrap"><div class="mermaid">${raw}</div></div>`;
  }
  const highlighted = highlightCode(raw, lang);
  const label = escapeHtml(lang || 'code');
  const encoded = encodeURIComponent(
    raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  );
  return (
    `<div class="code-block-wrap">` +
    `<div class="code-block-header"><span>${label}</span>` +
    `<button type="button" class="btn-secondary btn-xs copy-code-btn" data-code="${encoded}">Copy</button></div>` +
    `<pre><code>${highlighted}</code></pre></div>`
  );
}

export function renderMarkdownToHtml(md: string): string {
  const safe = escapeHtml(md || '');
  const lines = safe.split(/\r?\n/);
  const out: string[] = [];
  let listTag: 'ul' | 'ol' | null = null;
  let inCode = false;
  let codeLang = '';
  let codeLines: string[] = [];
  let tableRows: string[][] = [];

  const closeList = () => {
    if (listTag) {
      out.push(`</${listTag}>`);
      listTag = null;
    }
  };

  const flushTable = () => {
    if (tableRows.length === 0) {
      return;
    }
    let html = '<table><thead><tr>';
    const headers = tableRows[0];
    headers.forEach((h) => {
      html += `<th>${formatInlineMarkdown(h.trim())}</th>`;
    });
    html += '</tr></thead><tbody>';
    for (let r = 1; r < tableRows.length; r++) {
      if (tableRows[r].every((c) => /^[-:\s]+$/.test(c))) continue;
      html += '<tr>';
      tableRows[r].forEach((c) => {
        html += `<td>${formatInlineMarkdown(c.trim())}</td>`;
      });
      html += '</tr>';
    }
    html += '</tbody></table>';
    out.push(html);
    tableRows = [];
  };

  for (const line of lines) {
    if (line.startsWith('```')) {
      closeList();
      flushTable();
      if (!inCode) {
        inCode = true;
        codeLang = line.slice(3).trim();
        codeLines = [];
      } else {
        out.push(renderCodeBlockHtml(codeLang, codeLines));
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }

    if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
      closeList();
      const cells = line.trim().slice(1, -1).split('|');
      tableRows.push(cells);
      continue;
    }
    flushTable();

    const h3 = line.match(/^###\s+(.+)$/);
    const h2 = line.match(/^##\s+(.+)$/);
    const h1 = line.match(/^#\s+(.+)$/);
    const hr = line.match(/^---+\s*$/);
    const bq = line.match(/^&gt;\s?(.*)$/);
    const ul = line.match(/^[-*]\s+(.+)$/);
    const ol = line.match(/^\d+\.\s+(.+)$/);

    if (hr) {
      closeList();
      out.push('<hr />');
    } else if (h3) {
      closeList();
      out.push(`<h3>${formatInlineMarkdown(h3[1])}</h3>`);
    } else if (h2) {
      closeList();
      out.push(`<h2>${formatInlineMarkdown(h2[1])}</h2>`);
    } else if (h1) {
      closeList();
      out.push(`<h1>${formatInlineMarkdown(h1[1])}</h1>`);
    } else if (bq) {
      closeList();
      out.push(`<blockquote>${formatInlineMarkdown(bq[1])}</blockquote>`);
    } else if (ul) {
      if (listTag && listTag !== 'ul') closeList();
      if (!listTag) {
        out.push('<ul>');
        listTag = 'ul';
      }
      out.push(`<li>${formatInlineMarkdown(ul[1])}</li>`);
    } else if (ol) {
      if (listTag && listTag !== 'ol') closeList();
      if (!listTag) {
        out.push('<ol>');
        listTag = 'ol';
      }
      out.push(`<li>${formatInlineMarkdown(ol[1])}</li>`);
    } else if (line.trim() === '') {
      closeList();
    } else {
      closeList();
      out.push(`<p>${formatInlineMarkdown(line)}</p>`);
    }
  }

  closeList();
  flushTable();
  if (inCode) {
    out.push(renderCodeBlockHtml(codeLang, codeLines));
  }
  return out.join('');
}

export const MarkdownView: React.FC<{ content: string; className?: string; isStreaming?: boolean }> = React.memo(
  ({ content, className, isStreaming = false }) => {
    const ref = useRef<HTMLDivElement>(null);
    const [throttledContent, setThrottledContent] = useState(content);
    const lastUpdateRef = useRef<number>(0);

    useEffect(() => {
      if (!isStreaming) {
        setThrottledContent(content);
        return;
      }
      const now = Date.now();
      const elapsed = now - lastUpdateRef.current;
      if (elapsed >= 120) {
        lastUpdateRef.current = now;
        setThrottledContent(content);
        return;
      }
      const timer = setTimeout(() => {
        lastUpdateRef.current = Date.now();
        setThrottledContent(content);
      }, 120 - elapsed);
      return () => clearTimeout(timer);
    }, [content, isStreaming]);

    const html = useMemo(() => renderMarkdownToHtml(throttledContent), [throttledContent]);

    useEffect(() => {
      if (isStreaming) {
        return;
      }
      const el = ref.current;
      if (!el || typeof window === 'undefined' || !window.mermaid) {
        return;
      }
      const nodes = el.querySelectorAll('.mermaid:not([data-processed="true"])');
      if (!nodes || nodes.length === 0) {
        return;
      }
      try {
        const theme = document.documentElement.getAttribute('data-theme') === 'light' ? 'default' : 'dark';
        window.mermaid.initialize({ startOnLoad: false, theme, securityLevel: 'loose' });
        Promise.resolve(window.mermaid.run({ nodes })).catch(() => {});
      } catch {}
    }, [html, isStreaming]);

    return <div ref={ref} className={className} dangerouslySetInnerHTML={{ __html: html }} />;
  }
);
