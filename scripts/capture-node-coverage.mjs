import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const id = process.env.PALMUI_COMBINED_TEST;
if (id && process.argv[1] && resolve(process.argv[1]) === resolve('tests', id)) {
  process.on('exit', () => {
    writeFileSync(join(process.env.PALMUI_COMBINED_NODE_DIR, id + '.json'), JSON.stringify({
      runId: process.env.PALMUI_COMBINED_RUN, lane: 'node', id,
      coverage: globalThis.__palmuiModalCoverage ?? {},
      sources: globalThis.__palmuiModalSources ?? {},
    }), { flag: 'wx' });
  });
}
