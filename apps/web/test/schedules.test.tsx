import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Schedules, type ScheduleRow } from '../src/Schedules.tsx';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const rows: ScheduleRow[] = [
  { id: '0a1b2c3d', repo: 'acme/app', mode: 'next', every: '1h', keepAwake: true, installed: true, last: { at: '2026-11-30T11:00:00.000Z', ended: '2026-11-30T11:05:00.000Z', result: 'skipped', exit: null, why: 'acme/app#3 has a run in progress' } },
  { id: '4e5f6a7b', repo: 'acme/app', mode: 'triage', every: 'daily 09:00', keepAwake: false, installed: false, broken: true, last: null },
  { id: '8c9d0e1f', repo: 'acme/other', mode: 'next', every: '2h', keepAwake: false, installed: true, last: null },
];
const sched = (x = {}) => ({ macos: true, list: rows, ...x });

describe('schedules on the project page (#157)', () => {
  it("lists this project's schedules read-only: mode, interval, keep-awake, the last tick; no add control", () => {
    render(<Schedules schedules={sched()} project="acme/app" />);
    const sec = screen.getByRole('region', { name: 'Schedules' });
    const items = within(sec).getAllByRole('listitem');
    expect(items).toHaveLength(2); // acme/other's is not here
    expect(items[0]!.textContent).toMatch(/next every 1h · keeps the Mac awake/);
    expect(items[0]!.textContent).toMatch(/Last tick.*skipped.*acme\/app#3 has a run in progress/);
    expect(items[1]!.textContent).toMatch(/triage every daily 09:00/);
    expect(items[1]!.textContent).toMatch(/No tick yet/);
    expect(items[1]!.textContent).toMatch(/Not installed/);
    expect(items[1]!.textContent).toMatch(/its agent can.t start: F schedule list says why/);
    expect(within(sec).queryByRole('button', { name: /add/i })).toBeNull();
    expect(sec.textContent).not.toMatch(/F schedule add/); // the page never adds; with none listed it only says where
    // read-only without the desktop app: the terminal command, no button
    expect(within(sec).queryAllByRole('button')).toEqual([]);
    expect(items[0]!.textContent).toMatch(/F schedule remove 0a1b2c3d --reason "…"/);
  });

  it('Remove… needs a reason and only requests: the desktop app confirms; a refusal shows as it came', async () => {
    const calls: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => { calls.push([url, JSON.parse(String(init.body))]);
      return calls.length === 1 ? new Response(JSON.stringify({ requested: 'remove' })) : new Response(JSON.stringify({ error: 'a confirmation is already open in the desktop app: answer it, then ask again' }), { status: 400 }); }));
    render(<Schedules schedules={sched()} project="acme/app" token="tok" desktop />);
    const row = screen.getAllByRole('listitem')[0]!;
    const btn = within(row).getByRole('button', { name: 'Remove…' });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(row).getByRole('textbox', { name: 'Reason for removing it' }), { target: { value: 'too noisy' } });
    fireEvent.click(btn);
    await waitFor(() => expect(within(row).getByRole('status').textContent).toMatch(/Confirm it in the app.s dialog/));
    expect(calls).toEqual([['/api/schedules/remove', { id: '0a1b2c3d', reason: 'too noisy' }]]);
    fireEvent.click(btn);
    await waitFor(() => expect(within(row).getByRole('status').textContent).toBe('a confirmation is already open in the desktop app: answer it, then ask again'));
  });

  it('off macOS it says scheduling is macOS-only; an unreadable store says so; with none it names no add button', () => {
    const { rerender } = render(<Schedules schedules={sched({ macos: false, list: [] })} project="acme/app" />);
    expect(screen.getByRole('region', { name: 'Schedules' }).textContent).toMatch(/Scheduling is macOS-only/);
    rerender(<Schedules schedules={sched({ list: [], error: 'the schedules store is unreadable: F schedule list says why' })} project="acme/app" />);
    expect(screen.getByRole('region', { name: 'Schedules' }).textContent).toMatch(/unreadable/);
    rerender(<Schedules schedules={sched({ list: [] })} project="acme/app" />);
    expect(screen.getByRole('region', { name: 'Schedules' }).textContent).toMatch(/None\. Schedules are added at your own terminal/);
    rerender(<Schedules schedules={undefined} project="acme/app" />);
    expect(screen.queryByRole('region', { name: 'Schedules' })).toBeNull(); // F render's file carries none
  });
});
