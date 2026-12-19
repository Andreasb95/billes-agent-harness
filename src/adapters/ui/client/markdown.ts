export function getMarkdownScript(): string {
  return `
  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function highlightCode(escaped, lang) {
    const l = (lang || '').toLowerCase();
    if (l === 'xml' || l === 'html') {
      return escaped
        .replace(/(&lt;\\/?[A-Za-z0-9_:-]+|\\/?&gt;)/g, '<span class="tok-tag">$1</span>')
        .replace(/(&quot;[^&]*?&quot;)/g, '<span class="tok-str">$1</span>');
    }
    let out = escaped;
    out = out.replace(/(\\/\\/.*$)/gm, '<span class="tok-cmt">$1</span>');
    out = out.replace(/(&quot;[^&\\n]*?&quot;|'[^'\\n]*?')/g, '<span class="tok-str">$1</span>');
    out = out.replace(/\\b(public|private|global|class|interface|trigger|extends|implements|static|final|void|return|if|else|for|while|try|catch|throw|new|with|sharing|without|SELECT|FROM|WHERE|IN|AND|OR|LIMIT|ORDER|BY|const|let|var|async|await|function|export|import|true|false|null)\\b/g, '<span class="tok-kw">$1</span>');
    out = out.replace(/\\b(\\d+(?:\\.\\d+)?)\\b/g, '<span class="tok-num">$1</span>');
    return out;
  }

  function formatInlineMarkdown(escapedLine) {
    return escapedLine
      .replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer" style="color:var(--accent);text-decoration:underline;">$1</a>')
      .replace(/\\x60([^\\x60]+)\\x60/g, '<code>$1</code>')
      .replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\\*([^*]+)\\*(?!\\*)/g, '$1<em>$2</em>');
  }

  function renderCodeBlock(lang, codeLines) {
    const raw = codeLines.join('\\n');
    const l = (lang || '').trim().toLowerCase();
    if (l === 'mermaid' && typeof window !== 'undefined' && window.mermaid) {
      return '<div class="mermaid-wrap"><div class="mermaid">' + raw + '</div></div>';
    }
    const highlighted = highlightCode(raw, lang);
    const label = escapeHtml(lang || 'code');
    const encoded = encodeURIComponent(raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    return '<div class="code-block-wrap">' +
      '<div class="code-block-header"><span>' + label + '</span>' +
      '<button type="button" class="btn-secondary btn-xs copy-code-btn" data-code="' + encoded + '">Copy</button></div>' +
      '<pre><code>' + highlighted + '</code></pre></div>';
  }

  function renderMarkdown(md) {
    const safe = escapeHtml(md || '');
    const lines = safe.split(/\\r?\\n/);
    const out = [];
    let listTag = null;
    let inCode = false;
    let codeLang = '';
    let codeLines = [];
    let tableRows = [];

    const closeList = () => {
      if (listTag) {
        out.push('</' + listTag + '>');
        listTag = null;
      }
    };

    const flushTable = () => {
      if (tableRows.length === 0) return;
      const rows = tableRows.filter((r) => !/^\\s*\\|?[\\s:-]+(\\|[\\s:-]+)+\\|?\\s*$/.test(r));
      if (rows.length > 0) {
        out.push('<table>');
        rows.forEach((row, idx) => {
          const cells = row.replace(/^\\|/, '').replace(/\\|$/, '').split('|').map((c) => c.trim());
          const tag = idx === 0 ? 'th' : 'td';
          if (idx === 0) out.push('<thead>');
          if (idx === 1) out.push('<tbody>');
          out.push('<tr>' + cells.map((c) => '<' + tag + '>' + formatInlineMarkdown(c) + '</' + tag + '>').join('') + '</tr>');
          if (idx === 0) out.push('</thead>');
        });
        if (rows.length > 1) out.push('</tbody>');
        out.push('</table>');
      }
      tableRows = [];
    };

    for (const line of lines) {
      if (line.startsWith('\\x60\\x60\\x60')) {
        closeList();
        flushTable();
        if (!inCode) {
          inCode = true;
          codeLang = line.slice(3).trim();
          codeLines = [];
        } else {
          out.push(renderCodeBlock(codeLang, codeLines));
          inCode = false;
          codeLang = '';
        }
        continue;
      }

      if (inCode) {
        codeLines.push(line);
        continue;
      }

      if (/^\\s*\\|.*\\|\\s*$/.test(line)) {
        closeList();
        tableRows.push(line);
        continue;
      } else {
        flushTable();
      }

      const h3 = line.match(/^###\\s+(.*)$/);
      const h2 = line.match(/^##\\s+(.*)$/);
      const h1 = line.match(/^#\\s+(.*)$/);
      const bq = line.match(/^&gt;\\s?(.*)$/);
      const ul = line.match(/^\\s*[-*]\\s+(.*)$/);
      const ol = line.match(/^\\s*\\d+\\.\\s+(.*)$/);

      if (h3) {
        closeList();
        out.push('<h3>' + formatInlineMarkdown(h3[1]) + '</h3>');
      } else if (h2) {
        closeList();
        out.push('<h2>' + formatInlineMarkdown(h2[1]) + '</h2>');
      } else if (h1) {
        closeList();
        out.push('<h1>' + formatInlineMarkdown(h1[1]) + '</h1>');
      } else if (bq) {
        closeList();
        out.push('<blockquote>' + formatInlineMarkdown(bq[1]) + '</blockquote>');
      } else if (ul) {
        if (listTag && listTag !== 'ul') closeList();
        if (!listTag) { out.push('<ul>'); listTag = 'ul'; }
        out.push('<li>' + formatInlineMarkdown(ul[1]) + '</li>');
      } else if (ol) {
        if (listTag && listTag !== 'ol') closeList();
        if (!listTag) { out.push('<ol>'); listTag = 'ol'; }
        out.push('<li>' + formatInlineMarkdown(ol[1]) + '</li>');
      } else if (line.trim() === '') {
        closeList();
      } else {
        closeList();
        out.push('<p>' + formatInlineMarkdown(line) + '</p>');
      }
    }

    closeList();
    flushTable();
    if (inCode) {
      out.push(renderCodeBlock(codeLang, codeLines));
    }
    return out.join('');
  }

  function renderMermaidDiagrams(container) {
    if (!container || typeof window === 'undefined' || !window.mermaid) return;
    const nodes = container.querySelectorAll('.mermaid:not([data-processed="true"])');
    if (!nodes || nodes.length === 0) return;
    try {
      const theme = document.documentElement.getAttribute('data-theme') === 'light' ? 'default' : 'dark';
      window.mermaid.initialize({ startOnLoad: false, theme, securityLevel: 'loose' });
      Promise.resolve(window.mermaid.run({ nodes })).catch(() => {});
    } catch {}
  }
  `;
}
