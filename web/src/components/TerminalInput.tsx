import React, { useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react';
import { cn } from '../lib/format';
import { Button } from './ui';

const KEYS = [
  { name: 'Ctrl+C', text: '\x03' },
  { name: 'Esc', text: '\x1b' },
  { name: 'Tab', text: '\t' },
  { name: 'Space', text: ' ' },
];
const ARROWS = [
  { name: 'Left', letter: 'D', icon: ArrowLeft },
  { name: 'Up', letter: 'A', icon: ArrowUp },
  { name: 'Down', letter: 'B', icon: ArrowDown },
  { name: 'Right', letter: 'C', icon: ArrowRight },
];

/**
 * Typing straight into a terminal goes wrong on many phone keyboards, and they have no Ctrl or arrow keys.
 * This sends whole lines and offers the missing keys.
 */
export function TerminalInput({
  onSend,
  arrow = (letter) => `\x1b[${letter}`,
  className,
}: {
  onSend: (text: string) => void;
  /** What an arrow key sends right now: full-screen programs can ask for another code. */
  arrow?: (letter: string) => string;
  className?: string;
}) {
  const [text, setText] = useState('');
  // Narrow enough for all eight to share one row on a phone.
  const key = 'flex-auto inline-flex items-center justify-center min-h-[40px] min-w-[34px] px-1 rounded-lg border border-[var(--border-strong)] bg-[var(--panel-2)] text-[11px] font-mono text-[var(--text)] cursor-pointer active:scale-95';
  // Keeps the phone keyboard open when a key is tapped.
  const keepFocus = (event: React.PointerEvent) => event.preventDefault();
  return (
    <form
      className={cn('space-y-2', className)}
      onSubmit={(event) => {
        event.preventDefault();
        onSend(`${text}\r`);
        setText('');
      }}
    >
      <div className="flex gap-2">
        <input
          className="nexus-input font-mono"
          aria-label="Type into the terminal"
          placeholder="Type here"
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="send"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <Button type="submit" variant="primary" onPointerDown={keepFocus}>
          {text ? 'Send' : 'Enter'}
        </Button>
      </div>
      <div className="flex flex-wrap gap-[3px]">
        {KEYS.map((item) => (
          <button key={item.name} type="button" className={key} onPointerDown={keepFocus} onClick={() => onSend(item.text)}>
            {item.name}
          </button>
        ))}
        {ARROWS.map(({ name, letter, icon: Icon }) => (
          <button key={name} type="button" aria-label={name} className={key} onPointerDown={keepFocus} onClick={() => onSend(arrow(letter))}>
            <Icon className="w-3.5 h-3.5" />
          </button>
        ))}
      </div>
    </form>
  );
}
