import { describe, expect, it } from 'vitest';
import {
  describeTemplate, listChoices, matchesSearch, memoryText, missingProgram, suggestName, updateExample,
  type LibraryTemplate, type StoredTemplate,
} from '../lib/templates';

const offered = (template: string, more: Partial<LibraryTemplate> = {}): LibraryTemplate => ({
  template, package: template.split('_')[0], section: 'system', os: '', version: '', headline: '', description: '', infopage: '', ...more,
});
const saved = (name: string): StoredTemplate => ({ volid: `local:vztmpl/${name}`, name, storage: 'local', size: 1, addedAt: null });
const DEBIAN = 'debian-13-standard_13.1-2_amd64.tar.zst';
const WORDPRESS = offered('debian-12-turnkey-wordpress_18.2-1_amd64.tar.gz', {
  package: 'turnkey-wordpress', section: 'turnkeylinux', headline: 'TurnKey WordPress', description: 'Blog publishing platform\n .\n with plugins',
});

describe('template names', () => {
  it.each([
    [DEBIAN, 'Debian 13'],
    ['ubuntu-24.04-standard_24.04-2_amd64.tar.zst', 'Ubuntu 24.04'],
    ['alpine-3.22-default_20250617_amd64.tar.xz', 'Alpine 3.22'],
    ['centos-9-stream-default_20240828_amd64.tar.xz', 'CentOS 9 Stream'],
    ['archlinux-base_20240911-1_amd64.tar.zst', 'Arch Linux'],
    ['debian-12-turnkey-wordpress_18.2-1_amd64.tar.gz', 'WordPress'],
    ['debian-11-turnkey-wordpress_17.1-1_amd64.tar.gz', 'WordPress'], // an older one that is still on the server
    ['debian-12-turnkey-gitea_18.0-1_amd64.tar.gz', 'Gitea'], // not in Proxmox's list any more
    ['rootfs.tar.xz', 'rootfs'],
    ['debian-with-my-changes.tar.gz', 'debian-with-my-changes'],
  ])('%s is shown as "%s"', (file, title) => {
    expect(describeTemplate(file, [WORDPRESS]).title).toBe(title);
  });

  it('marks only TurnKey templates as apps and tidies their description', () => {
    expect(describeTemplate(WORDPRESS.template, [WORDPRESS])).toMatchObject({ app: true, detail: 'Blog publishing platform with plugins' });
    expect(describeTemplate(DEBIAN).app).toBe(false);
  });

  it('suggests a name that no other guest has', () => {
    expect(suggestName(DEBIAN, [])).toBe('debian');
    expect(suggestName(DEBIAN, ['Debian', 'debian-2'])).toBe('debian-3');
    expect(suggestName(WORDPRESS.template, [])).toBe('wordpress');
    expect(suggestName('My Own_System.v2.tar.xz', [])).toBe('my-own-system-v2');
    expect(suggestName('___.tar.xz', [])).toBe('container');
  });
});

describe('the list', () => {
  const titles = (stored: string[], library: LibraryTemplate[], group: string) =>
    listChoices(stored.map(saved), library).filter((choice) => choice.group === group).map((choice) => choice.title);

  it('starts with the usual systems, newest first, and Ubuntu with its long-term versions', () => {
    const library = [
      'alpine-3.21-default_1_amd64.tar.xz', 'ubuntu-25.10-standard_1_amd64.tar.zst', 'alpine-3.22-default_1_amd64.tar.xz', 'debian-12-standard_1_amd64.tar.zst',
      'ubuntu-22.04-standard_1_amd64.tar.zst', 'somethingelse-1_1_amd64.tar.zst', 'ubuntu-24.04-standard_1_amd64.tar.zst', 'debian-13-standard_1_amd64.tar.zst',
    ].map((file) => offered(file));
    expect(titles([], library, 'system')).toEqual([
      'Debian 13', 'Debian 12', 'Ubuntu 24.04', 'Ubuntu 22.04', 'Ubuntu 25.10', 'Alpine 3.22', 'Alpine 3.21', 'somethingelse-1_1_amd64',
    ]);
  });

  it('shows what is on the server in its own group and marks it in the others', () => {
    const choices = listChoices([saved(DEBIAN), saved('mine.tar.gz')], [offered(DEBIAN), WORDPRESS]);
    expect(choices.map((choice) => [choice.group, choice.title, Boolean(choice.stored)])).toEqual([
      ['stored', 'Debian 13', true], ['stored', 'mine', true], ['system', 'Debian 13', true], ['app', 'WordPress', false],
    ]);
  });

  it('finds every word, in any order, also in the description', () => {
    const [debian, wordpress] = listChoices([], [offered(DEBIAN), WORDPRESS]);
    expect(matchesSearch(debian, '13 Deb')).toBe(true);
    expect(matchesSearch(debian, 'debian 12')).toBe(false);
    expect(matchesSearch(wordpress, 'blog')).toBe(true);
  });
});

describe('commands', () => {
  it("knows each system's own way to update and install", () => {
    expect(updateExample('alpine-3.22-default_1_amd64.tar.xz')).toContain('apk upgrade');
    expect(updateExample('fedora-42-default_1_amd64.tar.xz')).toContain('dnf upgrade');
    expect(updateExample(WORDPRESS.template)).toContain('apt upgrade');
    expect(updateExample('mine.tar.gz')).toContain('apt upgrade');
  });

  it('spots a program that is not installed', () => {
    expect(missingProgram('Hi\r\n/tmp/tmp.x/commands: line 4: curl: command not found\r\n', DEBIAN)).toEqual({ name: 'curl', fix: 'apt install -y curl' });
    expect(missingProgram('/tmp/tmp.x/commands: line 2: git: not found', 'alpine-3.22-default_1_amd64.tar.xz')).toEqual({ name: 'git', fix: 'apk add git' });
    expect(missingProgram('E: Unable to locate package curll', DEBIAN)).toBeNull();
  });
});

it('writes memory the way people say it', () => {
  expect([512, 1536, 2048, 1100].map(memoryText)).toEqual(['512 MB', '1.5 GB', '2 GB', '1100 MB']);
});
