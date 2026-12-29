export interface StripApexOptions {
  /** Keep opening/closing single quotes around cleared string literals (default: true). */
  keepStringDelimiters?: boolean;
}

export interface ApexClassDeclarationInfo {
  name: string;
  kind: 'class' | 'interface' | 'enum';
  sharing: 'with sharing' | 'without sharing' | 'inherited sharing' | 'none';
  isTopLevel: boolean;
  line: number;
}

export interface InvocableMethodAnnotationInfo {
  line: number;
  rawParams: string;
  label?: string;
  description?: string;
}

export interface ApexAstAnalysis {
  strippedSource: string;
  classes: ApexClassDeclarationInfo[];
  isTestClass: boolean;
  hasSeeAllDataTrue: boolean;
  hasDeprecatedSystemAssert: boolean;
  hasModernAssert: boolean;
  soqlInLoopLines: number[];
  dmlInLoopLines: number[];
  hardcodedIdLines: number[];
  invocableMethods: InvocableMethodAnnotationInfo[];
}

/**
 * Strips Apex `//` line comments, `/* ... *\/` block comments, and `'...'` string literal contents
 * while preserving exact line counts and character offsets so regex/lexer checks never suffer
 * false positives from comments or string literals.
 */
export function stripApexCommentsAndStrings(source: string, options?: StripApexOptions): string {
  const keepQuotes = options?.keepStringDelimiters !== false;
  const len = source.length;
  const out = new Array<string>(len);
  let i = 0;

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : '';

    // Line comment: // ...
    if (ch === '/' && next === '/') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < len && source[i] !== '\n') {
        out[i] = source[i] === '\r' ? '\r' : ' ';
        i++;
      }
      continue;
    }

    // Block comment: /* ... */
    if (ch === '/' && next === '*') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < len) {
        if (source[i] === '*' && i + 1 < len && source[i + 1] === '/') {
          out[i] = ' ';
          out[i + 1] = ' ';
          i += 2;
          break;
        }
        out[i] = source[i] === '\n' || source[i] === '\r' ? source[i] : ' ';
        i++;
      }
      continue;
    }

    // Single-quoted Apex string literal: '...'
    if (ch === "'") {
      out[i] = keepQuotes ? "'" : ' ';
      i++;
      while (i < len) {
        const c = source[i];
        if (c === '\\' && i + 1 < len) {
          out[i] = ' ';
          out[i + 1] = source[i + 1] === '\n' || source[i + 1] === '\r' ? source[i + 1] : ' ';
          i += 2;
          continue;
        }
        if (c === "'") {
          out[i] = keepQuotes ? "'" : ' ';
          i++;
          break;
        }
        out[i] = c === '\n' || c === '\r' ? c : ' ';
        i++;
      }
      continue;
    }

    out[i] = ch;
    i++;
  }

  return out.join('');
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

function parseApexStringAttr(rawParams: string, attrName: string): string | undefined {
  const regex = new RegExp(`\\b${attrName}\\s*=\\s*'((?:\\\\.|[^'\\\\])*)'`, 'i');
  const m = rawParams.match(regex);
  if (!m) return undefined;
  return m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\').trim();
}

function extractInvocableMethods(rawSource: string, stripped: string): InvocableMethodAnnotationInfo[] {
  const results: InvocableMethodAnnotationInfo[] = [];
  const regex = /@InvocableMethod\b/gi;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(stripped)) !== null) {
    const startIdx = match.index;
    const line = lineNumberAt(stripped, startIdx);
    let cursor = startIdx + match[0].length;
    while (cursor < stripped.length && /\s/.test(stripped[cursor])) {
      cursor++;
    }
    if (stripped[cursor] !== '(') {
      results.push({ line, rawParams: '' });
      continue;
    }

    // Balance parentheses using rawSource while respecting single-quoted strings
    let depth = 0;
    let endIdx = cursor;
    let inStr = false;
    while (endIdx < rawSource.length) {
      const c = rawSource[endIdx];
      if (inStr) {
        if (c === '\\') {
          endIdx += 2;
          continue;
        }
        if (c === "'") {
          inStr = false;
        }
      } else {
        if (c === "'") {
          inStr = true;
        } else if (c === '(') {
          depth++;
        } else if (c === ')') {
          depth--;
          if (depth === 0) {
            break;
          }
        }
      }
      endIdx++;
    }

    const rawParams = rawSource.slice(cursor + 1, endIdx);
    results.push({
      line,
      rawParams,
      label: parseApexStringAttr(rawParams, 'label'),
      description: parseApexStringAttr(rawParams, 'description'),
    });
  }

  return results;
}

interface Token {
  type: 'word' | 'symbol';
  value: string;
  lower: string;
  offset: number;
}

function tokenizeStrippedApex(stripped: string): Token[] {
  const tokens: Token[] = [];
  const regex = /@[A-Za-z_][A-Za-z0-9_]*|[A-Za-z_][A-Za-z0-9_]*|[{}()[\];.,=]/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(stripped)) !== null) {
    const val = m[0];
    const isSymbol = val.length === 1 && '{}()[];.,='.includes(val);
    tokens.push({
      type: isSymbol ? 'symbol' : 'word',
      value: val,
      lower: val.toLowerCase(),
      offset: m.index,
    });
  }
  return tokens;
}

/**
 * Performs lightweight structural lexing & brace/loop-scope analysis over Apex code
 * after stripping all comments and string literal contents.
 */
export function analyzeApexAst(source: string): ApexAstAnalysis {
  const stripped = stripApexCommentsAndStrings(source);
  const tokens = tokenizeStrippedApex(stripped);
  const classes: ApexClassDeclarationInfo[] = [];
  const soqlInLoopLines = new Set<number>();
  const dmlInLoopLines = new Set<number>();

  const isTestClass = /@isTest\b/i.test(stripped) || /\btestMethod\b/i.test(stripped);
  const hasSeeAllDataTrue = /@isTest\s*\([^)]*\bSeeAllData\s*=\s*true\b/i.test(stripped);
  const hasDeprecatedSystemAssert = /\bSystem\s*\.\s*assert(?:Equals|NotEquals)?\s*\(/i.test(stripped);
  const hasModernAssert = /\bAssert\s*\.\s*[A-Za-z_][A-Za-z0-9_]*\s*\(/.test(stripped);

  let braceDepth = 0;
  let bracketDepth = 0;
  // Active loop brace depths (for braced loops) or 'single' (for unbraced single-statement loop bodies)
  const loopBraceStack: number[] = [];
  let pendingSingleStatementLoop = false;
  let awaitingLoopBody = false;
  let loopHeaderParenDepth = 0;
  let inDoLoopPendingBody = false;

  const DML_KEYWORDS = new Set(['insert', 'update', 'upsert', 'delete', 'undelete']);

  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];

    // Track loop header `( ... )` after `for` / `while`
    if (awaitingLoopBody) {
      const inOuterLoop = loopBraceStack.length > 0 || pendingSingleStatementLoop;
      if (inOuterLoop && tok.value === '[' && tokens[idx + 1]?.lower === 'select') {
        soqlInLoopLines.add(lineNumberAt(stripped, tok.offset));
      } else if (
        inOuterLoop &&
        tok.type === 'word' &&
        tok.lower === 'database' &&
        tokens[idx + 1]?.value === '.' &&
        tokens[idx + 2]?.type === 'word' &&
        /^query(?:locator)?$/i.test(tokens[idx + 2].value)
      ) {
        soqlInLoopLines.add(lineNumberAt(stripped, tok.offset));
      }
      if (tok.value === '(') {
        loopHeaderParenDepth++;
        continue;
      }
      if (tok.value === ')') {
        loopHeaderParenDepth--;
        if (loopHeaderParenDepth <= 0) {
          awaitingLoopBody = false;
          const nextTok = tokens[idx + 1];
          if (nextTok?.value === ';') {
            // Empty loop body or `do { ... } while (...);`
            pendingSingleStatementLoop = false;
          } else if (nextTok?.value === '{') {
            loopBraceStack.push(braceDepth + 1);
          } else {
            pendingSingleStatementLoop = true;
          }
        }
        continue;
      }
      continue;
    }

    if (inDoLoopPendingBody) {
      inDoLoopPendingBody = false;
      if (tok.value === '{') {
        loopBraceStack.push(braceDepth + 1);
      } else {
        pendingSingleStatementLoop = true;
      }
    }

    if (tok.value === '{') {
      braceDepth++;
      continue;
    }
    if (tok.value === '}') {
      while (loopBraceStack.length > 0 && loopBraceStack[loopBraceStack.length - 1] === braceDepth) {
        loopBraceStack.pop();
      }
      braceDepth = Math.max(0, braceDepth - 1);
      continue;
    }
    if (tok.value === '[') {
      bracketDepth++;
      const nextTok = tokens[idx + 1];
      const inLoop = loopBraceStack.length > 0 || pendingSingleStatementLoop;
      if (inLoop && nextTok?.lower === 'select') {
        soqlInLoopLines.add(lineNumberAt(stripped, tok.offset));
      }
      continue;
    }
    if (tok.value === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (tok.value === ';') {
      if (bracketDepth === 0 && pendingSingleStatementLoop) {
        pendingSingleStatementLoop = false;
      }
      continue;
    }

    // Detect `for (...)`, `while (...)`, `do { ... }`
    if (tok.type === 'word' && (tok.lower === 'for' || tok.lower === 'while')) {
      const nextTok = tokens[idx + 1];
      if (nextTok?.value === '(') {
        awaitingLoopBody = true;
        loopHeaderParenDepth = 0;
        continue;
      }
    }
    if (tok.type === 'word' && tok.lower === 'do') {
      inDoLoopPendingBody = true;
      continue;
    }

    // Detect DML inside loop
    const inLoop = loopBraceStack.length > 0 || pendingSingleStatementLoop;
    if (inLoop && bracketDepth === 0 && tok.type === 'word') {
      const prevTok = tokens[idx - 1];
      if (DML_KEYWORDS.has(tok.lower) && prevTok?.value !== '.') {
        dmlInLoopLines.add(lineNumberAt(stripped, tok.offset));
      } else if (
        tok.lower === 'database' &&
        tokens[idx + 1]?.value === '.' &&
        tokens[idx + 2]?.type === 'word' &&
        /^(insert|update|upsert|delete|undelete|query|querylocator)$/i.test(tokens[idx + 2].value)
      ) {
        if (tokens[idx + 2].lower.startsWith('query')) {
          soqlInLoopLines.add(lineNumberAt(stripped, tok.offset));
        } else {
          dmlInLoopLines.add(lineNumberAt(stripped, tok.offset));
        }
      }
    }

    // Detect class / interface / enum declarations
    if (tok.type === 'word' && (tok.lower === 'class' || tok.lower === 'interface' || tok.lower === 'enum')) {
      const prevTok = tokens[idx - 1];
      // Ignore `.class` type literals (e.g. AccountService.class)
      if (prevTok?.value === '.') continue;
      const nameTok = tokens[idx + 1];
      if (!nameTok || nameTok.type !== 'word') continue;

      let sharing: ApexClassDeclarationInfo['sharing'] = 'none';
      // Look back up to 6 modifier tokens before `class`
      for (let back = idx - 1; back >= Math.max(0, idx - 7); back--) {
        const b = tokens[back];
        if (b.value === '{' || b.value === '}' || b.value === ';') break;
        if (b.lower === 'sharing' && back > 0) {
          const mode = tokens[back - 1].lower;
          if (mode === 'with') sharing = 'with sharing';
          else if (mode === 'without') sharing = 'without sharing';
          else if (mode === 'inherited') sharing = 'inherited sharing';
          break;
        }
      }

      classes.push({
        name: nameTok.value,
        kind: tok.lower as 'class' | 'interface' | 'enum',
        sharing,
        isTopLevel: braceDepth === 0,
        line: lineNumberAt(stripped, tok.offset),
      });
    }
  }

  return {
    strippedSource: stripped,
    classes,
    isTestClass,
    hasSeeAllDataTrue,
    hasDeprecatedSystemAssert,
    hasModernAssert,
    soqlInLoopLines: Array.from(soqlInLoopLines).sort((a, b) => a - b),
    dmlInLoopLines: Array.from(dmlInLoopLines).sort((a, b) => a - b),
    hardcodedIdLines: detectHardcodedSalesforceIds(source),
    invocableMethods: extractInvocableMethods(source, stripped),
  };
}

const HARDCODED_SF_ID_LITERAL_REGEX =
  /'(?:001|003|005|006|00D|00Q|00T|00U|00e|00N|012|01I|01t|500|701)[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?'/g;

function detectHardcodedSalesforceIds(rawSource: string): number[] {
  // Replace comments with spaces (preserving newlines) so IDs in comments don't trigger
  const noComments = rawSource
    .replace(/\/\/[^\n\r]*/g, (m) => ' '.repeat(m.length))
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\r\n]/g, ' '));
  const lines = new Set<number>();
  let match: RegExpExecArray | null;
  while ((match = HARDCODED_SF_ID_LITERAL_REGEX.exec(noComments)) !== null) {
    lines.add(lineNumberAt(noComments, match.index));
  }
  return Array.from(lines).sort((a, b) => a - b);
}
