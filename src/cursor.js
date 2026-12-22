/** Reading position in a list of tokens. */
export class Cursor {
  constructor(tokens) { this.tokens = tokens; this.i = 0; }

  get done() { return this.i >= this.tokens.length; }
  peek(offset = 0) { return this.tokens[this.i + offset]; }
  up(offset = 0) { return this.peek(offset)?.up ?? ''; }

  /** Consume the words when they come next, in this order. */
  take(...words) {
    if (!words.every((w, k) => this.up(k) === w)) return false;
    this.i += words.length;
    return true;
  }

  takeAny(...words) { return words.includes(this.up()) ? this.tokens[this.i++].up : null; }

  isName() { return ['word', 'quoted'].includes(this.peek()?.type); }

  /** `users`, `"public"."users"`, `db..users` -> parts, or null. */
  name() {
    if (!this.isName()) return null;
    const parts = [this.tokens[this.i++].text];
    while (this.up() === '.') {
      this.i++;
      if (this.up() === '.') continue;
      if (!this.isName()) break;
      parts.push(this.tokens[this.i++].text);
    }
    return parts;
  }

  /** The tokens between the parentheses that start here; the cursor moves behind them. */
  group() {
    if (this.up() !== '(') return null;
    const start = this.i + 1;
    let depth = 0;
    for (; this.i < this.tokens.length; this.i++) {
      if (this.up() === '(') depth++;
      else if (this.up() === ')' && !--depth) return this.tokens.slice(start, this.i++);
    }
    return this.tokens.slice(start);
  }

  /** Skip one token, or a whole parenthesised group. */
  skip() {
    if (this.up() === '(') this.group();
    else this.i++;
  }
}

export function splitByComma(tokens) {
  const parts = [];
  let part = [];
  let depth = 0;
  for (const token of tokens) {
    if (token.up === '(') depth++;
    if (token.up === ')') depth--;
    if (token.up === ',' && !depth) { parts.push(part); part = []; } else part.push(token);
  }
  parts.push(part);
  return parts.filter((p) => p.length);
}
