// Zero-dependency comment-aware JS & CSS structural analysis helpers for static guardrails.

const REGEX_PREV_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'in',
  'instanceof',
  'of',
  'typeof',
  'void',
  'delete',
  'new',
  'await',
  'yield',
  'else',
  'do',
]);

const NON_CALL_KEYWORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'with',
  'function',
]);

const MULTI_PUNCTS = [
  '===',
  '!==',
  '...',
  '?.',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
];

function decodeEscaped(ch) {
  if (ch === 'n') return '\n';
  if (ch === 'r') return '\r';
  if (ch === 't') return '\t';
  return ch;
}

function isRegexAllowed(tokens) {
  if (tokens.length === 0) return true;
  const prev = tokens[tokens.length - 1];
  if (prev.type === 'id') return REGEX_PREV_KEYWORDS.has(prev.value);
  if (prev.type === 'punct') {
    if (prev.value === ')' && prev.controlParen) return true;
    return ![']', ')', '++', '--'].includes(prev.value);
  }
  return false;
}

export function tokenizeJs(source) {
  const tokens = [];
  const n = source.length;
  let i = 0;

  // Stack for `${...}` interpolations inside template literals.
  const templateBraceDepths = [];
  // Track opening parens to know whether `)` closes a control-flow header.
  const parenStack = [];

  const readTemplateChunk = (startIdx, isHead) => {
    let val = '';
    i = startIdx;
    while (i < n) {
      const ch = source[i];
      if (ch === '`') {
        tokens.push({
          type: 'template',
          value: val,
          head: isHead,
          tail: true,
          index: startIdx - (isHead ? 1 : 1),
        });
        i++;
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        tokens.push({
          type: 'template',
          value: val,
          head: isHead,
          tail: false,
          index: startIdx - 1,
        });
        tokens.push({ type: 'punct', value: '${', index: i });
        i += 2;
        templateBraceDepths.push(1);
        return;
      }
      if (ch === '\\' && i + 1 < n) {
        val += decodeEscaped(source[i + 1]);
        i += 2;
        continue;
      }
      val += ch;
      i++;
    }
    tokens.push({
      type: 'template',
      value: val,
      head: isHead,
      tail: true,
      index: startIdx - 1,
    });
  };

  while (i < n) {
    const ch = source[i];

    // Whitespace
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Line comment
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }

    // Block comment
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    // Template literal head
    if (ch === '`') {
      readTemplateChunk(i + 1, true);
      continue;
    }

    // Quoted string
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i++;
      let val = '';
      while (i < n && source[i] !== quote) {
        if (source[i] === '\\' && i + 1 < n) {
          val += decodeEscaped(source[i + 1]);
          i += 2;
          continue;
        }
        val += source[i];
        i++;
      }
      if (source[i] === quote) i++;
      tokens.push({ type: 'string', value: val, index: start });
      continue;
    }

    // Regex literal vs division `/`
    if (ch === '/' && isRegexAllowed(tokens)) {
      const start = i;
      i++;
      let inClass = false;
      while (i < n) {
        const rc = source[i];
        if (rc === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (rc === '[') {
          inClass = true;
          i++;
          continue;
        }
        if (rc === ']' && inClass) {
          inClass = false;
          i++;
          continue;
        }
        if (rc === '/' && !inClass) {
          i++;
          break;
        }
        if (rc === '\n') break;
        i++;
      }
      while (i < n && /[a-z]/i.test(source[i])) i++;
      tokens.push({
        type: 'regex',
        value: source.slice(start, i),
        index: start,
      });
      continue;
    }

    // Identifier / keyword
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[A-Za-z0-9_$]/.test(source[i])) i++;
      tokens.push({ type: 'id', value: source.slice(start, i), index: start });
      continue;
    }

    // Number
    if (/[0-9]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[0-9a-zA-Z_.]/.test(source[i])) i++;
      tokens.push({
        type: 'number',
        value: source.slice(start, i),
        index: start,
      });
      continue;
    }

    // Template interpolation braces tracking
    if (templateBraceDepths.length > 0) {
      if (ch === '{') {
        templateBraceDepths[templateBraceDepths.length - 1]++;
      } else if (ch === '}') {
        templateBraceDepths[templateBraceDepths.length - 1]--;
        if (templateBraceDepths[templateBraceDepths.length - 1] === 0) {
          templateBraceDepths.pop();
          tokens.push({ type: 'punct', value: '}', index: i });
          readTemplateChunk(i + 1, false);
          continue;
        }
      }
    }

    // Punctuators (longest match first)
    let matchedPunct = '';
    for (const mp of MULTI_PUNCTS) {
      if (source.startsWith(mp, i)) {
        matchedPunct = mp;
        break;
      }
    }
    if (matchedPunct) {
      tokens.push({ type: 'punct', value: matchedPunct, index: i });
      i += matchedPunct.length;
      continue;
    }

    if (ch === '(') {
      const prev = tokens[tokens.length - 1];
      const controlParen = Boolean(
        prev &&
        prev.type === 'id' &&
        (prev.value === 'if' ||
          prev.value === 'while' ||
          prev.value === 'for' ||
          prev.value === 'with')
      );
      parenStack.push(controlParen);
      tokens.push({ type: 'punct', value: '(', index: i });
      i++;
      continue;
    }

    if (ch === ')') {
      const controlParen = parenStack.length > 0 ? parenStack.pop() : false;
      tokens.push({ type: 'punct', value: ')', index: i, controlParen });
      i++;
      continue;
    }

    tokens.push({ type: 'punct', value: ch, index: i });
    i++;
  }

  return tokens;
}

export function findMatchingToken(tokens, startIdx, openVal, closeVal) {
  let depth = 0;
  for (let i = startIdx; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'punct') continue;
    if (t.value === openVal || (openVal === '{' && t.value === '${')) {
      depth++;
    } else if (t.value === closeVal) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelArgs(argSlice) {
  if (argSlice.length === 0) return [];
  const args = [];
  let current = [];
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (const t of argSlice) {
    if (t.type === 'punct') {
      if (t.value === '(') paren++;
      else if (t.value === ')') paren--;
      else if (t.value === '[') bracket++;
      else if (t.value === ']') bracket--;
      else if (t.value === '{' || t.value === '${') brace++;
      else if (t.value === '}') brace--;
      else if (t.value === ',' && paren === 0 && bracket === 0 && brace === 0) {
        args.push(current);
        current = [];
        continue;
      }
    }
    current.push(t);
  }
  if (current.length > 0) args.push(current);
  return args;
}

function isPropertyKeyToken(tokens, idIdx) {
  const prev = tokens[idIdx - 1];
  return Boolean(
    prev && prev.type === 'punct' && (prev.value === '.' || prev.value === '?.')
  );
}

export function findCalls(tokens) {
  const calls = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'id') continue;

    let openIdx = -1;
    if (tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === '(') {
      openIdx = i + 1;
    } else if (
      tokens[i + 1]?.type === 'punct' &&
      tokens[i + 1].value === '?.' &&
      tokens[i + 2]?.type === 'punct' &&
      tokens[i + 2].value === '('
    ) {
      openIdx = i + 2;
    }
    if (openIdx === -1) continue;

    if (!isPropertyKeyToken(tokens, i) && NON_CALL_KEYWORDS.has(t.value)) {
      continue;
    }

    const closeIdx = findMatchingToken(tokens, openIdx, '(', ')');
    if (closeIdx === -1) continue;

    // Exclude function/method declarations (`function foo(...) {` or `foo(...) {`).
    if (
      tokens[closeIdx + 1]?.type === 'punct' &&
      tokens[closeIdx + 1].value === '{'
    ) {
      continue;
    }
    if (tokens[i - 1]?.type === 'id' && tokens[i - 1].value === 'function') {
      continue;
    }

    // Reconstruct dotted callee chain (`a.b.c` or `a?.b.c`).
    const parts = [t.value];
    let chainStart = i;
    while (chainStart >= 2) {
      const sep = tokens[chainStart - 1];
      const base = tokens[chainStart - 2];
      if (
        sep?.type === 'punct' &&
        (sep.value === '.' || sep.value === '?.') &&
        base?.type === 'id'
      ) {
        parts.unshift(base.value);
        chainStart -= 2;
      } else {
        break;
      }
    }

    const prevBeforeChain = tokens[chainStart - 1];
    const isNew = Boolean(
      prevBeforeChain &&
      prevBeforeChain.type === 'id' &&
      prevBeforeChain.value === 'new'
    );

    calls.push({
      isNew,
      callee: parts.join('.'),
      method: t.value,
      args: splitTopLevelArgs(tokens.slice(openIdx + 1, closeIdx)),
      startIndex: isNew ? chainStart - 1 : chainStart,
      endIndex: closeIdx,
    });
  }
  return calls;
}

export function parseObjectLiteral(argTokens) {
  if (!argTokens || argTokens.length < 2) return null;
  let start = 0;
  let end = argTokens.length - 1;
  while (
    start < end &&
    argTokens[start].type === 'punct' &&
    argTokens[start].value === '(' &&
    argTokens[end].type === 'punct' &&
    argTokens[end].value === ')'
  ) {
    start++;
    end--;
  }
  if (
    argTokens[start]?.type !== 'punct' ||
    argTokens[start].value !== '{' ||
    argTokens[end]?.type !== 'punct' ||
    argTokens[end].value !== '}'
  ) {
    return null;
  }

  const entries = splitTopLevelArgs(argTokens.slice(start + 1, end));
  const map = new Map();
  for (const entry of entries) {
    if (entry.length === 0) continue;
    const keyTok = entry[0];
    if (keyTok.type !== 'id' && keyTok.type !== 'string') continue;
    if (entry.length === 1 && keyTok.type === 'id') {
      map.set(keyTok.value, [keyTok]);
    } else if (entry[1]?.type === 'punct' && entry[1].value === ':') {
      map.set(keyTok.value, entry.slice(2));
    }
  }
  return map;
}

export function enclosingFunctionTokens(tokens, targetIndex) {
  const stack = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'punct') continue;

    if (t.value === '{' || t.value === '${') {
      let isFn = false;
      if (t.value === '{') {
        const prev = tokens[i - 1];
        if (prev?.type === 'punct' && prev.value === '=>') {
          isFn = true;
        } else if (prev?.type === 'punct' && prev.value === ')') {
          // Walk backwards to matching `(`
          let depth = 0;
          let openParen = -1;
          for (let j = i - 1; j >= 0; j--) {
            if (tokens[j].type === 'punct' && tokens[j].value === ')') depth++;
            else if (tokens[j].type === 'punct' && tokens[j].value === '(') {
              depth--;
              if (depth === 0) {
                openParen = j;
                break;
              }
            }
          }
          if (openParen >= 0) {
            const before = tokens[openParen - 1];
            const before2 = tokens[openParen - 2];
            if (before?.type === 'id') {
              if (
                before.value === 'function' ||
                before2?.value === 'function' ||
                !NON_CALL_KEYWORDS.has(before.value)
              ) {
                isFn = true;
              }
            } else if (before2?.type === 'id' && before2.value === 'function') {
              isFn = true;
            }
          }
        }
      }
      stack.push({ openIndex: i, isFn });
    } else if (t.value === '}') {
      const top = stack.pop();
      if (top && top.isFn && targetIndex >= top.openIndex && targetIndex <= i) {
        return tokens.slice(top.openIndex + 1, i);
      }
    }
  }
  return null;
}

function statementEndIndex(tokens, startIdx) {
  if (startIdx >= tokens.length) return startIdx;
  if (tokens[startIdx].type === 'punct' && tokens[startIdx].value === '{') {
    const close = findMatchingToken(tokens, startIdx, '{', '}');
    return close === -1 ? tokens.length - 1 : close;
  }
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (let i = startIdx; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'punct') continue;
    if (t.value === '(') paren++;
    else if (t.value === ')') paren--;
    else if (t.value === '[') bracket++;
    else if (t.value === ']') bracket--;
    else if (t.value === '{' || t.value === '${') brace++;
    else if (t.value === '}') {
      if (brace === 0 && paren === 0 && bracket === 0) return i - 1;
      brace--;
    } else if (t.value === ';' && paren === 0 && bracket === 0 && brace === 0) {
      return i;
    }
  }
  return tokens.length - 1;
}

function sliceContainsCall(slice, methodName) {
  return findCalls(slice).some(
    (c) => c.callee === methodName || c.method === methodName
  );
}

export function findConditionalExpects(tokens) {
  const findings = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'id' || t.value !== 'if' || isPropertyKeyToken(tokens, i))
      continue;
    if (tokens[i + 1]?.type !== 'punct' || tokens[i + 1].value !== '(')
      continue;
    const condClose = findMatchingToken(tokens, i + 1, '(', ')');
    if (condClose === -1) continue;

    const consStart = condClose + 1;
    const consEnd = statementEndIndex(tokens, consStart);
    const consSlice = tokens.slice(consStart, consEnd + 1);
    if (sliceContainsCall(consSlice, 'expect')) {
      findings.push({ branch: 'if', index: t.index });
    }

    const maybeElse = tokens[consEnd + 1];
    if (maybeElse?.type === 'id' && maybeElse.value === 'else') {
      const elseStart = consEnd + 2;
      if (
        tokens[elseStart]?.type !== 'id' ||
        tokens[elseStart].value !== 'if'
      ) {
        const elseEnd = statementEndIndex(tokens, elseStart);
        const elseSlice = tokens.slice(elseStart, elseEnd + 1);
        if (sliceContainsCall(elseSlice, 'expect')) {
          findings.push({ branch: 'else', index: maybeElse.index });
        }
      }
    }
  }
  return findings;
}

export function findCatchOkTrueReturns(tokens) {
  const findings = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'id' || t.value !== 'catch' || isPropertyKeyToken(tokens, i))
      continue;

    let bodyStart = i + 1;
    if (
      tokens[bodyStart]?.type === 'punct' &&
      tokens[bodyStart].value === '('
    ) {
      const close = findMatchingToken(tokens, bodyStart, '(', ')');
      if (close === -1) continue;
      bodyStart = close + 1;
    }
    if (tokens[bodyStart]?.type !== 'punct' || tokens[bodyStart].value !== '{')
      continue;
    const bodyEnd = findMatchingToken(tokens, bodyStart, '{', '}');
    if (bodyEnd === -1) continue;

    for (let j = bodyStart + 1; j < bodyEnd; j++) {
      if (tokens[j].type !== 'id' || tokens[j].value !== 'return') continue;
      if (tokens[j + 1]?.type !== 'punct' || tokens[j + 1].value !== '{')
        continue;
      const objEnd = findMatchingToken(tokens, j + 1, '{', '}');
      if (objEnd === -1 || objEnd > bodyEnd) continue;
      const props = parseObjectLiteral(tokens.slice(j + 1, objEnd + 1));
      const okTokens = props?.get('ok');
      if (
        okTokens &&
        okTokens.length === 1 &&
        okTokens[0].type === 'id' &&
        okTokens[0].value === 'true'
      ) {
        findings.push({ index: tokens[j].index });
      }
    }
  }
  return findings;
}

export function scanModuleSyntax(source) {
  const transpiler = new Bun.Transpiler({ loader: 'js' });
  return transpiler.scan(source);
}

function splitCssTopLevel(text, sepChar) {
  const parts = [];
  let cur = '';
  let paren = 0;
  let bracket = 0;
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < text.length) {
        cur += text[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') paren++;
    else if (ch === ')') paren = Math.max(0, paren - 1);
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket = Math.max(0, bracket - 1);
    else if (ch === sepChar && paren === 0 && bracket === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function findMatchingCssBrace(css, openIdx) {
  let depth = 0;
  let quote = null;
  for (let i = openIdx; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      if (ch === '\\' && i + 1 < css.length) i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      i += 2;
      while (i < css.length && !(css[i] === '*' && css[i + 1] === '/')) i++;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function stripCssComments(css) {
  let out = '';
  let quote = null;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < css.length) out += css[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      i += 2;
      while (i < css.length && !(css[i] === '*' && css[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

function parseCssDeclarations(body) {
  const decls = [];
  for (const rawDecl of splitCssTopLevel(body, ';')) {
    const colon = rawDecl.indexOf(':');
    if (colon === -1) continue;
    const prop = rawDecl.slice(0, colon).trim().toLowerCase();
    const rawValue = rawDecl
      .slice(colon + 1)
      .trim()
      .replace(/\s+/g, ' ');
    const important = /!important$/i.test(rawValue);
    const value = rawValue.replace(/\s*!important$/i, '').trim();
    if (prop) decls.push({ prop, value, important, rawValue });
  }
  return decls;
}

export function parseCssRules(cssSource, atRule = null) {
  const css = stripCssComments(cssSource);
  const rules = [];
  let buf = '';

  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === ';') {
      buf = '';
      continue;
    }
    if (ch === '{') {
      const prelude = buf.trim().replace(/\s+/g, ' ');
      buf = '';
      const closeIdx = findMatchingCssBrace(css, i);
      if (closeIdx === -1) break;
      const body = css.slice(i + 1, closeIdx);
      i = closeIdx;

      if (prelude.startsWith('@')) {
        if (/^@(?:media|supports|layer|container|scope)\b/i.test(prelude)) {
          rules.push(...parseCssRules(body, prelude));
        }
        continue;
      }

      const selectors = splitCssTopLevel(prelude, ',')
        .map((s) => s.trim().replace(/\s+/g, ' '))
        .filter(Boolean);
      rules.push({
        atRule,
        selectors,
        declarations: parseCssDeclarations(body),
      });
      continue;
    }
    buf += ch;
  }

  return rules;
}
