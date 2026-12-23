function statements(sql) {
  const result = [];
  let tokens = [];
  let depth = 0;
  const word = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*/y;
  for (let i = 0; i < sql.length;) {
    const ch = sql[i];
    if (sql.startsWith('--', i)) {
      const end = sql.indexOf('\n', i + 2);
      i = end < 0 ? sql.length : end + 1;
    } else if (sql.startsWith('/*', i)) {
      const end = sql.indexOf('*/', i + 2);
      if (end < 0) return null;
      i = end + 2;
    } else if ("'\"`[".includes(ch)) {
      const close = ch === '[' ? ']' : ch;
      let value = '';
      i++;
      for (;;) {
        if (i >= sql.length) return null;
        const c = sql[i++];
        if (c === close) {
          if (ch === '[' || sql[i] !== close) break;
          i++;
        }
        value += c;
      }
      tokens.push({ value, string: ch === "'" });
    } else if (ch === ';') {
      if (depth) return null;
      if (tokens.length) result.push(tokens);
      tokens = [];
      i++;
    } else {
      word.lastIndex = i;
      const match = word.exec(sql);
      if (match) {
        // SQLite の識別子は英字だけ大小を区別しない。
        tokens.push(match[0].replace(/[a-z]/g, c => c.toUpperCase()));
        i = word.lastIndex;
      } else {
        if (ch === '(') depth++;
        if (ch === ')' && --depth < 0) return null;
        if (!/[ \r\n\t\f]/.test(ch)) tokens.push(ch);
        i++;
      }
    }
  }
  if (tokens.length) result.push(tokens);
  return depth ? null : result;
}

function name(token) {
  if (typeof token === 'string') return /^[A-Z_\u0080-\uffff]/.test(token) ? token : null;
  if (token?.string || !token?.value) return null;
  return token.value.replace(/[a-z]/g, c => c.toUpperCase());
}

function allowed(t, tables) {
  let i = 0;
  function take(...words) {
    if (!words.every((word, j) => t[i + j] === word)) return false;
    i += words.length;
    return true;
  }
  if (take('PRAGMA', 'FOREIGN_KEYS', '=', 'ON')) return i === t.length;
  if (take('CREATE')) {
    const table = take('TABLE');
    const unique = !table && take('UNIQUE');
    if (!table && !take('INDEX')) return false;
    const conditional = take('IF', 'NOT', 'EXISTS');
    const target = name(t[i++]);
    if (!target) return false;
    if (!table) {
      if (!take('ON')) return false;
      const indexed = name(t[i++]);
      if (!indexed || (unique && !tables.has(indexed))) return false;
    }
    if (!take('(') || t[i] === ')' || !t.includes(')')) return false;
    if (table && !conditional) tables.add(target);
    return true;
  }
  if (take('ALTER', 'TABLE') && name(t[i++]) && take('ADD')) {
    take('COLUMN');
    return Boolean(name(t[i])) && t[i + 1] !== '.';
  }
  if (take('INSERT', 'INTO') && tables.has(name(t[i++]))) {
    if (take('(')) {
      if (!name(t[i++])) return false;
      while (take(',')) if (!name(t[i++])) return false;
      if (!take(')')) return false;
    }
    if (take('DEFAULT', 'VALUES')) return i === t.length;
    return (take('VALUES', '(') || take('SELECT')) && i < t.length
      && !t.some((word, j) => word === 'ON' && t[j + 1] === 'CONFLICT');
  }
  return false;
}

export function classifyMigration(sql) {
  const parts = typeof sql === 'string' && !sql.includes('\0') && statements(sql.replace(/\r\n?/g, '\n'));
  if (!parts || !parts.length) return { additive: false, reasons: ['表の更新が読めません'] };
  const tables = new Set();
  const reasons = [];
  parts.forEach((tokens, i) => {
    if (!allowed(tokens, tables)) reasons.push(`${i + 1} 番目の文は足すだけと確かめられません`);
  });
  return { additive: reasons.length === 0, reasons };
}
