/**
 * Who an offer names, and what it tells. With
 * WorkOS, so the directory is closed: by id one names only whoever one shares a list with, never
 * an account one only offered a list by email; taking a list back from someone who
 * never had it tells nobody, nor do the list's changes reach whoever hasn't answered
 * its invitation, and each offer that tells them counts; a chip offers by name and
 * the owner never learns the email; and share_list's options are the share dialog's
 * chips.
 *
 *   node --test test/invites.test.js
 */
import test from 'node:test';
import { startApp, fakeWorkos, liveChannel, mcp } from '../server/suite/tools/test-kit.mjs';
import { checks, SERVER } from './checks.js';

/** The notices a live channel got since `from` (its mark()), as their data. */
const noticesSince = (channel, from) => channel.frames.filter((frame) => /^event: change$/m.test(frame))
  .slice(from).map((frame) => JSON.parse(frame.match(/^data: (.*)$/m)?.[1] ?? 'null'));

test('Invitations: who an offer names, and what it tells', (t) => checks(t, async ({ check, started }) => {
  const workos = await fakeWorkos({
    accounts: {
      user_ana: { id: 'user_ana', email: 'ana@example.com', email_verified: true, first_name: 'Ana' },
      user_luis: { id: 'user_luis', email: 'luis.privado@example.com', email_verified: true, first_name: 'Luis' },
      user_marta: { id: 'user_marta', email: 'marta@example.com', email_verified: true, first_name: 'Marta' },
      user_victor: { id: 'user_victor', email: 'victor@example.com', email_verified: true, first_name: 'Víctor' },
    },
  });
  t.after(() => workos.close());
  const app = await startApp(SERVER, {
    prefix: 'tasks-invites-',
    env: {
      DEFAULT_LANGUAGE: 'es', AUTH_PROVIDER: 'workos', WORKOS_API_URL: workos.url, WORKOS_AUTHKIT_DOMAIN: workos.url,
      WORKOS_CLIENT_ID: workos.clientId, WORKOS_API_KEY: workos.apiKey, ADMIN_EMAIL: 'admin@example.com',
    },
  });
  t.after(() => app.stop());
  started('The server starts in WorkOS mode', app.down, app.log);

  const signIn = async (id) => workos.signIn(app.base, id, { app: 'tasks' });
  const [ana, luis, marta, victor] = [await signIn('user_ana'), await signIn('user_luis'), await signIn('user_marta'), await signIn('user_victor')];
  const idOf = async (who) => (await who.client('GET', '/api/me')).data?.user?.id;
  const luisId = await idOf(luis);
  const victorId = await idOf(victor);
  const newList = async (who, name) => (await who.client('POST', '/api/lists', { name })).data ?? {};
  const sharesOf = async (listId) => (await ana.client('GET', '/api/bootstrap')).data?.lists?.find((l) => l.id === listId)?.shares ?? [];

  // Víctor is only offered a list by email, and hasn't answered.
  const victorLive = await liveChannel(app.base, victor.cookie);
  t.after(() => victorLive.close());
  const trip = await newList(ana, 'Viaje');
  const other = await newList(ana, 'Otra');
  const offeredAt = victorLive.mark();
  await ana.client('POST', `/api/lists/${trip.id}/share`, { email: 'victor@example.com' });
  check('Offered a list by email, he hears of the invitation',
    !!await victorLive.after(offeredAt, (data) => data?.type === 'share' && data.list_id === trip.id, 2000));
  const byHisId = await ana.client('POST', `/api/lists/${other.id}/share`, { user_id: victorId });
  const byNobodysId = await ana.client('POST', `/api/lists/${other.id}/share`, { user_id: 987654 });
  check('An account only offered a list by email answers by its id as an id nobody has',
    byHisId.status === 404 && byNobodysId.status === 404 && JSON.stringify(byHisId.data) === JSON.stringify(byNobodysId.data),
    JSON.stringify([byHisId.status, byHisId.data, byNobodysId.data]));
  check('…and nothing is offered to it', (await sharesOf(other.id)).length === 0, JSON.stringify(await sharesOf(other.id)));
  const waiting = await sharesOf(trip.id);
  const takenById = await ana.client('DELETE', `/api/lists/${trip.id}/share/${victorId}`);
  check('Taking it back by the id of the account behind the address changes nothing: that is the offer\'s row',
    takenById.status === 200 && JSON.stringify(await sharesOf(trip.id)) === JSON.stringify(waiting) && waiting.length === 1
    && (await victor.client('GET', '/api/bootstrap')).data?.pending_shares?.some((l) => l.id === trip.id), JSON.stringify(waiting));

  // Ana goes on with her list while his invitation waits: tasks, a new name.
  const editing = victorLive.mark();
  for (let i = 0; i < 3; i++) await ana.client('POST', `/api/lists/${trip.id}/tasks`, { title: `Billete ${i}` });
  await ana.client('PATCH', `/api/lists/${trip.id}`, { name: 'Viaje a Roma' });
  check('None of what Ana does with her list reaches him until he accepts it',
    await victorLive.after(editing, () => true, 800) === null, JSON.stringify(noticesSince(victorLive, editing)));

  // To the trash: his invitation goes with it, and he is told so, once, with no list named, so its
  // card leaves his sidebar by itself; pressed before that, it is gone (404).
  const trashing = victorLive.mark();
  await ana.client('DELETE', `/api/lists/${trip.id}`);
  const gone = await victorLive.after(trashing, (data) => data?.type === 'share', 2000);
  await victorLive.after(victorLive.mark(), () => false, 400);
  check('Her list to the trash, he hears once that his invitations changed, with no list named',
    gone && gone.list_id == null && noticesSince(victorLive, trashing).length === 1, JSON.stringify(noticesSince(victorLive, trashing)));
  check('…and his invitation is gone',
    !(await victor.client('GET', '/api/bootstrap')).data?.pending_shares?.some((l) => l.id === trip.id));
  const lateAccept = await victor.client('POST', `/api/lists/${trip.id}/accept`, {});
  const lateDecline = await victor.client('DELETE', `/api/lists/${trip.id}/share/${victorId}`);
  check('…so accepting or declining it answers 404, which takes its card away (views.js invitationCard)',
    lateAccept.status === 404 && lateAccept.data?.error === 'no_pending_invitation' && lateDecline.status === 404,
    JSON.stringify([lateAccept.status, lateAccept.data, lateDecline.status, lateDecline.data]));

  const restoring = victorLive.mark();
  await ana.client('POST', `/api/lists/${trip.id}/restore`);
  const back = await victorLive.after(restoring, (data) => data?.type === 'share', 2000);
  check('Back from the trash, he hears it the same way',
    back && back.list_id == null, JSON.stringify(noticesSince(victorLive, restoring)));
  check('…and his invitation waits for him again, by its new name',
    (await victor.client('GET', '/api/bootstrap')).data?.pending_shares?.some((l) => l.id === trip.id && l.name === 'Viaje a Roma'));

  // "Taking back" a list from someone who never had it, again and again.
  const live = await liveChannel(app.base, luis.cookie);
  t.after(() => live.close());
  const before = live.mark();
  for (let i = 0; i < 5; i++) await ana.client('DELETE', `/api/lists/${other.id}/share/${luisId}`);
  check('Taking a list back from someone who never had it tells them nothing', await live.after(before, () => true, 800) === null);

  // Ana and Luis both have Marta's list: Luis is one of Ana's chips, by his name.
  const home = await newList(marta, 'Casa');
  await marta.client('POST', `/api/lists/${home.id}/share`, { email: 'ana@example.com' });
  await marta.client('POST', `/api/lists/${home.id}/share`, { email: 'luis.privado@example.com' });
  await ana.client('POST', `/api/lists/${home.id}/accept`, {});
  await luis.client('POST', `/api/lists/${home.id}/accept`, {});
  const chips = (await ana.client('GET', '/api/sharing/people')).data?.people ?? [];
  check('Someone one shares a list with is a chip, by name, without an email',
    chips.some((p) => p.id === luisId && p.name === 'Luis') && !JSON.stringify(chips).includes('@'), JSON.stringify(chips));
  const offering = live.mark();
  const picked = await ana.client('POST', `/api/lists/${other.id}/share`, { user_id: luisId, permission: 'view' });
  const row = (await sharesOf(other.id)).find((s) => s.user_id === luisId);
  check('Offered by his chip, Luis shows by his name while it waits, and his email nowhere',
    picked.status === 200 && row?.display_name === 'Luis' && row.accepted === false
    && ![JSON.stringify(picked.data), JSON.stringify(await sharesOf(other.id))].some((text) => text.includes('luis.privado@')),
    JSON.stringify(row));
  const told = await live.after(offering, (data) => data?.type === 'share' && data.list_id === other.id, 2000);
  check('…and he hears of the offer itself, as always', !!told, JSON.stringify(told));

  // share_list's options are those chips: never whoever was only offered a list by email.
  const now = Math.floor(Date.now() / 1000);
  const assistant = mcp(app.base, workos.sign({ iss: workos.url, sub: 'user_ana', iat: now, exp: now + 300 }));
  const nobody = await assistant('share_list', { list: 'Otra', username: 'zzzzzz' });
  const number = await assistant('share_list', { list: 'Otra', username: '999' });
  check('share_list with a name nobody has lists no account only offered a list by email',
    nobody.isError && number.isError && ![nobody.text, number.text].some((text) => /V[ií]ctor|victor/i.test(text)),
    JSON.stringify([nobody.text, number.text]));
  const his = await assistant('share_list', { list: 'Otra', username: 'victor' });
  check('…nor finds it by its username', his.isError && !/Invitation sent/.test(his.text), his.text);
  const byTool = live.mark();
  const known = await assistant('share_list', { list: 'Otra', username: 'Luis' });
  check('…and still finds whoever one shares a list with', !known.isError && /Invitation sent to Luis/.test(known.text), known.text);
  // Its notice reaches him before the next count starts (on a slow machine it came after).
  await live.after(byTool, (data) => data?.type === 'share' && data.list_id === other.id, 2000);

  // Offered again and again by his id before he answers, view and edit by turns: each tells him.
  const again = live.mark();
  const answers = [];
  for (let i = 0; i < 25; i++) {
    answers.push((await ana.client('POST', `/api/lists/${other.id}/share`, { user_id: luisId, permission: i % 2 ? 'view' : 'edit' })).status);
  }
  const through = answers.filter((status) => status === 200).length;
  const offersHeard = () => noticesSince(live, again).filter((data) => data?.type === 'share' && data.list_id === other.id).length;
  // As many as went through, then a moment more for any past them.
  await live.after(again, () => offersHeard() >= through, 3000);
  await live.after(live.mark(), () => false, 600);
  const heard = offersHeard();
  check('Offered again and again before he answers, each offer counts: the brake stops them, and he hears of no more',
    answers.includes(429) && through < 20 && heard === through, JSON.stringify({ answers, heard }));
}));
