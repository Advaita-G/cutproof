// TEST ONLY. Runs one night with fakes in its own process so a test can kill it with SIGKILL.
// usage: node night-child.mjs <workDir> <runDir> <hangRecordingId|-> [--resume]
import path from 'node:path';
import { runShift } from '../src/shift.mjs';
import { makeFakes, testConfig } from './fakes.mjs';
import { scriptedClaude } from './scripted-claude.mjs';

const [workDir, runDir, hangId, flag] = process.argv.slice(2);
const fakes = makeFakes({ dir: workDir, hang: hangId === '-' ? null : { id: hangId, marker: path.join(workDir, 'hang.marker') } });
const outcome = await runShift({
  config: testConfig(), runDir, resume: flag === '--resume', deps: fakes.deps, execute: scriptedClaude(),
});
process.stdout.write(`${JSON.stringify(outcome)}\n`);
