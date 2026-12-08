/**
 * Tokens for the old users.mcp_token column: the suite's (suite/crypto.js),
 * which keeps the formats Tasks always stored, so no connector stops working.
 * `hashMcpToken` and `tokenPrefix` are only for the old migration that moved
 * users.mcp_token into its own table (migrations.js); `randomToken` also fills
 * that column for a new account where it still exists (platform.js).
 */
export { randomToken, sha256 as hashMcpToken } from './suite/crypto.js';

/** The visible piece that identifies a token in the list without revealing it. */
export const tokenPrefix = (token) => String(token).slice(0, 12);
