/**
 * Tasks on the suite: its services, created once from suite.config.js and the
 * environment by suite-core (suite/app.js), for the rest of the server to
 * import — the database with Tasks' migrations and then the suite's, sessions,
 * accounts, MCP tokens, the audit log, the brute-force brake, plans, the
 * built-in OAuth and, with AUTH_PROVIDER=workos, WorkOS.
 *
 * A mistake in the configuration or the environment (a misspelled plan, WorkOS
 * half set up) stops the start here, saying what is wrong.
 */
import product from './suite.config.js';
import { createSuite } from './suite/app.js';
import { joinHost } from './suite/host.js';
import { MIGRATIONS } from './migrations.js';
import { textsFor } from './i18n.js';
import { randomToken } from './crypto-utils.js';

/**
 * Whether the table of accounts has users.mcp_token, a column of the first
 * versions (NOT NULL UNIQUE): Tasks' own database always has it, a host's
 * never does —its accounts are the suite's, made before Tasks' tables—.
 * Asked when an account is made, long after `suite` below exists.
 */
const hasLegacyTokenColumn = () => suite.database.columnsOf('users').includes('mcp_token');

const options = {
  config: product,
  migrations: MIGRATIONS,
  hooks: {
    // The OAuth consent screen in the person's language —the user's saved one, else the
    // browser's, else English—, with Tasks' sentence about the lists (`oauth.wants`);
    // the page is the suite's, dressed with app.color.
    texts: textsFor,
    // The tokens live in their own table, so a new account gets a placeholder
    // in the old column, where there is one.
    extraColumns: () => (hasLegacyTokenColumn() ? { mcp_token: `no_token_${randomToken(8)}` } : {}),
  },
};

/**
 * As a module of a host (suite-core host.js, the app that brings several apps
 * of the suite together), the host's suite with Tasks' own parts in it: its
 * database, session and accounts are the host's, with Tasks' tables in that
 * database. On its own, as always: joinHost() is null and Tasks makes its own.
 */
const joined = joinHost(options);
/** Whether Tasks runs as a module of a host (Cronum Work): what the host keeps one of for every module. */
export const hosted = Boolean(joined);
export const suite = joined ?? createSuite(options);
