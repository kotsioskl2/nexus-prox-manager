import React, { useRef, useState } from 'react';
import { FileUp } from 'lucide-react';
import { Button } from '../../components/ui';

const MAX_BYTES = 64 * 1024;

/** A box for the commands or the script that runs in the container. */
export function CommandsField({ value, onChange, example }: { value: string; onChange: (value: string) => void; example: string }) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [problem, setProblem] = useState('');

  async function load(file: File | undefined) {
    if (!file) return;
    setProblem('');
    if (file.size > MAX_BYTES) return setProblem(`${file.name} is too big for a script (at most 64 KB).`);
    const text = await file.text();
    if (text.includes('\0')) return setProblem(`${file.name} is not a text file.`);
    onChange(text);
  }

  return (
    <div className="space-y-2">
      <textarea
        aria-label="Commands"
        className="nexus-input font-mono !text-xs !min-h-[130px]"
        placeholder={`For example:\n${example}`}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] text-[var(--text-soft)]">One command per line, or paste a whole script. They run as root.</span>
        <Button type="button" size="sm" onClick={() => fileRef.current?.click()}>
          <FileUp className="w-3.5 h-3.5" /> Load from a file
        </Button>
        <input
          ref={fileRef}
          type="file"
          hidden
          aria-label="Script file"
          onChange={(event) => {
            load(event.target.files?.[0]);
            event.target.value = ''; // so the same file can be picked again after a change
          }}
        />
      </div>
      {problem && <p className="text-xs text-rose-300">{problem}</p>}
    </div>
  );
}
