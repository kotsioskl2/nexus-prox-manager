/** Stands in for xterm, which needs a real browser to draw. Use it with vi.mock('@xterm/xterm', () => import('./fakeTerminal')). */
export class Terminal {
  static last: Terminal;
  cols = 80;
  rows = 24;
  /** Everything printed since the last reset. */
  shown = '';
  modes = { applicationCursorKeysMode: false };
  buffer = { active: { baseY: 0, cursorY: 0, getLine: () => undefined } };
  textarea = undefined;
  constructor() {
    Terminal.last = this;
  }
  write(text: string, done?: () => void) {
    this.shown += text;
    done?.();
  }
  reset() {
    this.shown = '';
  }
  resize(cols: number, rows: number) {
    Object.assign(this, { cols, rows });
  }
  getSelection() {
    return this.shown;
  }
  open() {}
  loadAddon() {}
  selectAll() {}
  clearSelection() {}
  onData() {}
  onResize() {}
  focus() {}
  dispose() {}
}

export class FitAddon {
  fit() {}
}
