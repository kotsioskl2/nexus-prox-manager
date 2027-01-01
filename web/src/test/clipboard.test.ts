import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText } from '../lib/clipboard';

const browserClipboard = (clipboard: unknown) => Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
/** The older way copies whatever is selected on the page. */
function olderWay(works: boolean) {
  const copied: string[] = [];
  document.execCommand = () => {
    copied.push((document.activeElement as HTMLTextAreaElement | null)?.value || document.querySelector('textarea')!.value);
    return works;
  };
  return copied;
}

describe('copyText', () => {
  afterEach(() => browserClipboard(undefined));

  it("uses the browser's clipboard where there is one", async () => {
    const writeText = vi.fn(async () => {});
    browserClipboard({ writeText });
    expect(await copyText('hello')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('hello');
  });

  it('also copies on plain http, where browsers offer no clipboard', async () => {
    browserClipboard(undefined);
    const copied = olderWay(true);
    expect(await copyText('hello')).toBe(true);
    expect(copied).toEqual(['hello']);
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('says so when nothing worked', async () => {
    browserClipboard({ writeText: async () => Promise.reject(new Error('not allowed')) });
    olderWay(false);
    expect(await copyText('hello')).toBe(false);
  });
});
