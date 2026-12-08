/**
 * What Tasks reports for the Usage tab of Cronum Work's /admin (suite-core metrics.js,
 * createModule().metrics): what people made day by day, and a few figures of the module. Only
 * counts: no title, no note, nothing anyone wrote.
 *
 * Whoever the host leaves out (test accounts, administrators: `excluded`) is left out of every
 * figure, as the one who made, completed or owns. Days are UTC: the stored dates are ISO or
 * SQLite's own text, and either way their first ten characters are the day.
 *
 * Two statements however many people there are: the tasks created, grouped by person and day,
 * and every figure side by side in one SELECT of subqueries (all of them indexed or small).
 */
import { all, get } from './db.js';

const L = (en, es, fr, de, it) => ({ en, es, fr, de, it });

// The words, in the five languages of the app. The host picks the administrator's, else English.
const WORDS = {
  made: L('Tasks created', 'Tareas creadas', 'Tâches créées', 'Aufgaben erstellt', 'Attività create'),
  completed: L('Tasks completed', 'Tareas completadas', 'Tâches terminées', 'Aufgaben erledigt', 'Attività completate'),
  completedHint: L('since the first week shown', 'desde la primera semana mostrada',
    'depuis la première semaine affichée', 'seit der ersten angezeigten Woche', 'dalla prima settimana mostrata'),
  owners: L('People with a list', 'Personas con alguna lista', 'Personnes avec une liste', 'Personen mit einer Liste', 'Persone con una lista'),
  shared: L('Lists shared with someone', 'Listas compartidas con alguien', 'Listes partagées avec quelqu’un',
    'Mit jemandem geteilte Listen', 'Liste condivise con qualcuno'),
  repeating: L('Open repeating tasks', 'Tareas repetitivas abiertas', 'Tâches récurrentes ouvertes',
    'Offene wiederkehrende Aufgaben', 'Attività ricorrenti aperte'),
  dated: L('Open tasks with a due date', 'Tareas abiertas con fecha', 'Tâches ouvertes avec échéance',
    'Offene Aufgaben mit Fälligkeitsdatum', 'Attività aperte con scadenza'),
  nowHint: L('now', 'ahora', 'actuellement', 'aktuell', 'ora'),
};

const NOT_EXCLUDED = (column) => `${column} IS NOT NULL AND ${column} NOT IN (SELECT value FROM json_each(@out))`;

// Tasks created, by who made them (a collaborator in a shared list counts as theirs) and day.
// The ones sent to the trash were made too, so they count.
const MADE = `
  SELECT created_by AS user_id, substr(created_at, 1, 10) AS day, COUNT(*) AS count
  FROM tasks_tasks
  WHERE substr(created_at, 1, 10) >= substr(@since, 1, 10) AND ${NOT_EXCLUDED('created_by')}
  GROUP BY created_by, day ORDER BY day, created_by`;

// Lists in the trash (lists.deleted_at) are not lists anyone has any more; so neither are their tasks.
const FIGURES = `
  SELECT
    (SELECT COUNT(*) FROM tasks_tasks WHERE done = 1 AND completed_at IS NOT NULL
       AND substr(completed_at, 1, 10) >= substr(@since, 1, 10) AND ${NOT_EXCLUDED('completed_by')}) AS completed,
    (SELECT COUNT(DISTINCT owner_id) FROM lists WHERE deleted_at IS NULL AND ${NOT_EXCLUDED('owner_id')}) AS owners,
    (SELECT COUNT(DISTINCT s.list_id) FROM list_shares s JOIN lists l ON l.id = s.list_id
       WHERE s.accepted = 1 AND l.deleted_at IS NULL AND ${NOT_EXCLUDED('l.owner_id')}) AS shared,
    (SELECT COUNT(*) FROM tasks_tasks t JOIN lists l ON l.id = t.list_id
       WHERE t.done = 0 AND t.deleted_at IS NULL AND l.deleted_at IS NULL AND t.repeat_rule IS NOT NULL
       AND ${NOT_EXCLUDED('l.owner_id')}) AS repeating,
    (SELECT COUNT(*) FROM tasks_tasks t JOIN lists l ON l.id = t.list_id
       WHERE t.done = 0 AND t.deleted_at IS NULL AND l.deleted_at IS NULL AND t.due_date IS NOT NULL
       AND ${NOT_EXCLUDED('l.owner_id')}) AS dated`;

/** createModule().metrics: { since, excluded, lang } → { made, figures }. `lang` is the host's to pick. */
export function metrics({ since, excluded = [] } = {}) {
  const params = { since: String(since || '1970-01-01'), out: JSON.stringify(excluded.map(Number)) };
  const rows = all(MADE, params).map((row) => ({ user_id: Number(row.user_id), day: row.day, count: Number(row.count) }));
  const n = get(FIGURES, params);
  return {
    made: { label: WORDS.made, rows },
    figures: [
      { label: WORDS.completed, value: n.completed, hint: WORDS.completedHint },
      { label: WORDS.owners, value: n.owners, hint: WORDS.nowHint },
      { label: WORDS.shared, value: n.shared, hint: WORDS.nowHint },
      { label: WORDS.repeating, value: n.repeating, hint: WORDS.nowHint },
      { label: WORDS.dated, value: n.dated, hint: WORDS.nowHint },
    ],
  };
}
