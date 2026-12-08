/**
 * Whose something is in Tasks (suite-core ownership.js, the same rule in every
 * module): a list and everything in it is its owner's. Whoever edits a list
 * shared with them may change its tasks, but deletes only the tasks they made
 * (`created_by`) and the files they uploaded (`user_id`); a category keeps no
 * author, so only the owner deletes it. Only the owner purges or empties the
 * trash of a list. A task moved out of the owner's list into one that isn't
 * theirs is refused with a copy offered instead (store.js updateTask), and one
 * of the person's own put in someone else's list is theirs from then on. When
 * the owner deletes a list they shared, whoever had it is told (deleteLists).
 * Forgetting a suggestion (forgetItem, DELETE /api/lists/:id/suggestions) is
 * an edit, not a deletion: it removes no
 * task, only the list's memory of a title, which comes back the next time that
 * title is added, so whoever edits the list may do it.
 *
 * The suite's, for store.js, the routes and the MCP alike: in Tasks' words (the
 * `texts` platform.js gives the suite), with the suite's email, push and one
 * brake on these notices as they are when a notice goes. Without modules.push
 * (or a mail server) there is simply no push (or email) to send.
 */
import { suite } from './platform.js';

export const { ownership } = suite;
