import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TerminalInput } from '../components/TerminalInput';

it('sends whole lines, and the keys a phone keyboard lacks', () => {
  const onSend = vi.fn();
  render(<TerminalInput onSend={onSend} arrow={(letter) => `\x1bO${letter}`} />);
  const field = screen.getByLabelText('Type into the terminal');
  fireEvent.change(field, { target: { value: 'yes' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(field).toHaveValue('');
  for (const name of ['Enter', 'Ctrl+C', 'Esc', 'Tab', 'Space', 'Up', 'Left']) fireEvent.click(screen.getByRole('button', { name }));
  expect(onSend.mock.calls.flat()).toEqual(['yes\r', '\r', '\x03', '\x1b', '\t', ' ', '\x1bOA', '\x1bOD']);
});
