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
  hasTestMethods: boolean;
  isAssertionLessTestClass: boolean;
  hasSeeAllDataTrue: boolean;
  hasDeprecatedSystemAssert: boolean;
  hasModernAssert: boolean;
  hasEntryPointAnnotation: boolean;
  hasSoqlOrDml: boolean;
  hasCrudFlsEnforcement: boolean;
  missingCrudFlsOnEntryPoint: boolean;
  soqlInLoopLines: number[];
  dmlInLoopLines: number[];
  dynamicSoqlInjectionLines: number[];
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
  const hasModernAssert = /(?<!\.)\bAssert\s*\.\s*[A-Za-z_][A-Za-z0-9_]*\s*\(/i.test(stripped);
  const hasEntryPointAnnotation = /@(?:AuraEnabled|RestResource)\b/i.test(stripped);
  const hasCrudFlsEnforcement =
    /\bWITH\s+USER_MODE\b/i.test(stripped) ||
    /\bWITH\s+SECURITY_ENFORCED\b/i.test(stripped) ||
    /\bSecurity\s*\.\s*stripInaccessible\s*\(/i.test(stripped) ||
    /\bAccessLevel\s*\.\s*USER_MODE\b/i.test(stripped) ||
    /\b(?:insert|update|upsert|delete|undelete|merge)\s+as\s+user\b/i.test(stripped);

  let hasTestMethods = false;
  let hasKeywordDml = false;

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

    // Track test methods inside @IsTest classes
    if (braceDepth >= 1 && tok.type === 'word') {
      if (tok.lower === 'testmethod') {
        hasTestMethods = true;
      } else if (tok.lower === '@istest') {
        let look = idx + 1;
        if (tokens[look]?.value === '(') {
          let pDepth = 1;
          look++;
          while (look < tokens.length && pDepth > 0) {
            if (tokens[look].value === '(') pDepth++;
            else if (tokens[look].value === ')') pDepth--;
            look++;
          }
        }
        const CLASS_MODIFIERS = new Set([
          'public',
          'private',
          'protected',
          'global',
          'static',
          'virtual',
          'abstract',
          'with',
          'without',
          'inherited',
          'sharing',
        ]);
        while (
          look < tokens.length &&
          tokens[look].type === 'word' &&
          (CLASS_MODIFIERS.has(tokens[look].lower) || tokens[look].value.startsWith('@'))
        ) {
          look++;
        }
        const nextWord = tokens[look]?.lower;
        if (nextWord && nextWord !== 'class' && nextWord !== 'interface' && nextWord !== 'enum') {
          hasTestMethods = true;
        }
      }
    }

    // Track any DML keyword usage (for entry-point CRUD/FLS check)
    if (bracketDepth === 0 && tok.type === 'word') {
      const prevTok = tokens[idx - 1];
      if (
        prevTok?.value !== '.' &&
        (DML_KEYWORDS.has(tok.lower) || (tok.lower === 'merge' && tokens[idx + 1]?.value !== '('))
      ) {
        hasKeywordDml = true;
      }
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

  const hasSoqlOrDml =
    hasKeywordDml ||
    /\[\s*SELECT\b/i.test(stripped) ||
    /\bDatabase\s*\.\s*(?:query|queryWithBinds|getQueryLocator|countQuery|countQueryWithBinds)\s*\(/i.test(stripped) ||
    /\bDatabase\s*\.\s*(?:insert|update|upsert|delete|undelete|merge)(?:Immediate|Async)?\s*\(/i.test(stripped);

  const isAssertionLessTestClass =
    isTestClass && hasTestMethods && !hasModernAssert && !hasDeprecatedSystemAssert;
  const missingCrudFlsOnEntryPoint =
    !isTestClass && hasEntryPointAnnotation && hasSoqlOrDml && !hasCrudFlsEnforcement;

  return {
    strippedSource: stripped,
    classes,
    isTestClass,
    hasTestMethods,
    isAssertionLessTestClass,
    hasSeeAllDataTrue,
    hasDeprecatedSystemAssert,
    hasModernAssert,
    hasEntryPointAnnotation,
    hasSoqlOrDml,
    hasCrudFlsEnforcement,
    missingCrudFlsOnEntryPoint,
    soqlInLoopLines: Array.from(soqlInLoopLines).sort((a, b) => a - b),
    dmlInLoopLines: Array.from(dmlInLoopLines).sort((a, b) => a - b),
    dynamicSoqlInjectionLines: detectDynamicSoqlInjectionLines(stripped),
    hardcodedIdLines: detectHardcodedSalesforceIds(source),
    invocableMethods: extractInvocableMethods(source, stripped),
  };
}

function stripBalancedOuterParens(expr: string): string {
  let current = expr.trim();
  while (current.startsWith('(') && current.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < current.length; i++) {
      const c = current[i];
      if (c === '(') depth++;
      else if (c === ')') {
        depth--;
        if (depth === 0 && i < current.length - 1) {
          wrapsAll = false;
          break;
        }
      }
    }
    if (!wrapsAll) break;
    current = current.slice(1, -1).trim();
  }
  return current;
}

function splitTopLevel(expr: string, delimiter: string): string[] {
  const parts: string[] = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  let inSingleQuote = false;
  let start = 0;

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (inSingleQuote) {
      if (ch === "'") inSingleQuote = false;
      continue;
    }
    if (ch === "'") {
      inSingleQuote = true;
      continue;
    }
    if (ch === '(') parenDepth++;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === '[') bracketDepth++;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === delimiter && parenDepth === 0 && bracketDepth === 0) {
      parts.push(expr.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(expr.slice(start));
  return parts;
}

function isSafeDynamicSoqlOperand(rawOperand: string): boolean {
  const op = stripBalancedOuterParens(rawOperand);
  if (!op) return true;
  // Stripped single-quoted string literal ('   ')
  if (/^'[\s]*'$/.test(op)) return true;
  // Numeric, boolean, or null literal
  if (/^(?:\d+(?:\.\d+)?|true|false|null)$/i.test(op)) return true;
  // Wrapped in String.escapeSingleQuotes(...)
  if (/^String\s*\.\s*escapeSingleQuotes\s*\([\s\S]*\)$/i.test(op)) return true;
  return false;
}

function detectDynamicSoqlInjectionLines(stripped: string): number[] {
  const lines = new Set<number>();
  const regex = /\bDatabase\s*\.\s*(?:query|getQueryLocator)\s*\(/gi;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(stripped)) !== null) {
    const openParenIdx = match.index + match[0].length - 1;
    let depth = 1;
    let cursor = openParenIdx + 1;
    let inSingleQuote = false;

    while (cursor < stripped.length && depth > 0) {
      const ch = stripped[cursor];
      if (inSingleQuote) {
        if (ch === "'") inSingleQuote = false;
      } else if (ch === "'") {
        inSingleQuote = true;
      } else if (ch === '(') {
        depth++;
      } else if (ch === ')') {
        depth--;
      }
      cursor++;
    }

    if (depth !== 0) continue;
    const argsText = stripped.slice(openParenIdx + 1, cursor - 1);
    const firstArg = stripBalancedOuterParens(splitTopLevel(argsText, ',')[0] ?? '');
    const concatParts = splitTopLevel(firstArg, '+');
    if (concatParts.length < 2) continue;

    if (concatParts.some((part) => !isSafeDynamicSoqlOperand(part))) {
      lines.add(lineNumberAt(stripped, match.index));
    }
  }

  return Array.from(lines).sort((a, b) => a - b);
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
