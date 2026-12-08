/**
 * Whose it is: what Ana shares stays hers.
 * Bob edits her list, but deletes only the tasks he made, never purges or empties her trash, and
 * moving her task into a list of his is refused with a copy offered instead. A task of his put in
 * her list becomes hers, and the assistant says so. When she deletes the list, Bob is told.
 * The same through REST and through the MCP. With WorkOS, so each account has its email.
 *
 *   node --test test/ownership.test.js
 */
import test from 'node:test';
import { startApp, fakeWorkos, mcp } from '../server/suite/tools/test-kit.mjs';
import { checks, SERVER } from './checks.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60, 1)]);

test('Whose it is: editing is not taking away', (t) => checks(t, async ({ check, started }) => {
  const workos = await fakeWorkos({
    accounts: {
      user_ana: { id: 'user_ana', email: 'ana@example.com', email_verified: true, first_name: 'Ana' },
      user_bob: { id: 'user_bob', email: 'bob@example.com', email_verified: true, first_name: 'Bob' },
    },
  });
  t.after(() => workos.close());
  const app = await startApp(SERVER, {
    prefix: 'tasks-ownership-',
    env: {
      DEFAULT_LANGUAGE: 'es', AUTH_PROVIDER: 'workos', WORKOS_API_URL: workos.url, WORKOS_AUTHKIT_DOMAIN: workos.url,
      WORKOS_CLIENT_ID: workos.clientId, WORKOS_API_KEY: workos.apiKey, ADMIN_EMAIL: 'admin@example.com',
    },
  });
  t.after(() => app.stop());
  started('The server starts in WorkOS mode', app.down, app.log);

  const { client: ana, cookie: anaCookie } = await workos.signIn(app.base, 'user_ana', { app: 'tasks' });
  const { client: bob, cookie: bobCookie } = await workos.signIn(app.base, 'user_bob', { app: 'tasks' });
  const anaId = (await ana('GET', '/api/me')).data?.user?.id;
  const bobId = (await bob('GET', '/api/me')).data?.user?.id;

  /** A list of Ana's shared with Bob to edit, accepted. */
  const sharedList = async (name) => {
    const list = (await ana('POST', '/api/lists', { name })).data;
    await ana('POST', `/api/lists/${list.id}/share`, { email: 'bob@example.com', permission: 'edit' });
    await bob('POST', `/api/lists/${list.id}/accept`, {});
    return list;
  };
  const add = async (who, listId, data) => (await who('POST', `/api/lists/${listId}/tasks`, data)).data;
  const tasksOf = async (who, listId) => (await who('GET', `/api/lists/${listId}/tasks`)).data ?? [];
  const trashOf = async (who) => (await who('GET', '/api/trash')).data ?? { tasks: [], files: [] };
  const upload = (cookie, taskId) => fetch(`${app.base}/api/tasks/${taskId}/files?name=foto.png`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie }, body: PNG,
  }).then(async (res) => ({ status: res.status, data: await res.json().catch(() => null) }));
  const notYours = (res) => res.status === 403 && res.data?.error === 'not_yours'
    && res.data.owner === 'Ana' && res.data.owner_id === anaId;

  const home = await sharedList('Casa');
  const bobsOwn = (await bob('POST', '/api/lists', { name: 'Lo mío' })).data;

  /* --- Deleting: only what one made, or everything in one's own list --- */
  const hers = await add(ana, home.id, { title: 'Pintar la valla', subtasks: ['Lijar'] });
  const his = await add(bob, home.id, { title: 'Comprar clavos', subtasks: ['Medir'] });

  const refused = await bob('DELETE', `/api/tasks/${hers.id}`);
  check('An editor deleting a task of the owner’s gets 403 not_yours, with whose it is',
    notYours(refused), JSON.stringify([refused.status, refused.data]));
  check('…and the task stays in the list', (await tasksOf(ana, home.id)).some((x) => x.id === hers.id));
  const ownDelete = await bob('DELETE', `/api/tasks/${his.id}`);
  check('An editor deletes a task he made himself', ownDelete.status === 200, JSON.stringify(ownDelete.data));
  check('…which goes to the list’s trash', (await trashOf(ana)).tasks.some((x) => x.id === his.id));

  // Steps go with their task: whoever may delete the task may delete its steps.
  const theirStep = (await tasksOf(ana, home.id)).find((x) => x.id === hers.id)?.subtasks?.[0];
  const stepRefused = await bob('DELETE', `/api/subtasks/${theirStep?.id}`);
  check('An editor deleting a step of the owner’s task gets 403 not_yours', notYours(stepRefused),
    JSON.stringify([stepRefused.status, stepRefused.data]));
  const hisToo = await add(bob, home.id, { title: 'Llamar al cerrajero', subtasks: ['Buscar el número'] });
  const ownStep = await bob('DELETE', `/api/subtasks/${hisToo.subtasks?.[0]?.id}`);
  check('…and deletes a step of a task he made', ownStep.status === 200 && ownStep.data?.subtasks?.length === 0,
    JSON.stringify([ownStep.status, ownStep.data?.subtasks]));

  // Categories keep no author: only the owner deletes them.
  const shelf = (await ana('POST', `/api/lists/${home.id}/item-categories`, { name: 'Ferretería' })).data;
  const categoryRefused = await bob('DELETE', `/api/item-categories/${shelf.id}`);
  check('An editor deleting a category gets 403 not_yours', notYours(categoryRefused),
    JSON.stringify([categoryRefused.status, categoryRefused.data]));
  check('…and the owner deletes it', (await ana('DELETE', `/api/item-categories/${shelf.id}`)).status === 200);

  // Files keep who uploaded them.
  const anaFile = (await upload(anaCookie, hers.id)).data?.files?.[0];
  const fileRefused = await bob('DELETE', `/api/files/${anaFile?.id}`);
  check('An editor removing a file the owner uploaded gets 403 not_yours', notYours(fileRefused),
    JSON.stringify([fileRefused.status, fileRefused.data]));
  const bobFile = (await upload(bobCookie, hers.id)).data?.files?.find((f) => f.user_id === bobId);
  const ownFile = await bob('DELETE', `/api/files/${bobFile?.id}`);
  check('…and removes a file he uploaded himself', ownFile.status === 200, JSON.stringify([ownFile.status, ownFile.data]));

  /* --- The trash: only the owner purges or empties it --- */
  const purgeRefused = await bob('DELETE', `/api/trash/${his.id}`);
  check('An editor purging a task from the owner’s trash gets 403 not_yours, even one he made',
    notYours(purgeRefused), JSON.stringify([purgeRefused.status, purgeRefused.data]));
  const filePurgeRefused = await bob('DELETE', `/api/trash/files/${bobFile?.id}`);
  check('…and the same for a file of the owner’s trash', notYours(filePurgeRefused),
    JSON.stringify([filePurgeRefused.status, filePurgeRefused.data]));
  const mine = await add(bob, bobsOwn.id, { title: 'Algo mío' });
  await bob('DELETE', `/api/tasks/${mine.id}`);
  const emptied = await bob('DELETE', '/api/trash');
  check('Emptying the trash empties only that of one’s own lists',
    emptied.status === 200 && emptied.data?.purged === 1 && emptied.data.files === 0, JSON.stringify(emptied.data));
  const anaTrash = await trashOf(ana);
  check('…the owner’s trash is untouched, files and all',
    anaTrash.tasks.some((x) => x.id === his.id) && anaTrash.files.some((f) => f.id === bobFile?.id),
    JSON.stringify(anaTrash));
  check('The owner purges what is in her trash', (await ana('DELETE', `/api/trash/${his.id}`)).status === 200
    && (await ana('DELETE', `/api/trash/files/${bobFile?.id}`)).status === 200);

  /* --- Moving out: refused, a copy offered instead --- */
  const fence = await add(ana, home.id, { title: 'Barnizar', notes: 'Dos manos', priority: 'high', due_date: '2026-12-01', subtasks: ['Comprar barniz'] });
  const moveRefused = await bob('PATCH', `/api/tasks/${fence.id}`, { list_id: bobsOwn.id });
  check('An editor moving the owner’s task into a list of his gets 403 not_yours, with a copy offered',
    notYours(moveRefused) && moveRefused.data.copy === true, JSON.stringify([moveRefused.status, moveRefused.data]));
  check('…and the task stays where it was', (await tasksOf(ana, home.id)).some((x) => x.id === fence.id));
  const copied = await bob('PATCH', `/api/tasks/${fence.id}`, { list_id: bobsOwn.id, copy: true });
  check('With copy: true a copy is made in his list',
    copied.status === 200 && copied.data?.id !== fence.id && copied.data.list_id === bobsOwn.id
    && copied.data.title === 'Barnizar' && copied.data.notes === 'Dos manos' && copied.data.priority === 'high'
    && copied.data.due_date === '2026-12-01' && copied.data.subtasks?.[0]?.title === 'Comprar barniz',
    JSON.stringify([copied.status, copied.data]));
  check('…and the original stays in the owner’s list, as it was',
    (await tasksOf(ana, home.id)).some((x) => x.id === fence.id && x.list_id === home.id));

  // Between two lists of the same owner an editor still moves.
  const garden = await sharedList('Jardín');
  const within = await bob('PATCH', `/api/tasks/${fence.id}`, { list_id: garden.id });
  check('Between two lists of the same owner an editor moves it', within.status === 200 && within.data?.list_id === garden.id,
    JSON.stringify([within.status, within.data?.list_id]));

  // Giving: a task of his put in her list is hers now.
  const gift = await add(bob, bobsOwn.id, { title: 'Regalo' });
  const given = await bob('PATCH', `/api/tasks/${gift.id}`, { list_id: home.id });
  check('A task of one’s own goes into someone else’s list', given.status === 200 && given.data?.list_id === home.id);

  /* --- The MCP: the same rules, through the same store --- */
  const anaToken = (await ana('POST', '/api/me/tokens', { name: 'Claude' })).data?.token;
  const bobToken = (await bob('POST', '/api/me/tokens', { name: 'Claude' })).data?.token;
  const anaCall = mcp(app.base, anaToken);
  const call = mcp(app.base, bobToken);

  const tools = (await fetch(`${app.base}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobToken}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  }).then((r) => r.json())).result?.tools ?? [];
  const tool = (name) => tools.find((x) => x.name === name);
  check('delete_task says the task goes to the trash, not that it is gone for good',
    /trash/i.test(tool('delete_task')?.description) && !/permanent/i.test(tool('delete_task')?.description),
    tool('delete_task')?.description);
  check('update_task takes copy', tool('update_task')?.inputSchema?.properties?.copy?.type === 'boolean');

  const hersAgain = await add(ana, home.id, { title: 'Podar el seto', subtasks: ['Afilar'] });
  const mcpDelete = await call('delete_task', { task_ref: String(hersAgain.id) });
  check('MCP delete_task of the owner’s task: refused, naming her',
    mcpDelete.isError && /isn’t yours/.test(mcpDelete.text) && /Ana/.test(mcpDelete.text), mcpDelete.text);
  const mcpStep = await call('delete_subtask', { task_ref: String(hersAgain.id), subtask_ref: 'Afilar' });
  check('MCP delete_subtask of a step of hers: refused', mcpStep.isError && /isn’t yours/.test(mcpStep.text), mcpStep.text);
  await ana('POST', `/api/lists/${home.id}/item-categories`, { name: 'Jardinería' });
  const mcpCategory = await call('manage_item_category', { list: String(home.id), action: 'delete', name: 'Jardinería' });
  check('MCP manage_item_category delete: refused to an editor', mcpCategory.isError && /isn’t yours/.test(mcpCategory.text),
    mcpCategory.text);
  const ownByMcp = await add(bob, home.id, { title: 'Barrer hojas' });
  const mcpOwnDelete = await call('delete_task', { task_ref: String(ownByMcp.id) });
  check('MCP delete_task of a task he made: done, to the trash', !mcpOwnDelete.isError
    && (await trashOf(ana)).tasks.some((x) => x.id === ownByMcp.id), mcpOwnDelete.text);

  const mcpMove = await call('update_task', { task_ref: String(hersAgain.id), move_to_list: String(bobsOwn.id) });
  check('MCP update_task moving her task out: refused, saying copy: true would take a copy',
    mcpMove.isError && /isn’t yours/.test(mcpMove.text) && /copy: true/.test(mcpMove.text), mcpMove.text);
  const mcpCopy = await call('update_task', { task_ref: String(hersAgain.id), move_to_list: String(bobsOwn.id), copy: true });
  const bobsTasks = await tasksOf(bob, bobsOwn.id);
  check('…and with copy: true there is a copy in his list, the original where it was',
    !mcpCopy.isError && /cop/i.test(mcpCopy.text) && bobsTasks.some((x) => x.title === 'Podar el seto' && x.subtasks?.length === 1)
    && (await tasksOf(ana, home.id)).some((x) => x.id === hersAgain.id), mcpCopy.text);
  const mcpGift = await add(bob, bobsOwn.id, { title: 'Otro regalo' });
  // Said before, and done only when asked again: it went and was said after.
  const mcpAsked = await call('update_task', { task_ref: String(mcpGift.id), move_to_list: String(home.id) });
  check('MCP update_task moving a task of his into her list asks first, saying it will be hers, and moves nothing',
    mcpAsked.isError && /It will belong to Ana/.test(mcpAsked.text) && /give: true/.test(mcpAsked.text)
    && (await tasksOf(bob, bobsOwn.id)).some((x) => x.id === mcpGift.id), mcpAsked.text);
  const mcpGiven = await call('update_task', { task_ref: String(mcpGift.id), move_to_list: String(home.id), give: true });
  check('…and with give: true it goes, and says it is hers now',
    !mcpGiven.isError && /It now belongs to Ana/.test(mcpGiven.text)
    && (await tasksOf(ana, home.id)).some((x) => x.id === mcpGift.id), mcpGiven.text);
  const anaMoves = await anaCall('update_task', { task_ref: String(hersAgain.id), move_to_list: String(garden.id) });
  check('…and moving between one’s own lists says nothing of the kind', !anaMoves.isError && !/belongs/.test(anaMoves.text),
    anaMoves.text);
  // copy: true is a copy whoever asks: the owner asking for one moved the task.
  const anaCopies = await anaCall('update_task', { task_ref: String(hersAgain.id), move_to_list: String(home.id), copy: true });
  const inGarden = await tasksOf(ana, garden.id);
  const inHome = await tasksOf(ana, home.id);
  check('The owner asking for a copy between her own lists gets a copy: the original stays where it was',
    !anaCopies.isError && /Copied/.test(anaCopies.text) && inGarden.some((x) => x.id === hersAgain.id)
    && inHome.some((x) => x.id !== hersAgain.id && x.title === 'Podar el seto'), anaCopies.text);
  const restCopy = await ana('PATCH', `/api/tasks/${hersAgain.id}`, { list_id: home.id, copy: true });
  check('…and over REST too', restCopy.status === 200 && restCopy.data.id !== hersAgain.id
    && (await tasksOf(ana, garden.id)).some((x) => x.id === hersAgain.id), JSON.stringify(restCopy.data));

  /* --- The list itself: only its owner changes, shares or deletes it, and she is named --- */
  const listEdit = await bob('PATCH', `/api/lists/${home.id}`, { name: 'Mía' });
  check('An editor renaming the owner’s list gets 403 not_yours, naming her, for changing it',
    notYours(listEdit) && listEdit.data.action === 'edit', JSON.stringify([listEdit.status, listEdit.data]));
  const listShare = await bob('POST', `/api/lists/${home.id}/share`, { email: 'otra@example.com', permission: 'view' });
  check('…sharing it, the same, for sharing it', notYours(listShare) && listShare.data.action === 'share',
    JSON.stringify([listShare.status, listShare.data]));
  const listDelete = await bob('DELETE', `/api/lists/${home.id}`);
  check('…deleting it, the same, to ask her to delete it', notYours(listDelete) && listDelete.data.action == null,
    JSON.stringify([listDelete.status, listDelete.data]));
  check('…and the list is as it was', (await ana('GET', `/api/lists/${home.id}`)).data?.name === 'Casa');

  /* --- The owner deletes a shared list: whoever had it is told --- */
  const logBefore = app.log.length;
  const gone = await ana('DELETE', `/api/lists/${home.id}`);
  check('The owner deletes her shared list', gone.status === 200);
  let told = false;
  for (let i = 0; i < 40 && !told; i++) {
    told = /\[mail\] to bob@example\.com: .*Casa/.test(app.log.slice(logBefore));
    if (!told) await new Promise((resolve) => { setTimeout(resolve, 50); });
  }
  check('…and Bob, who had it, gets an email saying so', told, app.log.slice(logBefore).slice(0, 600));
  check('…but not she, who deleted it', !/\[mail\] to ana@example\.com: .*Casa/.test(app.log.slice(logBefore)));
}));
