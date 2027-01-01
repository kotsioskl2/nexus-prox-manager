import React, { useEffect, useImperativeHandle, useRef } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';

const FONT = '"JetBrains Mono", ui-monospace, monospace';
const FONT_SIZE = 12;
const PADDING = 16;

export interface OutputHandle {
  print: (text: string) => void;
  /** Empties the window for new output of this size. */
  reset: (cols: number, rows: number) => void;
  /** Makes the window only as high as its content, once nothing more will be printed. */
  shrink: () => void;
  /** Everything printed so far, as plain text. */
  text: () => string;
  /** What an arrow key has to send to the program that is running. */
  arrow: (letter: string) => string;
}

/** How many characters fit next to each other in a window this wide. */
export function fittingColumns(width: number): number {
  const context = document.createElement('canvas').getContext?.('2d');
  if (!context || !width) return 80;
  context.font = `${FONT_SIZE}px ${FONT}`;
  const letter = context.measureText('W').width || FONT_SIZE * 0.6;
  return Math.max(30, Math.min(160, Math.floor((width - PADDING - 2) / letter)));
}

/** Shows what commands print, colours and progress bars included. Answers go in through a TerminalInput. */
export function OutputTerminal({ ref }: { ref: React.Ref<OutputHandle> }) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);

  useEffect(() => {
    const term = new XTerm({
      disableStdin: true,
      cursorBlink: false,
      fontFamily: FONT,
      fontSize: FONT_SIZE,
      lineHeight: 1.2,
      scrollback: 5000,
      theme: { background: '#070a10', foreground: '#e2e8f0', cursor: '#070a10', selectionBackground: '#1e3a52' },
    });
    term.open(mountRef.current!);
    term.textarea?.setAttribute('disabled', ''); // a tap must not open the phone keyboard
    termRef.current = term;
    return () => {
      termRef.current = null;
      term.dispose();
    };
  }, []);

  useImperativeHandle(ref, () => ({
    print: (text) => termRef.current?.write(text),
    reset(cols, rows) {
      termRef.current?.reset();
      termRef.current?.resize(cols, rows);
    },
    shrink: () =>
      // xterm works through what was printed a little later, and then calls this.
      termRef.current?.write('', () => {
        const term = termRef.current;
        if (!term) return;
        const { baseY, cursorY } = term.buffer.active;
        let rows = term.rows;
        while (rows > Math.max(4, cursorY + 1) && !term.buffer.active.getLine(baseY + rows - 1)?.translateToString(true)) rows--;
        if (rows < term.rows) term.resize(term.cols, rows);
      }),
    text() {
      const term = termRef.current;
      if (!term) return '';
      term.selectAll();
      const text = term.getSelection().replace(/\s+$/, '');
      term.clearSelection();
      return text;
    },
    arrow: (letter) => (termRef.current?.modes.applicationCursorKeysMode ? `\x1bO${letter}` : `\x1b[${letter}`),
  }));

  return (
    <div className="dark-surface rounded-xl border border-[var(--border-strong)] bg-[#070a10] overflow-x-auto" data-testid="output">
      <div ref={mountRef} className="w-max" />
    </div>
  );
}
