#!/usr/bin/env node
// Fake `launchctl` for the schedule tests: logs each call to STUB_LAUNCHCTL_LOG, never touches launchd.
// STUB_LAUNCHCTL_FAIL=bootstrap|bootout fails that verb; STUB_LAUNCHCTL_LOADED=1 makes `print` say the job is still loaded.
import fs from 'node:fs';
const [verb, ...rest] = process.argv.slice(2);
if (process.env.STUB_LAUNCHCTL_LOG) fs.appendFileSync(process.env.STUB_LAUNCHCTL_LOG, JSON.stringify([verb, ...rest]) + '\n');
if (verb === process.env.STUB_LAUNCHCTL_FAIL) { process.stderr.write(`${verb}: Input/output error\n`); process.exit(5); }
if (verb === 'print') process.exit(process.env.STUB_LAUNCHCTL_LOADED ? 0 : 113);
process.exit(['bootstrap', 'bootout'].includes(verb) ? 0 : 2);
