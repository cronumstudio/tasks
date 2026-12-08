#!/usr/bin/env node
/**
 * Copies of Tasks' data from the command line: the whole install, or one
 * account's, out to a zip and into another install. Run it where the server
 * runs —inside the container, `docker exec -it -u node tasks node scripts/data.js …`—
 * so it uses the same DATA_DIR; SQLite lets it work next to the server.
 *
 *   node scripts/data.js export /data/copy.zip [--account ana]
 *   node scripts/data.js import /data/copy.zip --email ana=it@example.com --skip tests
 *   node scripts/data.js import /data/copy.zip --email ana=it@example.com --skip tests --apply
 *
 * Without --apply, import only says what it would do. Every option is in
 * server/suite/tools/data-cli.js.
 */
import { suite } from '../server/platform.js';
import { TASKS_DATA } from '../server/portable.js';
import { APP_VERSION } from '../server/version.js';
import { runDataCli } from '../server/suite/tools/data-cli.js';

process.exitCode = await runDataCli({ suite, declaration: TASKS_DATA, version: APP_VERSION });
suite.database.close();
