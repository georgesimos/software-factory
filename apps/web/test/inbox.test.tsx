import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import state from '../fixtures/state.json';
import { App } from '../src/App.tsx';
import { normData, type FactoryData } from '../src/data.ts';
import { InboxSheet, inboxOf, safe, type InboxItem } from '../src/Inbox.tsx';

const data = normData(state as unknown as FactoryData);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });
const ago = (min: number) => new Date(Date.now() - min * 60e3).toISOString();
const items: InboxItem[] = [
  { run: 'local/app#1', state: 'awaiting-approval', title: 'Pricing copy', why: ['author association "NONE" is not trusted'], findings: [], since: ago(90), approvable: true, key: 'local/app#1|awaiting-approval|x' },
  { run: 'acme/shop#2', state: 'awaiting-approval', title: 'Payments', why: [], findings: [], since: ago(30), approvable: false, url: 'https://github.com/acme/shop/issues/2', key: 'acme/shop#2|awaiting-approval|x' },
  { run: 'acme/shop#3', state: 'escalated', title: '<img src=x onerror=alert(1)> ‮evil', why: ['loop cap 3 reached'], findings: ['security: token logged'], since: ago(5),
    approvable: false, url: 'javascript:alert(1)', pr: 'https://github.com/acme/shop/pull/9', key: 'acme/shop#3|escalated|x' },
];

describe('the escalation inbox', () => {
  it('lists why each run waits, how long, and its links; untrusted text is plain text, https links only, no merge button', () => {
    render(<InboxSheet open onClose={() => {}} items={items} token="tok" desktop />);
    const sheet = screen.getByRole('dialog', { name: 'Inbox' });
    const rows = within(sheet).getAllByRole('listitem').filter((li) => li.hasAttribute('data-inbox-run'));
    expect(rows.map((r) => r.getAttribute('data-inbox-run'))).toEqual(['local/app#1', 'acme/shop#2', 'acme/shop#3']);
    const esc = rows[2]!;
    expect(esc.querySelector('img')).toBeNull();
    expect(esc.querySelector('.web-inbox-t')?.textContent).toBe('<img src=x onerror=alert(1)>  evil'); // bidi stripped, shown as text
    expect(within(esc).getByRole('list', { name: 'Open findings' }).textContent).toBe('security: token logged');
    expect(within(esc).queryByRole('link', { name: 'Issue' })).toBeNull(); // a javascript: URL is no link
    expect(within(esc).getByRole('link', { name: 'Pull request' }).getAttribute('href')).toBe('https://github.com/acme/shop/pull/9');
    expect(within(esc).queryAllByRole('button')).toEqual([]); // escalated: links only
    expect(within(rows[0]!).getByText('waiting 1.5h')).toBeTruthy();
    expect(within(rows[0]!).getAllByRole('button').map((b) => b.textContent)).toEqual(['Approve…', 'Reject…']);
    expect(within(rows[1]!).queryAllByRole('button')).toEqual([]); // GitHub Issues: answered on the issue
    expect(rows[1]!.textContent).toMatch(/Reply \/factory approve or \/factory reject on the issue\./);
    expect(safe('a\u0000b⁦c d')).toBe('a b c d');
    expect(inboxOf([null, { run: 'x', key: 'k', state: 'nope' }, items[0], 'str'])).toEqual([items[0]]);
  });

  it('Approve… only requests: the desktop app confirms; an error from the route shows as it came', async () => {
    const calls: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push([url, JSON.parse(String(init?.body))]);
      return calls.length === 1 ? new Response(JSON.stringify({ requested: 'approve' })) : new Response(JSON.stringify({ error: 'a confirmation is already open in the desktop app: answer it, then ask again' }), { status: 400 });
    }));
    render(<InboxSheet open onClose={() => {}} items={items} token="tok" desktop />);
    const row = screen.getByRole('dialog', { name: 'Inbox' }).querySelector<HTMLElement>('[data-inbox-run="local/app#1"]')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Approve…' }));
    await waitFor(() => expect(within(row).getByRole('status').textContent).toBe('Confirm it in the dialog the app opened: type the project to approve the spec.'));
    fireEvent.click(within(row).getByRole('button', { name: 'Reject…' }));
    await waitFor(() => expect(within(row).getByRole('status').textContent).toMatch(/already open/));
    expect(calls).toEqual([['/api/inbox/spec', { run: 'local/app#1', decision: 'approve' }], ['/api/inbox/spec', { run: 'local/app#1', decision: 'reject' }]]);
  });

  it('plain F ui or the published page: no buttons, the terminal command instead', () => {
    render(<InboxSheet open onClose={() => {}} items={items.slice(0, 1)} token="tok" />);
    const sheet = screen.getByRole('dialog', { name: 'Inbox' });
    expect(within(sheet).queryAllByRole('button').filter((b) => /Approve|Reject/.test(b.textContent ?? ''))).toEqual([]);
    expect(sheet.textContent).toMatch(/F approve local\/app#1 \(add --reject to reject\)/);
  });

  it('the header shows the count; #inbox:<run> (a notification click) opens it at that run; nothing waiting says so', async () => {
    history.replaceState(null, '', '/#' + 'inbox:' + encodeURIComponent('acme/shop#3'));
    render(<App load={async () => ({ ...data, inbox: items })} />);
    const sheet = await screen.findByRole('dialog', { name: 'Inbox' });
    expect(sheet.querySelector('[aria-current]')?.getAttribute('data-inbox-run')).toBe('acme/shop#3');
    expect(screen.getAllByRole('button', { name: 'Inbox (3)' }).length).toBe(1);
  });

  it('an empty inbox', () => {
    render(<InboxSheet open onClose={() => {}} items={[]} />);
    expect(screen.getByText('Nothing waits for you')).toBeTruthy();
  });
});
