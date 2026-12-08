/**
 * Tasks' own parts of the page, which index.html carried until Tasks could be mounted in a window
 * of Cronum Work's one-document shell: built inside whatever it is drawn in (main.js mount), so
 * two windows never share an id and the page needs nothing of Tasks to start.
 *
 * No interface text lives here: it all comes from i18n/<lang>.json through data-i18n (the text)
 * and data-i18n-attr ("attribute:key;…"), filled in once the language is loaded. The markup only
 * sets the structure. The frame, sign-in, Settings, the notices and the account menu are the
 * suite's web kit (suite/shell.js, signin.js, settings.js); frame.js moves what is below into that
 * frame: the views and the lists into the sidebar, the open list into the list pane.
 * The icons are the kit's, drawn where `data-icon` names one.
 *
 * The parts every module of Cronum Work would call the same (the sidebar's, the list pane's, the
 * task's) are named with `data-part`, not with an id: Projects has a `#nav-parts` and a `#detail`
 * of its own in the same document.
 */
import { el } from '../suite/dom.js';
import { addBar } from '../suite/ui.js';

const MARKUP = `
<div data-part="tasks-parts" hidden>
  <div data-part="nav-parts" class="tasks-nav">
    <!-- The invitations to answer, first of all (the kit's cards, docs/web-kit.md rule 10). -->
    <div id="sidebar-invites" class="sidebar-invites"></div>
    <div id="smart-views" class="smart-views" role="group" data-i18n-attr="aria-label:sidebar.viewsLabel"></div>

    <!-- The lists, under their section's label. Making a list or a group, and the trash, are the
         sidebar's foot, the kit's (frame.js). -->
    <div id="sidebar-lists" class="sidebar-lists"></div>
  </div>

  <main data-part="content" class="content">
    <header id="list-header" class="list-header"></header>
    <div id="task-area" class="task-area"></div>
    <div class="add-wrap">
      <div id="suggestions" class="suggestions" hidden role="listbox" data-i18n-attr="aria-label:app.suggestions.title"></div>
      <!-- "Where does it go?": what was just added without a category (ask-category.js). -->
      <div id="ask-category" class="ask-category" hidden aria-live="polite"></div>
      <!-- The add bar, the kit's (addBar, below): its history and its category as its tools. -->
      <div data-part="add-bar" hidden></div>
    </div>
  </main>
</div>

<div id="modal-root"></div>
`;

/**
 * Tasks' parts, appended to `root` as index.html had them in the page's body: the parts the frame
 * takes (frame.js), hidden until then, and the box of Tasks' own dialogs and menus (modals.js).
 */
export function buildParts(root) {
  const template = document.createElement('template');
  template.innerHTML = MARKUP;
  root.append(template.content);
  root.querySelector('[data-part="add-bar"]').replaceWith(addTaskBar());
}

/**
 * The add bar under the list: the kit's (addBar, the same card as Projects', rule 16 of its
 * web-kit.md), with Tasks' history and its category between the field and "Add" (`common.add`). Hidden until
 * there is a list to add to (views.js renderAddForm); main.js sends what is typed.
 */
function addTaskBar() {
  const tool = (attrs) => el('button', { type: 'button', class: 'kit-icon-btn kit-icon-btn--small', hidden: true, ...attrs });
  const bar = addBar({
    id: 'add-task-form',
    className: 'add-task',
    label: '',
    input: {
      id: 'add-task-input', class: 'kit-add-bar__input add-task-input', maxlength: '500',
      role: 'combobox', 'aria-expanded': 'false', 'aria-controls': 'suggestions',
      'data-i18n-attr': 'placeholder:app.addTask.placeholder',
    },
    tools: [
      tool({ id: 'suggest-btn', 'data-icon': 'clock', 'data-i18n-attr': 'title:app.suggestions.show;aria-label:app.suggestions.title' }),
      tool({ id: 'pin-cat-btn', 'data-i18n-attr': 'title:app.addTask.pinCategory;aria-label:app.addTask.pinCategoryShort' }),
    ],
  });
  // Its word, or on a narrow bar its + (styles.css, drawIcons): the word stays its name.
  const add = bar.querySelector('.kit-add-bar__add');
  add.classList.add('add-submit');
  add.dataset.icon = 'plus';
  add.replaceChildren(el('span', { class: 'add-submit__label', 'data-i18n': 'common.add' }));
  bar.hidden = true;
  return bar;
}
