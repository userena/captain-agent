// Preserve command names and provider identifiers for installed automation.
import {pathToFileURL} from 'node:url';
import {main,runLabCli as run} from './captain-test.mjs';

export const runLabCli = (args,fetchImpl) => run(args,fetchImpl,true);
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main(true);
