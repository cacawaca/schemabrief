// SQL text -> statements made of tokens. Knows enough of PostgreSQL, MySQL, SQLite and SQL Server to never take the
// inside of a string, comment, function body or COPY data for a statement.

const SPACE = /[\s\ufeff]+/y;
const WORD = /[\p{L}_@#][\p{L}\p{N}\p{M}_$@#]*/uy;
const NUMBER = /\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\.\d+/y;
const DOLLAR_TAG = /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy;
const ARRAY_SUFFIX = /\[\s*\d*\s*\]/y;

/** @typedef {{ type: 'word' | 'quoted' | 'string' | 'number' | 'punct', text: string, up: string, line: number, start: number, end: number }} Token */

export class Lexer {
  constructor(text) {
    this.text = text;
    this.pos = 0;
    this.line = 1;
    this.delimiter = ';';
    // 'it\'s' is one string in MySQL and an unfinished one elsewhere.
    this.backslashEscapes = /`|\bENGINE\s*=|\bAUTO_INCREMENT\b/i.test(text);
  }

  match(regex) {
    regex.lastIndex = this.pos;
    return regex.exec(this.text)?.[0] ?? null;
  }

  advance(length) {
    const end = Math.min(this.text.length, this.pos + length);
    for (let i = this.text.indexOf('\n', this.pos); i >= 0 && i < end; i = this.text.indexOf('\n', i + 1)) this.line++;
    this.pos = end;
  }

  atLineStart() {
    return /(?:^|\n)[ \t]*$/.test(this.text.slice(Math.max(0, this.pos - 80), this.pos));
  }

  restOfLine() {
    const end = this.text.indexOf('\n', this.pos);
    return end < 0 ? this.text.length - this.pos : end - this.pos;
  }

  skipBlank() {
    for (;;) {
      const { text, pos } = this;
      const space = this.match(SPACE);
      if (space) this.advance(space.length);
      else if (text.startsWith('--', pos)) this.advance(this.restOfLine());
      else if (text[pos] === '#' && /\s/.test(text[pos + 1] ?? ' ') && this.atLineStart()) this.advance(this.restOfLine());
      else if (text.startsWith('/*', pos)) this.advance(this.commentLength());
      else return;
    }
  }

  // PostgreSQL and SQL Server nest comments. If that never closes, take the first */ as MySQL and SQLite do.
  commentLength() {
    const { text, pos } = this;
    let depth = 0;
    for (let i = pos; i < text.length; i++) {
      if (text[i] === '/' && text[i + 1] === '*') { depth++; i++; } else if (text[i] === '*' && text[i + 1] === '/') {
        i++;
        if (!--depth) return i + 1 - pos;
      }
    }
    const end = text.indexOf('*/', pos + 2);
    return (end < 0 ? text.length : end + 2) - pos;
  }

  /** @returns {Token | null} */
  next() {
    this.skipBlank();
    const { text, pos, line } = this;
    if (pos >= text.length) return null;
    const make = (type, length, value) => {
      this.advance(length);
      const up = type === 'word' ? value.toUpperCase() : type === 'punct' ? value : '';
      return { type, text: value, up, line, start: pos, end: pos + length };
    };
    const c = text[pos];
    if (this.delimiter !== ';' && text.startsWith(this.delimiter, pos)) return make('punct', this.delimiter.length, ';');
    if (c === "'") return this.quoted(make, "'", 'string', this.backslashEscapes);
    if ((c === 'E' || c === 'e') && text[pos + 1] === "'") return this.quoted(make, "'", 'string', true, 1);
    if ((c === 'N' || c === 'n') && text[pos + 1] === "'") return this.quoted(make, "'", 'string', this.backslashEscapes, 1);
    if (c === '"' || c === '`') return this.quoted(make, c, 'quoted', false);
    if (c === '[') {
      const suffix = this.match(ARRAY_SUFFIX);
      if (suffix) return make('punct', suffix.length, '[]');
      if (!/[\p{L}\p{N}_)\]]/u.test(text[pos - 1] ?? '')) return this.quoted(make, ']', 'quoted', false);
      return make('punct', 1, '[');
    }
    if (c === '$') {
      const tag = this.match(DOLLAR_TAG);
      if (tag) {
        const end = text.indexOf(tag, pos + tag.length);
        const stop = end < 0 ? text.length : end + tag.length;
        return make('string', stop - pos, text.slice(pos + tag.length, end < 0 ? stop : end));
      }
    }
    const word = this.match(WORD);
    if (word) return make('word', word.length, word);
    const number = this.match(NUMBER);
    if (number) return make('number', number.length, number);
    if (text.startsWith('::', pos)) return make('punct', 2, '::');
    return make('punct', 1, String.fromCodePoint(text.codePointAt(pos)));
  }

  quoted(make, close, type, backslash, prefix = 0) {
    const { text, pos } = this;
    let value = '';
    let i = pos + prefix + 1;
    let from = i;
    for (; i < text.length; i++) {
      if (backslash && text[i] === '\\') { value += text.slice(from, i); from = i + 1; i++; } else if (text[i] === close) {
        if (text[i + 1] !== close) break;
        value += text.slice(from, i);
        from = ++i;
      }
    }
    return make(type, i + 1 - pos, value + text.slice(from, i));
  }

  /** The tokens of the next statement without its delimiter, or null at the end. Empty statements give []. */
  statement() {
    this.skipBlank();
    if (this.pos >= this.text.length) return null;
    // psql commands (\connect, \restrict) and Oracle's lone slash take a whole line.
    if (/[\\/]/.test(this.text[this.pos]) && this.atLineStart()) { this.advance(this.restOfLine()); return []; }
    const delimiter = /DELIMITER[ \t]+(\S+)/iy;
    delimiter.lastIndex = this.pos;
    const change = this.atLineStart() && delimiter.exec(this.text);
    if (change) { this.delimiter = change[1]; this.advance(this.restOfLine()); return []; }

    const tokens = [];
    let routine = null;
    for (;;) {
      const token = this.next();
      if (!token) break;
      if (token.up === 'GO' && this.isBatchSeparator(token)) break;
      if (token.up === ';' && !(routine?.depth > 0)) break;
      tokens.push(token);
      if (tokens.length === 12 || token.up === 'BEGIN') routine ??= isRoutine(tokens) ? { depth: 0, after: null } : null;
      if (routine) this.trackBlocks(routine, tokens);
    }
    // BEGIN and END did not pair up. Rather than lose the rest of the file, go back to the first ";".
    if (routine?.depth > 0 && routine.after) [this.pos, this.line] = routine.after;
    if (isCopyFromStdin(tokens)) this.skipCopyData();
    return tokens;
  }

  isBatchSeparator(token) {
    const { text } = this;
    const lineEnd = text.indexOf('\n', token.end);
    return /(?:^|\n)[ \t]*$/.test(text.slice(Math.max(0, token.start - 80), token.start)) && /^[ \t\r]*(?:\d+[ \t\r]*)?$/.test(text.slice(token.end, lineEnd < 0 ? undefined : lineEnd));
  }

  // In a routine body ";" does not end the statement: CREATE TRIGGER ... BEGIN UPDATE ...; END;
  trackBlocks(routine, tokens) {
    const { up } = tokens.at(-1);
    const previous = tokens.at(-2)?.up;
    if (up === ';' && !routine.after) routine.after = [this.pos, this.line];
    if (previous === 'BEGIN' && ['TRAN', 'TRANSACTION', 'DISTRIBUTED', 'WORK'].includes(up)) routine.depth--;
    else if (up === 'BEGIN' || (up === 'CASE' && previous !== 'END')) routine.depth++;
    else if (up === 'END') routine.depth--;
    else if (previous === 'END' && ['IF', 'LOOP', 'WHILE', 'REPEAT', 'FOR'].includes(up)) routine.depth++;
  }

  skipCopyData() {
    const end = /\n\\\.[ \t\r]*(?=\n|$)/g;
    end.lastIndex = Math.max(0, this.pos - 1);
    const found = end.exec(this.text);
    this.advance((found ? end.lastIndex : this.text.length) - this.pos);
  }
}

function isRoutine(tokens) {
  if (!['CREATE', 'ALTER'].includes(tokens[0].up)) return false;
  return tokens.slice(1, 12).some((t) => ['FUNCTION', 'PROCEDURE', 'PROC', 'TRIGGER', 'EVENT', 'PACKAGE'].includes(t.up))
    && !tokens.slice(1, 4).some((t) => t.up === 'TABLE');
}

const isCopyFromStdin = (tokens) => tokens[0]?.up === 'COPY' && tokens.some((t, i) => t.up === 'FROM' && tokens[i + 1]?.up === 'STDIN');
