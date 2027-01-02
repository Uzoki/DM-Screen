/* =========================================================
   DM SCREEN — INITIATIVE TRACKER & DICE ROLLER
   This file controls everything on the page: adding
   combatants, editing them in place, selecting/swapping,
   reordering ties, hiding combatants from the copied list,
   the round counter, saving data in the browser, the
   paste-parser with its pop-ups, the dice roller, the mob
   attack calculator, the reference dropdowns, and the jump
   calculator.
   ========================================================= */

// ---- STATE ----
let combatants = [];        // list of { id, name, initiative, isHidden }
let round = 1;
let balanceState = { players: null, level: null, rules: 'mcdm' }; // the Encounter Balance window: the party and the chosen rules               // current round number, controlled by the +/- buttons
let idCounter = 0;           // used to give each combatant a unique id
let selectedIds = new Set(); // id of the one selected combatant (never more than one)
let swapMode = false;       // true after Swap was pressed: the next combatant clicked is the one to swap with
let playerProfiles = {};    // remembered AC/HP of manually added combatants, by lowercase name: { gronja: { ac: 17, hp: 45 } }
let undoStack = [];          // snapshots of "combatants" taken right before each change
let suspendSaving = false;   // set while a backup is being restored, so nothing overwrites the restored data
let latestRollTotal = 0;     // the total of the most recent dice roll; it pre-fills the damage / healing pop-up

// Time-tracking state: when the day started, and how long the party
// has been adventuring since then. "Current time" is never stored
// directly — it's always recalculated from these two.
let timeState = {
  startTime: '8:00 AM',
  durHours: 0,
  durMinutes: 0
};

// Date-tracking state: an in-world calendar date sitting next to the
// time tracker. Kept completely separate from timeState so the two
// can be reset independently if that's ever needed.
let dateState = {
  year: 1,
  month: 1,
  day: 1
};

const STORAGE_KEY = 'dmScreenInitiativeState';
const UNDO_LIMIT = 50; // how many past states the Undo button can step back through

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Call this right before any change to the "combatants" list, so the
// Undo button can restore exactly how things looked beforehand.
function pushUndoSnapshot() {
  undoStack.push(JSON.parse(JSON.stringify(combatants)));
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
}

// Steps the initiative list back one change. Round number and
// selections aren't part of this — just the list of combatants.
function undoLast() {
  if (undoStack.length === 0) {
    showToast('Nothing to undo');
    return;
  }
  combatants = undoStack.pop();
  selectedIds = new Set();
  swapMode = false;
  render();
  showToast('Undid last change');
}

// Small inline icons used for the show/hide (eye) button — no image
// files needed, just plain SVG shapes.
const OPEN_EYE_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>';
const CLOSED_EYE_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';

const NOTE_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M4 3h16v12l-6 6H4z"/><path d="M14 21v-6h6M8 8h8M8 12h5"/><line class="note-slash" x1="2" y1="2" x2="22" y2="22"/></svg>';

// ---- SAVE / LOAD (so refreshing the page doesn't lose your list) ----

let savedMobState = null; // mob attack calculator values restored from storage, applied once on page load

function save() {
  if (suspendSaving) return;
  const attacksEl = document.getElementById('mobAttacksInput');
  const bonusEl = document.getElementById('mobBonusInput');
  const acEl = document.getElementById('mobACInput');
  const dmgEl = document.getElementById('mobDmgInput');
  const advEl = document.getElementById('mobAdvCheck');
  const disEl = document.getElementById('mobDisCheck');

  const mob = {
    attacks: attacksEl ? attacksEl.value : '',
    bonus: bonusEl ? bonusEl.value : '',
    ac: acEl ? acEl.value : '',
    dmg: dmgEl ? dmgEl.value : '',
    adv: advEl ? advEl.checked : false,
    dis: disEl ? disEl.checked : false
  };

  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ combatants, round, mob, time: timeState, date: dateState, players: playerProfiles, balance: balanceState })
  );
  syncTimers(); // the clock may have changed
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      combatants = data.combatants || [];
      combatants.forEach(normalizeHpFields);
      round = typeof data.round === 'number' ? data.round : 1;
      savedMobState = data.mob || null;
      playerProfiles = data.players && typeof data.players === 'object' ? data.players : {};
      balanceState = readBalanceState(data.balance);
      if (data.time) {
        timeState = {
          startTime: typeof data.time.startTime === 'string' ? data.time.startTime : '8:00 AM',
          durHours: typeof data.time.durHours === 'number' ? data.time.durHours : 0,
          durMinutes: typeof data.time.durMinutes === 'number' ? data.time.durMinutes : 0
        };
      }
      if (data.date) {
        dateState = {
          year: typeof data.date.year === 'number' ? data.date.year : 1,
          month: typeof data.date.month === 'number' ? data.date.month : 1,
          day: typeof data.date.day === 'number' ? data.date.day : 1
        };
      }
    }
  } catch (err) {
    console.warn('Could not load saved initiative data:', err);
  }
}

// ---- HELPERS ----

// "extra" is only given for monsters added from a stat block:
// { statBlockId, ac, hp }. Anyone else (a player) gets whatever AC and HP
// were remembered for that name.
function makeCombatant(name, initiative, extra) {
  idCounter += 1;
  const combatant = {
    id: 'c-' + Date.now() + '-' + idCounter,
    name: name,
    initiative: initiative,
    isHidden: false,
    ac: null,
    hp: null,
    maxHp: null
  };
  if (extra && extra.statBlockId) {
    combatant.statBlockId = extra.statBlockId;
    combatant.ac = typeof extra.ac === 'number' ? extra.ac : null;
    combatant.hp = typeof extra.hp === 'number' ? extra.hp : null;
    combatant.maxHp = combatant.hp;
  } else {
    const profile = playerProfiles[String(name).trim().toLowerCase()];
    if (profile) {
      if (typeof profile.ac === 'number') combatant.ac = profile.ac;
      // A remembered player starts at full health: the remembered max HP (or, in data saved by an
      // older version, the remembered HP number).
      if (typeof profile.maxHp === 'number') {
        combatant.maxHp = profile.maxHp;
        combatant.hp = profile.maxHp;
      } else if (typeof profile.hp === 'number') {
        combatant.maxHp = profile.hp;
        combatant.hp = profile.hp;
      }
    }
  }
  return combatant;
}

// Data saved by an older version only has one HP number. That number becomes both the current and the
// max HP, so the two HP fields are always consistent.
function normalizeHpFields(c) {
  if (!c || typeof c !== 'object') return;
  if (typeof c.hp !== 'number') c.hp = null;
  if (typeof c.maxHp !== 'number') c.maxHp = c.hp;
}

// Returns the list sorted highest initiative first. When two combatants
// tie, they keep whatever relative order they already have — which is
// exactly what the tie-arrows below let you change.
function sortedCombatants() {
  return [...combatants].sort((a, b) => b.initiative - a.initiative);
}

// Makes text safe to drop into HTML (including inside quoted attributes
// like value="..."), so names with special characters can't break the page.
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ---- RENDERING ----

function render() {
  // If a selected combatant was removed, drop it from the selection too.
  selectedIds = new Set([...selectedIds].filter((id) => combatants.some((c) => c.id === id)));
  if (selectedIds.size === 0) swapMode = false;

  const list = document.getElementById('trackerList');
  const sorted = sortedCombatants();

  list.innerHTML = '';

  sorted.forEach((c, i) => {
    const showUp = i > 0 && sorted[i - 1].initiative === c.initiative;
    const showDown = i < sorted.length - 1 && sorted[i + 1].initiative === c.initiative;

    const li = document.createElement('li');
    li.className = 'tracker-row' + (selectedIds.has(c.id) ? ' selected' + (swapMode ? ' swapping' : '') : '') + (c.isHidden ? ' row-hidden' : '') + (combatantHasStatBlock(c) ? ' monster' : '') + (isAlly(c) ? ' ally' : '');
    li.dataset.id = c.id;
    li.innerHTML = `
      <input class="row-ini" type="number" value="${escapeHtml(c.initiative)}" data-id="${c.id}" />
      <div class="name-cell"><input class="row-name" type="text" value="${escapeHtml(c.name)}" data-id="${c.id}" /></div>
      <input class="row-stat row-ac" type="number" value="${statFieldValue(c.ac)}" data-id="${c.id}" data-field="ac" placeholder="AC" aria-label="AC" />
      <div class="hp-cell">
        <button type="button" class="row-hp-btn" data-id="${c.id}" title="Click to apply damage or healing" aria-label="Current HP of ${escapeHtml(c.name)}: click to apply damage or healing">${typeof c.hp === 'number' ? c.hp : '&ndash;'}</button>
        <span class="hp-slash">/</span>
        <input class="row-stat row-maxhp" type="number" value="${statFieldValue(c.maxHp)}" data-id="${c.id}" data-field="maxHp" placeholder="Max" aria-label="Max HP" />
      </div>
      <div class="tie-arrows">
        ${showUp ? `<button class="tie-btn tie-up" data-id="${c.id}" aria-label="Move up">▲</button>` : ''}
        ${showDown ? `<button class="tie-btn tie-down" data-id="${c.id}" aria-label="Move down">▼</button>` : ''}
      </div>
      <div class="row-icons">
        <button class="visibility-btn" data-id="${c.id}" aria-label="${c.isHidden ? 'Show' : 'Hide'} ${escapeHtml(c.name)}">
          ${c.isHidden ? CLOSED_EYE_SVG : OPEN_EYE_SVG}
        </button>
        <button class="note-btn" type="button" data-id="${c.id}">${NOTE_SVG}</button>
      </div>
      <button class="remove-btn" aria-label="Remove ${escapeHtml(c.name)}" data-id="${c.id}">×</button>
    `;
    syncRowNote(li, c);
    list.appendChild(li);
  });

  document.getElementById('swapBtn').classList.toggle('hidden', selectedIds.size !== 1);

  const trackerHead = document.getElementById('trackerHead');
  if (trackerHead) trackerHead.classList.toggle('hidden', sorted.length === 0);
  renderCombatStatBlocks();

  save();
  updateScrollNav();
}

// ---- NOTES IN THE TURN ORDER ----
// A combatant's note is one line under its name. It is kept in combatant.note, so it is saved with the page,
// with Undo and with saved encounters. combatant.noteHidden is true while the note button has hidden it.

// Shows or removes the note line of one row and updates its note button, without rebuilding the row.
// "editing" shows an empty line, ready to type in.
function syncRowNote(row, c, editing) {
  const note = c.note || '';
  const button = row.querySelector('.note-btn');
  button.classList.toggle('has-note', note !== '');
  button.classList.toggle('note-off', note !== '' && !!c.noteHidden);
  const label = note === '' ? 'Add a note' : c.noteHidden ? 'Show note' : 'Hide note';
  button.title = label;
  button.setAttribute('aria-label', label + ': ' + c.name);

  let field = row.querySelector('.row-note');
  if (!editing && (note === '' || c.noteHidden)) {
    if (field) field.remove();
    return;
  }
  if (!field) {
    field = document.createElement('input');
    field.type = 'text';
    field.className = 'row-note';
    field.dataset.id = c.id;
    field.placeholder = 'Note';
    field.autocomplete = 'off';
    row.appendChild(field);
  }
  field.value = note;
  field.title = note;
  field.setAttribute('aria-label', 'Note: ' + c.name);
}

// The note button: hides or shows the note. Without a note, it opens an empty line to type one in.
function handleNoteButton(button) {
  const row = button.closest('.tracker-row');
  const openField = row.querySelector('.row-note');
  if (openField && openField === document.activeElement) {
    const hadText = openField.value.trim() !== '';
    openField.blur(); // saves what was typed (an empty line closes)
    if (!hadText) return;
  }
  const combatant = combatants.find((c) => c.id === button.dataset.id);
  if (!combatant) return;
  if (!combatant.note) {
    syncRowNote(row, combatant, true);
    row.querySelector('.row-note').focus();
    return;
  }
  combatant.noteHidden = !combatant.noteHidden;
  syncRowNote(row, combatant);
  save();
  updateScrollNav();
}

function commitNoteEdit(field) {
  const combatant = combatants.find((c) => c.id === field.dataset.id);
  const row = field.closest('.tracker-row');
  if (!combatant || !row) return;
  const note = field.value.trim();
  if (note !== (combatant.note || '')) {
    pushUndoSnapshot();
    combatant.note = note;
    combatant.noteHidden = false;
    save();
  }
  syncRowNote(row, combatant);
  updateScrollNav();
}

// Updates which turn-order rows are colored as monsters (a monster = a combatant with a connected stat block)
// without rebuilding the rows. Used when the imported stat blocks finish loading or are deleted.
function refreshMonsterRows() {
  document.querySelectorAll('#trackerList .tracker-row').forEach((row) => {
    const combatant = combatants.find((c) => c.id === row.dataset.id);
    row.classList.toggle('monster', combatantHasStatBlock(combatant));
    row.classList.toggle('ally', isAlly(combatant));
  });
}

function renderRound() {
  document.getElementById('roundNumber').textContent = round;
}

// ---- ACTIONS ----

async function confirmRemove(id) {
  const combatant = combatants.find((c) => c.id === id);
  if (!combatant) return;

  const choice = await showModal(
    'Remove ' + combatant.name + '?',
    [
      { label: 'Remove', value: 'remove', className: 'btn-danger' },
      { label: 'Cancel', value: 'cancel', className: 'btn-secondary' }
    ]
  );

  if (choice === 'remove') {
    pushUndoSnapshot();
    combatants = combatants.filter((c) => c.id !== id);
    render();
  }
}

function toggleVisibility(id) {
  const combatant = combatants.find((c) => c.id === id);
  if (!combatant) return;
  pushUndoSnapshot();
  combatant.isHidden = !combatant.isHidden;
  render();
}

// Clears the entire initiative list, after confirmation.
async function clearAll() {
  const confirmed = await confirmAction('Clear the entire initiative list?');
  if (!confirmed) return;
  pushUndoSnapshot();
  combatants = [];
  selectedIds = new Set();
  swapMode = false;
  document.getElementById('dumpInput').value = '';
  render();
}

function incrementRound() {
  round += 1;
  renderRound();
  save();
}

function decrementRound() {
  round = Math.max(1, round - 1);
  renderRound();
  save();
}

// Resets the round counter back to 1, after confirmation.
async function resetRound() {
  const confirmed = await confirmAction('Reset the round counter back to 1?');
  if (!confirmed) return;
  round = 1;
  renderRound();
  save();
}

// Builds the "[initiative] - Name" copy text. Initiative numbers are
// right-aligned by padding shorter ones with leading spaces (before
// the bracket, not inside it), so every "[" lines up regardless of
// how many digits each combatant's initiative has.
function buildCopyText(list) {
  const numberStrings = list.map((c) => String(c.initiative));
  const maxLen = numberStrings.reduce((max, s) => Math.max(max, s.length), 0);

  return list
    .map((c, i) => {
      const numStr = numberStrings[i];
      const padding = ' '.repeat(maxLen - numStr.length);
      return `${padding}[${numStr}] - ${c.name}`;
    })
    .join('\n');
}

function copyList() {
  const sorted = sortedCombatants().filter((c) => !c.isHidden);
  if (sorted.length === 0) {
    showToast('Nothing to copy yet');
    return;
  }
  const text = buildCopyText(sorted);

  if (!navigator.clipboard || !navigator.clipboard.writeText) {
    showToast('Could not copy — try selecting the text manually');
    return;
  }

  navigator.clipboard
    .writeText(text)
    .then(() => showToast('List copied to clipboard'))
    .catch(() => showToast('Could not copy — try selecting the text manually'));
}

// Clicking a row (anywhere except the editable name/initiative fields, the tie-arrows, the eye button, or the
// remove button) selects it; only one combatant can be selected at a time, and clicking the selected one
// unselects it. After the Swap button was pressed (swap mode), clicking another combatant swaps the initiative
// of the two, and clicking the selected combatant cancels the swap.
function toggleSelect(id) {
  if (swapMode) {
    const sourceId = selectedIds.values().next().value;
    if (id === sourceId) {
      swapMode = false;
      render();
      return;
    }
    swapInitiative(sourceId, id);
    return;
  }
  selectedIds = selectedIds.has(id) ? new Set() : new Set([id]);
  render();
}

// "Next combatant" button: selects the next combatant in the turn order.
// Nothing selected -> the combatant at the top of the list. One selected ->
// the one below it. Two selected -> the lower of the two counts as the
// current combatant, and both are unselected. Pressing it while the combatant
// at the very bottom is the current one goes back to the top of the list and
// adds one to the round counter.
function selectNextCombatant() {
  selectNextInTurnOrder(() => true, 'There are no combatants yet');
}

// "Next monster" button: works exactly like "Next combatant", but skips every
// combatant without a connected stat block. Going past the bottom of the list
// to reach the next monster also adds one to the round counter.
function selectNextMonster() {
  selectNextInTurnOrder(combatantHasStatBlock, 'There are no monsters in the turn order');
}

// Shared by both buttons: selects the next combatant for which isCandidate is true.
function selectNextInTurnOrder(isCandidate, emptyMessage) {
  const sorted = sortedCombatants();
  if (!sorted.some(isCandidate)) {
    showToast(emptyMessage);
    return;
  }
  swapMode = false; // pressing it cancels a swap

  let currentIndex = -1;
  sorted.forEach((c, i) => {
    if (selectedIds.has(c.id)) currentIndex = i; // the lowest selected one
  });

  let nextIndex = sorted.findIndex((c, i) => i > currentIndex && isCandidate(c));
  let wrapped = false;
  if (nextIndex === -1) {
    nextIndex = sorted.findIndex(isCandidate);
    wrapped = true;
  }

  selectedIds = new Set([sorted[nextIndex].id]);
  resetReactionBoxes(sorted[nextIndex]);
  if (wrapped) incrementRound();
  render();
}

// The Swap button: with a combatant selected, turns swap mode on (the selected combatant gets a blue outline);
// pressing it again turns swap mode off.
function swapSelected() {
  if (selectedIds.size !== 1) return;
  swapMode = !swapMode;
  render();
}

// Swaps the initiative of two combatants. Nobody stays selected afterwards.
function swapInitiative(idA, idB) {
  const first = combatants.find((c) => c.id === idA);
  const second = combatants.find((c) => c.id === idB);
  swapMode = false;
  if (!first || !second) {
    render();
    return;
  }

  pushUndoSnapshot();
  const temp = first.initiative;
  first.initiative = second.initiative;
  second.initiative = temp;

  selectedIds = new Set();
  render();
  showToast('Initiative swapped');
}

// Swaps two combatants' positions in the underlying list, WITHOUT
// touching their initiative values. Since ties keep their relative
// order when sorted, this is what actually moves a tied combatant
// up or down past another tied combatant.
function swapArrayPositions(idA, idB) {
  const indexA = combatants.findIndex((c) => c.id === idA);
  const indexB = combatants.findIndex((c) => c.id === idB);
  if (indexA === -1 || indexB === -1) return;
  const temp = combatants[indexA];
  combatants[indexA] = combatants[indexB];
  combatants[indexB] = temp;
}

function moveTieUp(id) {
  const sorted = sortedCombatants();
  const idx = sorted.findIndex((c) => c.id === id);
  if (idx <= 0) return;
  const neighbor = sorted[idx - 1];
  if (neighbor.initiative !== sorted[idx].initiative) return;
  pushUndoSnapshot();
  swapArrayPositions(id, neighbor.id);
  render();
}

function moveTieDown(id) {
  const sorted = sortedCombatants();
  const idx = sorted.findIndex((c) => c.id === id);
  if (idx === -1 || idx >= sorted.length - 1) return;
  const neighbor = sorted[idx + 1];
  if (neighbor.initiative !== sorted[idx].initiative) return;
  pushUndoSnapshot();
  swapArrayPositions(id, neighbor.id);
  render();
}

// Called when you click away from (or press Enter in) a name field.
// If the new name matches another combatant already in the list, the
// rename still goes through right away (duplicate names aren't
// blocked) but a pop-up then asks whether to keep the new name or go
// back to what it was called before.
async function commitNameEdit(input) {
  const combatant = combatants.find((c) => c.id === input.dataset.id);
  if (!combatant) return;

  const originalName = combatant.name;
  const newName = input.value.trim();
  if (newName === originalName) {
    input.value = originalName; // nothing changed: leave the list alone so Tab keeps working
    return;
  }
  if (!newName) {
    render();
    return;
  }

  pushUndoSnapshot();
  combatant.name = newName;
  const duplicate = combatants.find(
    (c) => c.id !== combatant.id && c.name.toLowerCase() === newName.toLowerCase()
  );

  render();

  if (duplicate) {
    const choice = await showModal(
      '"' + newName + '" is already the name of another combatant (' + duplicate.name + '). Keep the new name, or go back to "' + originalName + '"?',
      [
        { label: 'Keep "' + newName + '"', value: 'keep', className: 'btn-primary' },
        { label: 'Go back to "' + originalName + '"', value: 'revert', className: 'btn-secondary' }
      ]
    );

    if (choice === 'revert') {
      combatant.name = originalName;
      render();
    }
  }
}

// Called when you click away from (or press Enter in) an initiative field.
function commitIniEdit(input) {
  const combatant = combatants.find((c) => c.id === input.dataset.id);
  if (!combatant) return;
  const newIni = parseFloat(input.value);
  if (!isNaN(newIni) && newIni === combatant.initiative) {
    input.value = newIni; // nothing changed: leave the list alone so Tab keeps working
    return;
  }
  if (!isNaN(newIni) && newIni !== combatant.initiative) {
    pushUndoSnapshot();
    combatant.initiative = newIni;
  }
  render();
}

// ---- TOAST (the little confirmation message at the bottom) ----

let toastTimeout;
function showToast(message, duration) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.add('hidden'), duration || 2400);
}

// ---- MODAL (pop-up questions) ----
// Shows a message with one or more buttons and waits for a click.
// "buttons" looks like: [{ label: 'Advantage', value: 18 }, ...]
// Returns a Promise that resolves with whichever button's value was clicked.

function showModal(message, buttons) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('modalOverlay');
    const messageEl = document.getElementById('modalMessage');
    const buttonsEl = document.getElementById('modalButtons');

    messageEl.textContent = message;
    buttonsEl.innerHTML = '';

    buttons.forEach((buttonInfo) => {
      const btn = document.createElement('button');
      btn.textContent = buttonInfo.label;
      btn.className = buttonInfo.className || 'btn-secondary';
      btn.addEventListener('click', () => {
        overlay.classList.add('hidden');
        resolve(buttonInfo.value);
      });
      buttonsEl.appendChild(btn);
    });

    overlay.classList.remove('hidden');
  });
}

// Generic yes/no confirmation popup, used by every Clear/Reset button
// on the page. Returns true if the user confirmed, false if they
// cancelled (or clicked away).
function confirmAction(message, confirmLabel) {
  return showModal(message, [
    { label: confirmLabel || 'Confirm', value: 'confirm', className: 'btn-danger' },
    { label: 'Cancel', value: 'cancel', className: 'btn-secondary' }
  ]).then((choice) => choice === 'confirm');
}

// Adds a new combatant — unless that name is already in the list.
// If it's already there with the SAME initiative, nothing needs to
// happen (no pop-up). If it's there with a DIFFERENT initiative, it
// asks whether to replace it. Returns true if something was added or
// replaced (or already correct), false if the replace was cancelled
// (in which case the caller should NOT clear whatever the user typed).
async function addOrReplaceCombatant(name, initiative) {
  const existing = combatants.find((c) => c.name.toLowerCase() === name.toLowerCase());

  if (!existing) {
    pushUndoSnapshot();
    combatants.push(makeCombatant(name, initiative));
    return true;
  }

  if (existing.initiative === initiative) {
    return true;
  }

  const choice = await showModal(
    name + ' is already in the list (currently ' + existing.initiative + '). Replace their initiative with ' + initiative + '?',
    [
      { label: 'Replace', value: 'replace', className: 'btn-primary' },
      { label: 'Cancel', value: 'cancel', className: 'btn-secondary' }
    ]
  );

  if (choice === 'replace') {
    pushUndoSnapshot();
    existing.initiative = initiative;
    return true;
  }
  return false;
}

// ---- PARSING PASTED TEXT ----
// This is the part that reads whatever you paste into the box and
// turns it into a list of { name, initiative } pairs.
//
// Exactly TWO formats are accepted:
//
//   A) A block copied straight from D&D Beyond's game log. Instead of
//      trying to recognise the whole shape of a log entry (which
//      changes depending on exactly how you copy it — with or without
//      a date, with or without bullet markers, with or without a
//      duplicated name line), this just scans line by line for the
//      one thing that never changes: a line containing the words
//      "Initiative: roll". Whenever it finds one, it grabs the
//      nearest usable line ABOVE it as the name, and the nearest
//      plain number BELOW it as the roll — skipping over blank lines,
//      stray bullet markers, and duplicate name lines along the way.
//      Nothing else about the surrounding text (dates, timestamps,
//      "*" bullets) matters at all.
//
//   B) This app's own "Copy list" output format, pasted back in:
//      "[22] - Zurl" (optionally with leading padding spaces before
//      the bracket, exactly like what Copy list produces). This is
//      matched with a strict pattern — it must have the actual
//      brackets and the " - " separator — so it can never be confused
//      with unrelated text like a timestamp ("37 mins ago").
//
// Any other line in the pasted block (chat messages, other kinds of
// rolls, timestamps, etc.) is simply ignored.

// Cleans a raw name: strips emoji/symbols and any leading junk (bullet
// markers like "* ", "- ", "• ", etc.), then keeps only the first word
// — so "Gronja Stavbärare" becomes "Gronja".
function cleanName(rawName) {
  let cleaned = String(rawName).replace(/[\u{1F000}-\u{1FFFF}\u{2190}-\u{2BFF}\uFE0F]/gu, '');
  cleaned = cleaned.trim();
  const match = cleaned.match(/[A-Za-zÀ-ÖØ-öø-ÿ0-9'’-]+/);
  return match ? match[0] : cleaned;
}

// A line that is ONLY a plain number, e.g. the roll result "15" sitting
// on its own line in a D&D Beyond log entry.
const PURE_NUMBER_LINE = /^-?\d+(?:\.\d+)?$/;
// A line that mentions an initiative roll, in any of D&D Beyond's
// phrasings ("Initiative: roll", "Initiative Roll", etc.).
const INITIATIVE_LINE = /initiative\s*:?\s*roll/i;
// This app's own "Copy list" output format, pasted back in:
// "[22] - Zurl". Requires the literal brackets and the " - "
// separator (spacing around the dash is flexible), so it can never
// accidentally match unrelated text — unlike a loose "number, then a
// word" pattern, which is exactly what caused this format to be
// removed once already (it was matching timestamps like "37 mins
// ago" pasted from the D&D Beyond log).
const BRACKET_LINE_PATTERN = /^\[(-?\d+(?:\.\d+)?)\]\s*-\s*(.+)$/;

// Pulls { name, initiative } out of a single "[22] - Zurl" line.
function parseBracketLine(line) {
  const match = BRACKET_LINE_PATTERN.exec(line);
  if (!match) return null;
  const initiative = parseFloat(match[1]);
  const name = cleanName(match[2]);
  if (!name) return null;
  return { name: name, initiative: initiative };
}

// How many lines below an "Initiative: roll" line the parser will look
// for that roll's total. The search ALSO stops at the next "Initiative:
// roll" line, so one roll can never pick up a number that belongs to
// the next person's roll. (This used to be a fixed 3 lines, which was
// too short whenever a roll's entry had extra lines in it — for example
// an advantage/disadvantage roll — and the roll was then dropped
// without any message.)
const MAX_ROLL_LINES_AHEAD = 12;

// Reads the whole pasted block. Returns { entries, skipped }:
//   entries - the list of { name, initiative } that could be read
//   skipped - one name per "Initiative: roll" line that was found but
//             could not be read (no name above it, or no total below
//             it), so the caller can tell you instead of silently
//             ignoring it.
function parseDump(text) {
  const rawLines = text.split('\n').map((l) => l.trim());
  // Drop blank lines and lines that are nothing but a lone bullet
  // marker (D&D Beyond sometimes pastes these as their own line).
  const lines = rawLines.filter((l) => l !== '' && !/^[*\-•]$/.test(l));

  const entries = [];
  const skipped = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (INITIATIVE_LINE.test(line)) {
      // Look up to 3 lines back for the nearest usable name line.
      let name = '';
      for (let back = i - 1; back >= 0 && back >= i - 3; back--) {
        const candidate = lines[back];
        if (INITIATIVE_LINE.test(candidate) || PURE_NUMBER_LINE.test(candidate)) continue;
        const cleaned = cleanName(candidate);
        if (cleaned) {
          name = cleaned;
          break;
        }
      }

      // This roll's own lines end where the next "Initiative: roll"
      // line begins (or at the end of the pasted text).
      let blockEnd = lines.length;
      for (let next = i + 1; next < lines.length; next++) {
        if (INITIATIVE_LINE.test(lines[next])) {
          blockEnd = next;
          break;
        }
      }
      const searchEnd = Math.min(blockEnd, i + MAX_ROLL_LINES_AHEAD + 1);

      // Look ahead (within this roll's own lines) for the roll result.
      let initiative = null;
      let numberLineIndex = -1;
      for (let fwd = i + 1; fwd < searchEnd; fwd++) {
        if (PURE_NUMBER_LINE.test(lines[fwd])) {
          initiative = parseFloat(lines[fwd]);
          numberLineIndex = fwd;
          break;
        }
      }

      if (name && initiative !== null) {
        entries.push({ name: name, initiative: initiative });
      } else {
        skipped.push(name || '(no name found)');
      }

      i = numberLineIndex !== -1 ? numberLineIndex + 1 : i + 1;
      continue;
    }

    if (BRACKET_LINE_PATTERN.test(line)) {
      const parsed = parseBracketLine(line);
      if (parsed) entries.push(parsed);
    }

    i += 1;
  }

  return { entries: entries, skipped: skipped };
}

// Groups entries by name (case-insensitively, so "Aragorn" and
// "aragorn" pasted on different lines count as the same person), while
// remembering the exact spelling first seen for display purposes.
// { "aragorn": { displayName: "Aragorn", values: [22] }, ... }
function groupEntriesByName(entries) {
  const groups = {};
  entries.forEach((entry) => {
    const key = entry.name.toLowerCase();
    if (!groups[key]) {
      groups[key] = { displayName: entry.name, values: [] };
    }
    groups[key].values.push(entry.initiative);
  });
  return groups;
}

// Walks through every parsed name and decides what to do:
//   - 1 roll               -> use it directly
//   - 2 rolls, same value  -> use it, no pop-up needed
//   - 2 rolls, different   -> ask Advantage / Disadvantage
//   - 3+ rolls             -> show an error pop-up, skip that name
// Whatever value is settled on then goes through addOrReplaceCombatant,
// which handles the "already in the list" pop-up if needed.
async function processParsedEntries(entries) {
  const groups = groupEntriesByName(entries);
  const keys = Object.keys(groups);
  let addedCount = 0;

  for (const key of keys) {
    const displayName = groups[key].displayName;
    const values = groups[key].values;
    let finalValue;

    if (values.length === 1) {
      finalValue = values[0];
    } else if (values.length === 2) {
      if (values[0] === values[1]) {
        finalValue = values[0];
      } else {
        const high = Math.max(values[0], values[1]);
        const low = Math.min(values[0], values[1]);
        finalValue = await showModal(
          displayName + ' rolled initiative twice: ' + high + ' and ' + low + '. Did they roll with advantage or disadvantage?',
          [
            { label: 'Advantage (use ' + high + ')', value: high, className: 'btn-primary' },
            { label: 'Disadvantage (use ' + low + ')', value: low, className: 'btn-secondary' }
          ]
        );
      }
    } else {
      await showModal(
        displayName + ' has ' + values.length + ' initiative rolls pasted in, so it is not clear which one to use. ' +
        displayName + ' was not added — please add them manually above with the correct number.',
        [{ label: 'OK', value: 'ok', className: 'btn-primary' }]
      );
      continue;
    }

    const wasAdded = await addOrReplaceCombatant(displayName, finalValue);
    if (wasAdded) addedCount += 1;
    render();
  }

  return addedCount;
}

// ---- D&D BEYOND GAME LOG: "ADD INITIATIVE FROM CAMPAIGN" ----
// The "Add Initiative from Campaign" button asks the userscript "DM Screen - D&D Beyond Initiative Bridge"
// (ddb-initiative-bridge.user.js, installed in Violentmonkey) for the initiative rolls in the Game Log of the
// D&D Beyond campaign page that is open in another window. The script answers with every initiative roll it can
// see in that Game Log: { name, total, time }. Only the rolls of the last DDB_RECENT_MINUTES minutes are kept, and
// they go through the same pop-ups as a pasted list (see processParsedEntries).

const DDB_RECENT_MINUTES = 5;
const DDB_BRIDGE_CHANNEL = 'dm-screen-ddb-bridge';
const DDB_ACK_TIMEOUT_MS = 2000;     // the script must say "received" within this time, or it is not installed
const DDB_ANSWER_TIMEOUT_MS = 9000;  // the whole round trip must be done within this time
let ddbImportInProgress = false;

// Sends the request to the userscript and waits for its answer. Resolves with { status, entryCount, rolls, message }.
// status is 'ok', 'log-closed', 'read-error', 'no-answer' (no campaign page answered) or 'no-script' (the script
// is not running on this page).
function requestCampaignGameLog() {
  return new Promise((resolve) => {
    const id = 'req-' + Date.now() + '-' + Math.floor(Math.random() * 1000000);
    let acknowledged = false;
    let finished = false;
    let ackTimer = null;
    let answerTimer = null;

    const finish = (answer) => {
      if (finished) return;
      finished = true;
      window.removeEventListener('message', onMessage);
      clearTimeout(ackTimer);
      clearTimeout(answerTimer);
      resolve(answer);
    };

    const onMessage = (event) => {
      if (typeof event.data !== 'string') return;
      let message;
      try {
        message = JSON.parse(event.data);
      } catch (err) {
        return;
      }
      if (!message || message.channel !== DDB_BRIDGE_CHANNEL || message.id !== id) return;
      if (message.type === 'ack') acknowledged = true;
      else if (message.type === 'result') finish(message);
    };

    window.addEventListener('message', onMessage);
    ackTimer = setTimeout(() => {
      if (!acknowledged) finish({ status: 'no-script', entryCount: 0, rolls: [], message: '' });
    }, DDB_ACK_TIMEOUT_MS);
    answerTimer = setTimeout(() => {
      finish({ status: 'no-answer', entryCount: 0, rolls: [], message: '' });
    }, DDB_ANSWER_TIMEOUT_MS);
    window.postMessage(JSON.stringify({ channel: DDB_BRIDGE_CHANNEL, type: 'request', id: id }), '*');
  });
}

async function addInitiativeFromCampaign() {
  if (ddbImportInProgress) return;
  ddbImportInProgress = true;

  const button = document.getElementById('ddbImportBtn');
  const originalLabel = button ? button.textContent : '';
  if (button) {
    button.disabled = true;
    button.textContent = 'Reading the Game Log...';
  }
  const okButton = [{ label: 'OK', value: 'ok', className: 'btn-primary' }];

  try {
    const answer = await requestCampaignGameLog();

    if (answer.status === 'no-script') {
      await showModal(
        'The D&D Beyond script did not answer. Check that Violentmonkey is switched on and that the script "DM Screen - D&D Beyond Initiative Bridge" is installed and enabled, then reload this page and try again.',
        okButton
      );
      return;
    }
    if (answer.status === 'no-answer') {
      await showModal(
        'No D&D Beyond campaign page answered. Open your campaign page in a normal Firefox window, reload it once, open the Game Log there, and try again.',
        okButton
      );
      return;
    }
    if (answer.status === 'log-closed') {
      await showModal(
        'The campaign page is open, but its Game Log is not. Click the Game Log button on the campaign page, click the padlock to keep it open, and try again.',
        okButton
      );
      return;
    }
    if (answer.status !== 'ok') {
      await showModal(
        'The script could not read the Game Log' + (answer.message ? ': ' + answer.message : '.'),
        okButton
      );
      return;
    }
    if (answer.entryCount === 0) {
      await showModal('The Game Log is open, but no messages could be read from it.', okButton);
      return;
    }

    const rolls = Array.isArray(answer.rolls) ? answer.rolls : [];
    const cutoff = Date.now() - DDB_RECENT_MINUTES * 60 * 1000;
    const recent = rolls
      .filter((roll) => roll && typeof roll.time === 'number' && roll.time >= cutoff)
      .sort((a, b) => a.time - b.time);

    const entries = [];
    const unreadable = [];
    recent.forEach((roll) => {
      const name = cleanName(roll.name);
      if (!name || typeof roll.total !== 'number' || isNaN(roll.total)) {
        unreadable.push(String(roll.name || '(no name)'));
      } else {
        entries.push({ name: name, initiative: roll.total });
      }
    });

    if (entries.length === 0 && unreadable.length === 0) {
      showToast('No initiative rolls from the last ' + DDB_RECENT_MINUTES + ' minutes found in the Game Log', 5000);
      return;
    }

    if (button) button.textContent = 'Adding combatants...';
    const addedCount = entries.length > 0 ? await processParsedEntries(entries) : 0;

    if (unreadable.length > 0) {
      await showModal(
        'These initiative rolls were found in the Game Log but could not be read, so they were not added: ' +
        unreadable.join(', ') + '. Please add them manually above.',
        okButton
      );
    }

    if (addedCount > 0) {
      showToast(addedCount + (addedCount === 1 ? ' combatant added' : ' combatants added') + ' from the Game Log');
    } else {
      showToast('No combatants were added');
    }
  } finally {
    ddbImportInProgress = false;
    if (button) {
      button.disabled = false;
      button.textContent = originalLabel;
    }
  }
}

// ---- TIME TRACKER ----
// Three header fields: a typed "Starting time", an up/down "Duration
// adventured" (hours + minutes), and a read-only "Current time" that's
// always just startTime + duration, recalculated on every change.

// Turns a typed time string into minutes-since-midnight (0-1439), or
// null if it can't be understood. Accepts 12-hour ("8:00 AM", "8 PM")
// and 24-hour ("20:00", "8:00") formats.
function parseTimeToMinutes(str) {
  if (!str) return null;
  const match = str.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*([AaPp][Mm])?$/);
  if (!match) return null;

  let hours = parseInt(match[1], 10);
  const minutes = match[2] ? parseInt(match[2], 10) : 0;
  const meridiem = match[3] ? match[3].toUpperCase() : null;

  if (isNaN(hours) || isNaN(minutes) || minutes < 0 || minutes > 59) return null;

  if (meridiem) {
    if (hours < 1 || hours > 12) return null;
    if (meridiem === 'AM') hours = hours === 12 ? 0 : hours;
    else hours = hours === 12 ? 12 : hours + 12;
  } else if (hours < 0 || hours > 23) {
    return null;
  }

  return hours * 60 + minutes;
}

// Turns minutes-since-midnight back into a "h:mm AM/PM" display string,
// wrapping anything outside 0-1439 back around a 24-hour clock.
function formatMinutesToTimeString(totalMinutes) {
  const wrapped = ((totalMinutes % 1440) + 1440) % 1440;
  const hours24 = Math.floor(wrapped / 60);
  const minutes = wrapped % 60;
  const meridiem = hours24 >= 12 ? 'PM' : 'AM';
  let displayHours = hours24 % 12;
  if (displayHours === 0) displayHours = 12;
  return displayHours + ':' + String(minutes).padStart(2, '0') + ' ' + meridiem;
}

// Keeps duration sane after any manual edit or +/- click: rolls extra
// minutes over into hours (and back), and never lets the total drop
// below zero.
function normalizeDuration() {
  let total = timeState.durHours * 60 + timeState.durMinutes;
  if (isNaN(total) || total < 0) total = Math.max(0, total || 0);
  timeState.durHours = Math.floor(total / 60);
  timeState.durMinutes = total % 60;
}

// Recomputes and displays "Current time" from startTime + duration.
// If the typed starting time couldn't be parsed, falls back to
// midnight rather than leaving the field blank.
function updateCurrentTimeDisplay() {
  const startMinutes = parseTimeToMinutes(timeState.startTime);
  const base = startMinutes === null ? 0 : startMinutes;
  const total = base + timeState.durHours * 60 + timeState.durMinutes;
  document.getElementById('currentTimeInput').value = formatMinutesToTimeString(total);
}

// Pushes the current timeState out to all three fields on screen.
function renderTimeControls() {
  document.getElementById('startTimeInput').value = timeState.startTime;
  document.getElementById('durHoursInput').value = timeState.durHours;
  document.getElementById('durMinutesInput').value = timeState.durMinutes;
  updateCurrentTimeDisplay();
}

// How many whole days the Current time is past the Starting time's own
// day: 0 = still the same day, 1 = past midnight, 2 = past the next
// midnight, and so on. Only the DIFFERENCE between two of these values
// matters (see followClockWithDate below).
function currentDayOffset() {
  const startMinutes = parseTimeToMinutes(timeState.startTime);
  const base = startMinutes === null ? 0 : startMinutes;
  return Math.floor((base + timeState.durHours * 60 + timeState.durMinutes) / 1440);
}

// Called after Duration adventured has been changed. Moves the Date
// tracker forward (or back, if the duration was reduced again) by
// however many midnights the Current time has passed since
// "offsetBefore" (a value taken from currentDayOffset() BEFORE the
// change was made). Does nothing if no midnight was crossed.
function followClockWithDate(offsetBefore) {
  const change = currentDayOffset() - offsetBefore;
  if (change !== 0) {
    incrementDateDay(change);
    renderDateControls();
  }
}

// Called when the Starting time field loses focus or Enter is pressed.
// Invalid input is rejected (with a toast) and reverted to the last
// good value instead of silently breaking the current-time math.
function commitStartTimeInput(input) {
  const parsed = parseTimeToMinutes(input.value);
  if (parsed === null) {
    showToast('Enter a valid time, like 8:00 AM or 20:00');
    input.value = timeState.startTime;
    return;
  }
  timeState.startTime = formatMinutesToTimeString(parsed);
  input.value = timeState.startTime;
  updateCurrentTimeDisplay();
  save();
}

// Called when the Current time field loses focus or Enter is pressed.
// Current time is normally just a read-out of startTime + duration, but
// typing directly into it works the math backwards instead: it keeps
// Starting time fixed and recalculates Duration adventured to match
// whatever time was typed in. If the typed time is earlier in the day
// than the starting time, it's treated as having wrapped past midnight
// into the next day (e.g. starting at 10:00 PM, typing 2:00 AM gives a
// 4-hour duration instead of a negative one).
function commitCurrentTimeInput(input) {
  const parsed = parseTimeToMinutes(input.value);
  if (parsed === null) {
    showToast('Enter a valid time, like 8:00 AM or 20:00');
    updateCurrentTimeDisplay();
    return;
  }

  const startMinutes = parseTimeToMinutes(timeState.startTime);
  const base = startMinutes === null ? 0 : startMinutes;
  const offsetBefore = currentDayOffset();

  let diff = parsed - base;
  if (diff < 0) diff += 1440;

  timeState.durHours = Math.floor(diff / 60);
  timeState.durMinutes = diff % 60;

  renderTimeControls();
  followClockWithDate(offsetBefore);
  save();
}

// Called when either duration field loses focus or Enter is pressed —
// this is what lets you type a number directly instead of only using
// the +/- buttons.
function commitDurationInputs() {
  const hoursInput = document.getElementById('durHoursInput');
  const minutesInput = document.getElementById('durMinutesInput');
  const hoursVal = parseInt(hoursInput.value, 10);
  const minutesVal = parseInt(minutesInput.value, 10);
  const offsetBefore = currentDayOffset();

  timeState.durHours = isNaN(hoursVal) ? 0 : hoursVal;
  timeState.durMinutes = isNaN(minutesVal) ? 0 : minutesVal;
  normalizeDuration();
  renderTimeControls();
  followClockWithDate(offsetBefore);
  save();
}

// Duration +/- buttons: hours step by 1, minutes step by 10.
function adjustDurationHours(delta) {
  const offsetBefore = currentDayOffset();
  timeState.durHours += delta;
  normalizeDuration();
  renderTimeControls();
  followClockWithDate(offsetBefore);
  save();
}

function adjustDurationMinutes(delta) {
  const offsetBefore = currentDayOffset();
  timeState.durMinutes += delta;
  normalizeDuration();
  renderTimeControls();
  followClockWithDate(offsetBefore);
  save();
}

// "Next day" button: after confirmation, sets the Starting time to
// 8:00 AM, resets the adventuring clock back to 0h 0m, and advances the
// Date tracker by one day (with rollover into the next month/year).
async function resetTime() {
  const confirmed = await confirmAction('Do you want to skip to 8AM the next day?');
  if (!confirmed) return;
  timeState.startTime = '8:00 AM';
  timeState.durHours = 0;
  timeState.durMinutes = 0;
  incrementDateDay(1);
  renderTimeControls();
  renderDateControls();
  save();
}

// "Sleep" button: after confirmation, moves the Starting time to 8
// hours after the CURRENT time (Starting time + Duration adventured),
// then sets Duration adventured back to 0h 0m. If those 8 hours of
// sleep pass midnight (including landing exactly on 12:00 AM), the Date
// tracker also advances by one day, rolling into the next month/year
// when needed.
async function sleepTime() {
  const confirmed = await confirmAction('Do you want to sleep for 8 hours?');
  if (!confirmed) return;
  const startMinutes = parseTimeToMinutes(timeState.startTime);
  const base = startMinutes === null ? 0 : startMinutes;
  // Current time of day, in minutes since midnight (0-1439).
  const currentMinutes = (((base + timeState.durHours * 60 + timeState.durMinutes) % 1440) + 1440) % 1440;
  const wakeMinutes = currentMinutes + 8 * 60; // 1440 or more means the sleep passed midnight
  if (wakeMinutes >= 1440) incrementDateDay(1);
  timeState.startTime = formatMinutesToTimeString(wakeMinutes);
  timeState.durHours = 0;
  timeState.durMinutes = 0;
  renderTimeControls();
  renderDateControls();
  save();
}

// ---- DATE TRACKER ----
// A small in-world calendar sitting to the left of Starting time:
// Year (any integer) / Month (1-12) / Day (limited to however many
// days that month has, factoring in leap years for February).

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || (year % 400 === 0);
}

// Number of days in a given month (1-12) of a given year.
function daysInMonthFor(year, month) {
  const lengths = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const safeMonth = Math.min(12, Math.max(1, month));
  return lengths[safeMonth - 1];
}

// Pulls the day back within range for whatever month/year it's
// currently sitting in (e.g. day 31 in a month that only has 30).
function clampDateDay() {
  const max = daysInMonthFor(dateState.year, dateState.month);
  if (dateState.day > max) dateState.day = max;
  if (dateState.day < 1) dateState.day = 1;
}

// Steps the day forward/back by "step" days, rolling over into the
// next/previous month (and year) as many times as needed.
function incrementDateDay(step) {
  const amount = step || 1;
  if (amount > 0) {
    for (let i = 0; i < amount; i++) {
      const max = daysInMonthFor(dateState.year, dateState.month);
      if (dateState.day < max) {
        dateState.day += 1;
      } else {
        dateState.day = 1;
        dateState.month += 1;
        if (dateState.month > 12) {
          dateState.month = 1;
          dateState.year += 1;
        }
      }
    }
  } else {
    for (let i = 0; i < -amount; i++) {
      if (dateState.day > 1) {
        dateState.day -= 1;
      } else {
        dateState.month -= 1;
        if (dateState.month < 1) {
          dateState.month = 12;
          dateState.year -= 1;
        }
        dateState.day = daysInMonthFor(dateState.year, dateState.month);
      }
    }
  }
}

// Steps the month forward/back by "step" months, rolling the year
// over as needed, then clamps the day to fit the new month.
function adjustDateMonth(step) {
  dateState.month += step;
  while (dateState.month > 12) {
    dateState.month -= 12;
    dateState.year += 1;
  }
  while (dateState.month < 1) {
    dateState.month += 12;
    dateState.year -= 1;
  }
  clampDateDay();
}

// Steps the year forward/back by "step" years, then clamps the day
// (matters only for Feb 29 moving into/out of a leap year).
function adjustDateYear(step) {
  dateState.year += step;
  clampDateDay();
}

function renderDateControls() {
  document.getElementById('dateYearInput').value = dateState.year;
  document.getElementById('dateMonthInput').value = MONTH_NAMES[dateState.month - 1];
  document.getElementById('dateDayInput').value = dateState.day;
}

function commitDateYearInput() {
  const input = document.getElementById('dateYearInput');
  const val = parseInt(input.value, 10);
  dateState.year = isNaN(val) ? dateState.year : val;
  clampDateDay();
  renderDateControls();
  save();
}

function commitDateDayInput() {
  const input = document.getElementById('dateDayInput');
  let val = parseInt(input.value, 10);
  if (isNaN(val)) val = dateState.day;
  const max = daysInMonthFor(dateState.year, dateState.month);
  val = Math.max(1, Math.min(max, val));
  dateState.day = val;
  renderDateControls();
  save();
}

// ---- DICE ROLLER ----

// Rolls one die with the given number of sides.
function rollDie(sides) {
  return Math.floor(Math.random() * sides) + 1;
}

// Rolls "count" dice with the given number of sides, keeping them in
// the exact order they were rolled (no sorting).
function rollDice(sides, count) {
  const rolls = [];
  for (let i = 0; i < count; i++) {
    rolls.push(rollDie(sides));
  }
  return rolls;
}

// Reads the "number of dice" field, always returning at least 1.
function getDiceCount() {
  const input = document.getElementById('diceCountInput');
  const val = parseInt(input.value, 10);
  return isNaN(val) || val < 1 ? 1 : val;
}

// Builds and displays the result line for a roll:
// SUM (roll1, roll2, ...) + modifier = TOTAL
// - the sum and the final total are bold
// - any individual die that rolled its maximum value is green
// - any individual die that rolled a 1 is red
// - an explicit modifier of exactly 0 is treated the same as no
//   modifier at all, so it doesn't clutter the line with "+ 0 ="
function renderDiceResult(sides, rolls) {
  const sum = rolls.reduce((a, b) => a + b, 0);

  const modInput = document.getElementById('modifierInput');
  const modRaw = modInput.value.trim();
  const modifier = parseFloat(modRaw);
  const hasModifier = modRaw !== '' && !isNaN(modifier) && modifier !== 0;
  const total = hasModifier ? sum + modifier : sum;

  const rollsHtml = rolls
    .map((r) => {
      let cls = '';
      if (r === sides) cls = 'die-max';
      else if (r === 1) cls = 'die-min';
      return cls ? `<span class="${cls}">${r}</span>` : `<span>${r}</span>`;
    })
    .join(', ');

  latestRollTotal = total;

  let html = `<strong>${sum}</strong> [${rollsHtml}]`;
  if (hasModifier) {
    html += `${formatRollModifier(modifier)} = <strong>${total}</strong>`;
  }

  document.getElementById('diceResult').innerHTML = html;
}

// ---- TYPED ROLLS (the text field in the dice roller) ----

const TYPED_ROLL_MAX_DICE = 500;

// Reads a typed roll such as "2d6+3", "d20 - 1", "2d6 + 1d4 + 2", "4d6kh3" (keep the highest 3), "2d20kl1"
// (keep the lowest 1), "4d6dl1" (drop the lowest 1), "d%" or "d20+5 adv" / "d20+5 dis".
// Returns a list of parts, or null if any of it can't be read.
function parseTypedRoll(raw) {
  let text = String(raw).toLowerCase().replace(/[\u2212\u2013\u2014]/g, '-').trim();
  let mode = '';
  const modeMatch = /\s*\b(adv|advantage|dis|disadv|disadvantage)$/.exec(text);
  if (modeMatch) {
    mode = modeMatch[1].charAt(0) === 'a' ? 'kh' : 'kl';
    text = text.slice(0, modeMatch.index);
  }

  const parts = [];
  const re = /\s*([+-])?\s*(?:(\d*)\s*d\s*(\d+|%)(?:\s*(kh|kl|dh|dl|k)\s*(\d*))?|(\d+))\s*/y;
  let diceTotal = 0;
  let modeUsed = false;
  while (re.lastIndex < text.length) {
    const first = parts.length === 0;
    const m = re.exec(text);
    if (!m || (!first && !m[1])) return null;
    const sign = m[1] === '-' ? -1 : 1;
    if (m[6] !== undefined) {
      parts.push({ sign: sign, flat: parseInt(m[6], 10) });
      continue;
    }
    let count = m[2] === '' ? 1 : parseInt(m[2], 10);
    const sides = m[3] === '%' ? 100 : parseInt(m[3], 10);
    let keep = m[4] === 'k' ? 'kh' : m[4] || '';
    let keepN = m[4] ? (m[5] ? parseInt(m[5], 10) : 1) : 0;
    if (mode && !modeUsed && !keep && count === 1 && sides === 20) {
      count = 2;
      keep = mode;
      keepN = 1;
      modeUsed = true;
    }
    diceTotal += count;
    if (count < 1 || sides < 1 || sides > 1000000 || diceTotal > TYPED_ROLL_MAX_DICE || keepN > count) return null;
    parts.push({ sign: sign, count: count, sides: sides, keep: keep, keepN: keepN });
  }
  if (diceTotal === 0 || (mode && !modeUsed)) return null;
  return parts;
}

// Which dice of one part count: an array of true / false, in the order they were rolled.
function keptDice(rolls, keep, keepN) {
  if (!keep) return rolls.map(() => true);
  const order = rolls.map((value, index) => index).sort((a, b) => rolls[a] - rolls[b] || a - b); // lowest first
  let chosen;
  if (keep === 'kh') chosen = order.slice(rolls.length - keepN);
  else if (keep === 'kl') chosen = order.slice(0, keepN);
  else if (keep === 'dh') chosen = order.slice(0, rolls.length - keepN);
  else chosen = order.slice(keepN);
  return rolls.map((value, index) => chosen.includes(index));
}

// Only one half of the dice roller is in use at a time: the typed roll, or the count, modifier and dice
// buttons. The half that isn't used is dimmed, so it is clear which numbers count.
function setTypedRollActive(active) {
  const hasText = document.getElementById('diceTypedInput').value.trim() !== '';
  document.querySelector('.dice-panel').classList.toggle('typed-active', active && hasText);
}

function rollTypedDice() {
  setTypedRollActive(true);
  const input = document.getElementById('diceTypedInput');
  const resultEl = document.getElementById('diceResult');
  if (!input.value.trim()) return;
  const parts = parseTypedRoll(input.value);
  input.classList.toggle('input-error', !parts);
  if (!parts) {
    resultEl.innerHTML = 'Can\'t read that roll';
    return;
  }

  let total = 0;
  let html = '';
  parts.forEach((part, index) => {
    if (index > 0 || part.sign < 0) html += part.sign < 0 ? ' - ' : ' + ';
    if (part.flat !== undefined) {
      total += part.sign * part.flat;
      html += part.flat;
      return;
    }
    const rolls = rollDice(part.sides, part.count);
    const kept = keptDice(rolls, part.keep, part.keepN);
    const sum = rolls.reduce((acc, r, i) => acc + (kept[i] ? r : 0), 0);
    total += part.sign * sum;
    const rollsHtml = rolls
      .map((r, i) => {
        const cls = !kept[i] ? 'die-dropped' : r === part.sides ? 'die-max' : r === 1 ? 'die-min' : '';
        return `<span class="${cls}">${r}</span>`;
      })
      .join(', ');
    html += `${sum} [${rollsHtml}]`;
  });

  latestRollTotal = total;
  resultEl.innerHTML = `<strong>${total}</strong> = ${html}`;
}

// ---- PLUS SIGN IN THE MODIFIER FIELDS ----
// A number of 0 or more gets a "+" in front of it. The "+" is drawn beside the number, so the field still
// holds a plain number.

function syncPlusSign(input) {
  input.parentElement.classList.toggle('show-plus', input.value !== '' && input.value.charAt(0) !== '-');
}

// A typed or pasted "+" would make a number field unreadable, so only the number after it goes in.
function setUpSignedField(input) {
  input.addEventListener('beforeinput', (e) => {
    const pasted = e.data || (e.dataTransfer ? e.dataTransfer.getData('text/plain') : '');
    if (!pasted || pasted.indexOf('+') === -1) return;
    e.preventDefault();
    const number = pasted.replace(/[+\s]/g, '');
    if (number === '' || isNaN(Number(number))) return;
    input.value = number;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  ['input', 'change'].forEach((type) => input.addEventListener(type, () => syncPlusSign(input)));
  syncPlusSign(input);
}

// Resets the dice roller back to its starting state, after
// confirmation: dice count back to 1, modifier field emptied, and the
// last result cleared.
async function clearDiceRoller() {
  const confirmed = await confirmAction('Clear the dice roller?');
  if (!confirmed) return;
  document.getElementById('diceCountInput').value = 1;
  document.getElementById('modifierInput').value = '';
  syncPlusSign(document.getElementById('modifierInput'));
  document.getElementById('diceTypedInput').value = '';
  document.getElementById('diceTypedInput').classList.remove('input-error');
  setTypedRollActive(false);
  document.getElementById('diceResult').innerHTML = '';
}

// ---- DAMAGE PARSING (for the Mob Attack Calculator's optional damage field) ----
// Reads a free-typed damage string like "1d8acid+2d6 piercing" or
// "4d4+2 PierCinG 2d10necrotic" and turns it into a list of dice
// groups: [{ count, sides, modifier, type }, ...]. Damage type is
// optional per group; if the same word doesn't appear near a group,
// that group's type is '' (untyped).
//
// How it works: first every "NdM" dice expression in the string is
// found (e.g. "1d8", "2d6", or just "d4" with no leading number,
// which defaults to a count of 1). Whatever text sits between the end
// of one dice expression and the start of the next one "belongs" to
// the first — that's where its optional +/- modifier and optional
// damage-type word are pulled from.
//
// Each of the fourteen damage types also recognizes a handful of
// common shorthand spellings (e.g. "pierce" or "prc" for piercing),
// listed longest-first so a more specific alias always wins over a
// shorter one that happens to also appear in the text.

const DAMAGE_TYPE_ALIASES = {
  acid: ['acid'],
  bludgeoning: ['bludgeoning', 'bludgeon', 'blunt', 'blud'],
  cold: ['cold'],
  fire: ['fire', 'flame'],
  force: ['force'],
  lightning: ['lightning', 'lightn', 'ltng', 'electric'],
  necrotic: ['necrotic', 'necro'],
  piercing: ['piercing', 'pierce', 'pierc', 'prc'],
  poison: ['poison', 'poisn', 'psn'],
  psychic: ['psychic', 'psych', 'psy'],
  radiant: ['radiant', 'rad'],
  slashing: ['slashing', 'slash', 'slsh'],
  thunder: ['thunder', 'thund']
};

// Flattened to [{ alias, type }, ...] and sorted so the longest alias
// is always checked first, regardless of which type it belongs to.
const DAMAGE_TYPE_ALIAS_LIST = Object.keys(DAMAGE_TYPE_ALIASES)
  .reduce((list, type) => list.concat(DAMAGE_TYPE_ALIASES[type].map((alias) => ({ alias: alias, type: type }))), [])
  .sort((a, b) => b.alias.length - a.alias.length);

function capitalizeWord(word) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

// CSS class used to color a damage type's text (see styles.css for
// the actual colors). Untyped damage gets no special class.
function damageTypeClass(type) {
  return type ? 'dmg-' + type : '';
}

// Formats a damage total for display: keeps one decimal place unless
// the number is a whole number, in which case the decimal is dropped
// entirely (e.g. 16 instead of 16.0, but 16.5 stays 16.5).
function formatDamageNumber(value) {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function parseDamageInput(text) {
  if (!text) return [];
  let str = text.toLowerCase().replace(/[(),]/g, ' ');

  const diceRegex = /(\d*)\s*d\s*(\d+)/g;
  const matches = [];
  let m;
  while ((m = diceRegex.exec(str)) !== null) {
    matches.push({
      index: m.index,
      end: diceRegex.lastIndex,
      count: m[1] ? parseInt(m[1], 10) : 1,
      sides: parseInt(m[2], 10)
    });
  }

  // No dice found at all — if the whole field is just a flat number,
  // treat it as a flat (no-dice) modifier instead of ignoring it.
  if (matches.length === 0) {
    const flat = parseFloat(str);
    if (!isNaN(flat)) {
      return [{ count: 0, sides: 0, modifier: flat, type: '' }];
    }
    return [];
  }

  const groups = [];
  for (let i = 0; i < matches.length; i++) {
    const tailStart = matches[i].end;
    const tailEnd = i + 1 < matches.length ? matches[i + 1].index : str.length;
    const tail = str.slice(tailStart, tailEnd);

    let modifier = 0;
    const modMatch = tail.match(/([+-])\s*(\d+)/);
    if (modMatch) {
      modifier = parseInt(modMatch[2], 10) * (modMatch[1] === '-' ? -1 : 1);
    }

    let type = '';
    for (const entry of DAMAGE_TYPE_ALIAS_LIST) {
      if (tail.includes(entry.alias)) {
        type = entry.type;
        break;
      }
    }

    groups.push({ count: matches[i].count, sides: matches[i].sides, modifier: modifier, type: type });
  }

  return groups;
}

// Average damage per hit for each damage type, added up across every
// dice group that shares that type. Returns { typeKey: averageValue }
// where typeKey is '' for untyped damage.
function averageDamagePerHitByType(groups) {
  const totals = {};
  groups.forEach((g) => {
    const avg = g.count > 0 ? (g.count * (g.sides + 1)) / 2 + g.modifier : g.modifier;
    const key = g.type || '';
    totals[key] = (totals[key] || 0) + avg;
  });
  return totals;
}

// Builds the "Average Total Damage" line for the automatic-hits
// result: the total across however many hits are landing, plus the
// average damage of a SINGLE hit as an "X per hit" figure (shown in
// gold) — this is just the raw per-hit dice average, independent of
// how many hits actually landed. Returns '' if there's no damage
// entered. When more than one damage type is in play, each type's own
// subtotal is broken out afterward in its own color. Whole-number
// totals are shown without a trailing ".0".
function buildAverageDamageHtml(groups, hitsCount) {
  if (groups.length === 0) return '';

  const perHit = averageDamagePerHitByType(groups);
  const types = Object.keys(perHit);
  const totalsByType = {};
  types.forEach((key) => {
    totalsByType[key] = perHit[key] * hitsCount;
  });
  const overallTotal = types.reduce((sum, key) => sum + totalsByType[key], 0);
  const perHitTotal = types.reduce((sum, key) => sum + perHit[key], 0);
  const perHitHtml = `<span class="per-attack-value">${perHitTotal.toFixed(1)}</span> per hit`;

  if (types.length === 1) {
    const cls = damageTypeClass(types[0]);
    return `<br>Average Total Damage: <strong class="${cls}">${formatDamageNumber(overallTotal)}</strong> (${perHitHtml})`;
  }

  const parts = types.map((key) => {
    const cls = damageTypeClass(key);
    const label = key ? capitalizeWord(key) : 'Untyped';
    return `<span class="${cls}">${label}: <strong class="${cls}">${formatDamageNumber(totalsByType[key])}</strong></span>`;
  });
  return `<br>Average Total Damage: <strong>${formatDamageNumber(overallTotal)}</strong> (${perHitHtml}) — ${parts.join(', ')}`;
}

// Rolls the damage for a single hit, doubling the number of dice
// (not the modifier) when isCrit is true. Returns { typeKey: value }
// for that one hit.
function rollDamageForHit(groups, isCrit) {
  const totals = {};
  groups.forEach((g) => {
    let diceSum = 0;
    if (g.count > 0) {
      const diceCount = isCrit ? g.count * 2 : g.count;
      for (let i = 0; i < diceCount; i++) {
        diceSum += rollDie(g.sides);
      }
    }
    const key = g.type || '';
    totals[key] = (totals[key] || 0) + diceSum + g.modifier;
  });
  return totals;
}

// Builds the "Damage" line for the rolled-attacks result from the
// per-hit values collected while rolling (see rollMobAttacks below).
// perTypeValues looks like { '': [{value,isCrit}], fire: [{value,isCrit}] }
// — one entry per hit that dealt that type of damage, in the order the
// hits happened. Any value that came from a critical hit is shown
// larger and bolder (but keeps its damage-type color) so it's easy to
// spot at a glance. Returns '' if there's no damage entered at all.
function buildRolledDamageHtml(groups, perTypeValues) {
  if (groups.length === 0) return '';

  const types = Object.keys(perTypeValues);
  if (types.length === 0) {
    return '<br>Damage: <strong>0</strong>';
  }

  const parts = types.map((key) => {
    const entries = perTypeValues[key];
    const total = entries.reduce((sum, entry) => sum + entry.value, 0);
    const cls = damageTypeClass(key);
    const label = key ? capitalizeWord(key) + ': ' : '';
    const valuesHtml = entries
      .map((entry) => (entry.isCrit ? `<span class="dmg-crit-value">${entry.value}</span>` : `${entry.value}`))
      .join(', ');
    return `<span class="${cls}">${label}<strong class="${cls}">${total}</strong> [${valuesHtml}]</span>`;
  });

  if (types.length === 1) {
    return `<br>Damage: ${parts[0]}`;
  }

  const overallTotal = types.reduce((sum, key) => sum + perTypeValues[key].reduce((s, entry) => s + entry.value, 0), 0);
  return `<br>Damage: <strong>${overallTotal}</strong> (${parts.join(', ')})`;
}

// Builds the per-attack breakdown, one line per attack that hit, e.g.:
// A1: 7 [3, 4]
// A2(crit): 14 [5, 9]
// Numbered in the order the attacks happened. Each attack's label
// ("A1", "A2(crit)") is bold, gold, and underlined; its total damage
// number is bold and gold too; each number inside the brackets keeps
// its own damage-type color (but no longer spells out the type name).
// Returns '' if there's no damage entered, or nothing hit.
function buildPerAttackDamageHtml(groups, hitAttacks) {
  if (groups.length === 0 || hitAttacks.length === 0) return '';

  const lines = hitAttacks.map((hit, index) => {
    const label = `A${index + 1}${hit.isCrit ? '(crit)' : ''}`;
    const typeKeys = Object.keys(hit.damageByType);

    const piecesHtml = typeKeys
      .map((key) => {
        const cls = damageTypeClass(key);
        return `<span class="${cls}">${hit.damageByType[key]}</span>`;
      })
      .join(', ');

    return `<strong class="per-attack-label">${label}</strong>: <strong>${hit.total}</strong> [${piecesHtml}]`;
  });

  return lines.map((line) => `<br>${line}`).join('');
}

// ---- MOB ATTACK CALCULATOR (2024 DMG model) ----
// The 2024 DMG replaced the old 2014 "how many attackers per hit"
// lookup table with a probability-based one. Rather than hard-code a
// copy of that table (which only lists a handful of mob sizes), this
// works out the same underlying math directly: the real chance a
// single attacker's roll hits, multiplied across the whole mob, using
// the real Advantage/Disadvantage formula (roll twice, keep the
// higher/lower result) instead of the old flat +-5 approximation.
//
// Heads-up: I confirmed the general approach (probability x mob size)
// against a worked example, but couldn't 100% confirm the book's exact
// rounding rule against every case. This rounds to the nearest whole
// number, and rounds exactly-.5 ties down — the exact "expected hits"
// number is also shown so you can round it yourself at the table if
// your copy of the DMG handles it differently.

// Rounds to the nearest whole number, except an exact .5 rounds down
// instead of up (unlike Math.round, which always rounds .5 up).
function roundHitsToNearest(value) {
  const floor = Math.floor(value);
  const fraction = value - floor;
  return fraction > 0.5 ? floor + 1 : floor;
}

// Chance that a single attack with the given "roll needed" number
// hits, accounting for the fact that a natural 1 always misses and a
// natural 20 always hits, no matter what the target number is.
function singleAttackHitChance(targetNumber) {
  let hitFaces = 1; // a natural 20 is always a hit
  for (let face = 2; face <= 19; face++) {
    if (face >= targetNumber) hitFaces += 1;
  }
  return hitFaces / 20;
}

// Applies real Advantage/Disadvantage math on top of the single-attack
// chance above (mode is 'normal', 'advantage', or 'disadvantage').
function mobHitChance(targetNumber, mode) {
  const p = singleAttackHitChance(targetNumber);
  if (mode === 'advantage') return 1 - (1 - p) * (1 - p);
  if (mode === 'disadvantage') return p * p;
  return p;
}

// Recalculates "Automatic hits" any time the attacks, bonus, AC,
// advantage, or disadvantage fields change.
function updateMobAutoResult() {
  const resultEl = document.getElementById('mobAutoResult');

  const attacks = parseInt(document.getElementById('mobAttacksInput').value, 10);
  const ac = parseFloat(document.getElementById('mobACInput').value);

  save(); // remember the mob calculator's current inputs so a refresh doesn't lose them

  if (isNaN(attacks) || attacks < 1 || isNaN(ac)) {
    resultEl.innerHTML = '';
    return;
  }

  const rawBonus = parseFloat(document.getElementById('mobBonusInput').value);
  const bonus = isNaN(rawBonus) ? 0 : rawBonus;
  const targetNumber = ac - bonus;

  const advChecked = document.getElementById('mobAdvCheck').checked;
  const disChecked = document.getElementById('mobDisCheck').checked;
  const mode = advChecked ? 'advantage' : (disChecked ? 'disadvantage' : 'normal');

  const chance = mobHitChance(targetNumber, mode);
  const expected = chance * attacks;
  const hits = roundHitsToNearest(expected);

  const dmgInput = document.getElementById('mobDmgInput');
  const damageGroups = parseDamageInput(dmgInput ? dmgInput.value : '');
  const damageHtml = buildAverageDamageHtml(damageGroups, hits);

  resultEl.innerHTML = `<strong>${hits}</strong> automatic hits out of ${attacks} &nbsp;<em>(expected ${expected.toFixed(1)} hits)</em>${damageHtml}`;
}

// Makes sure advantage and disadvantage can't both be checked at once.
// Whichever one was just checked wins, unchecking the other.
function handleMobAdvDisChange(justChecked) {
  if (justChecked === 'adv' && document.getElementById('mobAdvCheck').checked) {
    document.getElementById('mobDisCheck').checked = false;
  }
  if (justChecked === 'dis' && document.getElementById('mobDisCheck').checked) {
    document.getElementById('mobAdvCheck').checked = false;
  }
  updateMobAutoResult();
}

// Actually rolls the attacks one at a time: a natural 1 always misses,
// a natural 20 always hits, otherwise it hits if roll + bonus >= AC.
//
// Advantage/Disadvantage work differently here than in the automatic
// hits math above: instead of adjusting the bonus by +5/-5, each
// attack rolls 2d20 and keeps only one of them — the higher die on
// Advantage, the lower die on Disadvantage. The plain attack bonus
// (no +5/-5) is then added to whichever die was kept. (Left exactly
// as it was — this real 2d20 mechanic hasn't changed between editions.)
function rollMobAttacks() {
  const resultEl = document.getElementById('mobRollResult');

  const attacks = parseInt(document.getElementById('mobAttacksInput').value, 10);
  const ac = parseFloat(document.getElementById('mobACInput').value);

  if (isNaN(attacks) || attacks < 1 || isNaN(ac)) {
    resultEl.innerHTML = 'Enter attacks and target AC first';
    return;
  }

  const rawBonus = parseFloat(document.getElementById('mobBonusInput').value);
  const baseBonus = isNaN(rawBonus) ? 0 : rawBonus;

  const advChecked = document.getElementById('mobAdvCheck').checked;
  const disChecked = document.getElementById('mobDisCheck').checked;

  const dmgInput = document.getElementById('mobDmgInput');
  const damageGroups = parseDamageInput(dmgInput ? dmgInput.value : '');
  const perTypeDamageValues = {}; // type key -> array of { value, isCrit }, one per hit dealing that type
  const hitAttacks = []; // one entry per hit, in the order it happened: { isCrit, damageByType, total }

  let hitCount = 0;
  let critHits = 0;
  let critMisses = 0;
  const rollsHtml = [];

  for (let i = 0; i < attacks; i++) {
    let die;

    if (advChecked || disChecked) {
      const dieA = rollDie(20);
      const dieB = rollDie(20);
      die = advChecked ? Math.max(dieA, dieB) : Math.min(dieA, dieB);
    } else {
      die = rollDie(20);
    }

    let isHit;
    if (die === 1) {
      isHit = false;
      critMisses += 1;
    } else if (die === 20) {
      isHit = true;
      critHits += 1;
    } else {
      isHit = die + baseBonus >= ac;
    }

    if (isHit) {
      hitCount += 1;
      const isCrit = die === 20;

      if (damageGroups.length > 0) {
        const hitDamage = rollDamageForHit(damageGroups, isCrit);
        let total = 0;
        Object.keys(hitDamage).forEach((key) => {
          if (!perTypeDamageValues[key]) perTypeDamageValues[key] = [];
          perTypeDamageValues[key].push({ value: hitDamage[key], isCrit: isCrit });
          total += hitDamage[key];
        });
        hitAttacks.push({ isCrit: isCrit, damageByType: hitDamage, total: total });
      } else {
        hitAttacks.push({ isCrit: isCrit, damageByType: {}, total: 0 });
      }
    }

    let cls;
    if (die === 20) cls = 'crit-hit';
    else if (die === 1) cls = 'crit-miss';
    else cls = isHit ? 'die-max' : 'die-min';

    rollsHtml.push(`<span class="${cls}">${die}</span>`);
  }

  // Regular (non-crit) hits, so the crit hits can be called out separately.
  const normalHits = hitCount - critHits;

  let summary = `<strong>${normalHits}</strong> hit${normalHits === 1 ? '' : 's'}`;
  if (critHits > 0) {
    summary += ` and <strong>${critHits}</strong> crit${critHits === 1 ? '' : 's'}`;
  }
  summary += ` out of ${attacks}`;
  if (critMisses > 0) {
    summary += ` (<strong>${critMisses}</strong> critical miss${critMisses === 1 ? '' : 'es'})`;
  }

  const damageHtml = buildRolledDamageHtml(damageGroups, perTypeDamageValues);
  const perAttackHtml = buildPerAttackDamageHtml(damageGroups, hitAttacks);

  resultEl.innerHTML = `${summary} [${rollsHtml.join(', ')}]${damageHtml}${perAttackHtml}`;
}

// Resets the whole mob attack calculator back to a blank state, after
// confirmation.
async function clearMobCalculator() {
  const confirmed = await confirmAction('Clear the mob attack calculator?');
  if (!confirmed) return;
  document.getElementById('mobAttacksInput').value = '';
  document.getElementById('mobBonusInput').value = '';
  syncPlusSign(document.getElementById('mobBonusInput'));
  document.getElementById('mobACInput').value = '';
  document.getElementById('mobDmgInput').value = '';
  document.getElementById('mobAdvCheck').checked = false;
  document.getElementById('mobDisCheck').checked = false;
  document.getElementById('mobAutoResult').innerHTML = '';
  document.getElementById('mobRollResult').innerHTML = '';
  save();
}

// ---- DATA-DRIVEN REFERENCE SECTIONS ----
// Lore, Spells, Conditions, the Rules Glossary, Classes, Feats, and
// most of the new "Rules" dropdown are all too large (or, for Rules,
// too numerous) to hand-write in index.html, so their content lives
// as plain data (see lore-data.js / spells-data.js / conditions-data.js
// / rules-glossary-data.js / classes-data.js / feats-data.js /
// rules-data.js / items-data.js / magic-items-data.js / monsters-data.js) in the shape
// { intro: "<p>...</p>", entries: [ { id, title, html, children? },
// ... ] }, where "children" (if present) is an array of more entries
// in the same shape, nested as deep as needed. This builds the actual
// <details class="condition-dropdown"> markup from that data, so
// everything downstream (search, gloss-ref links, openReference, the
// per-dropdown search bars, reference pane open/closed state) works
// exactly the same as hand-written HTML.

// Turns one data entry (and any nested children) into its
// <details class="condition-dropdown"> HTML string.
// An entry marked "lazy": true, and every other entry without nested dropdowns
// (rules, conditions, lore, class features, items, magic items), is built
// as an empty dropdown. Its html is kept here and only turned into page elements
// the first time the dropdown is opened (see fillLazyEntry below), so the
// thousands of stat blocks and spells don't slow down the page or the search.
// Only entries WITHOUT nested dropdowns may be lazy: a lazy entry leaves out its
// children, and anything nested inside its html does not exist on the page until
// it is opened, so links to it would not work. Html that contains an id is therefore
// never held back as a whole (see canBeLazy); if it contains nested dropdowns, only
// the text of the innermost ones is held back.
const lazyEntryHtml = new Map();
const lazyEntryText = new Map();
const LAZY_AUTO_OPEN_LIMIT = 12; // a search opens matching lazy entries only when there are this few
let lastHighlight = null;        // the search terms most recently highlighted, so a stat block opened later is highlighted too

// A dropdown written inside an entry's html that has no dropdown inside itself.
const INNERMOST_DROPDOWN = /<details class="condition-dropdown" id="([^"]*)">\s*<summary>((?:(?!<\/summary>)[\s\S])*)<\/summary>\s*<div class="condition-body">((?:(?!<details)[\s\S])*?)<\/div>\s*<\/details>/g;
const HTML_WITH_ID = /\sid\s*=/i;

function canBeLazy(entry, hasChildren) {
  return !!entry.lazy || (!hasChildren && !HTML_WITH_ID.test(entry.html || ''));
}

function holdBackInnermostDropdowns(html) {
  if (html.indexOf('<details') === -1) return html;
  return html.replace(INNERMOST_DROPDOWN, (match, id, title, body) => {
    if (HTML_WITH_ID.test(body)) return match;
    lazyEntryHtml.set(id, body);
    return (
      '<details class="condition-dropdown" id="' + id + '" data-lazy="1"><summary>' + title + '</summary>' +
      '<div class="condition-body"></div></details>'
    );
  });
}

function renderDataEntryHtml(entry) {
  const hasChildren = Array.isArray(entry.children) && entry.children.length > 0;
  if (canBeLazy(entry, hasChildren)) {
    lazyEntryHtml.set(entry.id, entry.html || '');
    return (
      '<details class="condition-dropdown" id="' + entry.id + '" data-lazy="1"' +
      (entry.combatName ? ' data-combat-name="' + escapeHtml(entry.combatName) + '"' : '') + '>' +
      '<summary>' + entry.title + '</summary>' +
      '<div class="condition-body"></div>' +
      '</details>'
    );
  }
  const bodyHtml = holdBackInnermostDropdowns(entry.html || '');
  const childrenHtml = hasChildren
    ? '<div class="condition-list">' + entry.children.map(renderDataEntryHtml).join('') + '</div>'
    : '';
  return (
    '<details class="condition-dropdown" id="' + entry.id + '">' +
    '<summary>' + entry.title + '</summary>' +
    '<div class="condition-body">' + bodyHtml + childrenHtml + '</div>' +
    '</details>'
  );
}

// Builds the real contents of a lazy dropdown the first time it is needed.
function fillLazyEntry(el, skipHighlight) {
  if (!el || !el.dataset || el.dataset.lazy !== '1') return;
  el.dataset.lazy = '2';
  const body = el.querySelector(':scope > .condition-body');
  if (!body) return;
  body.innerHTML = lazyEntryHtml.get(el.id) || '';
  enrichStatBlocks(body);
  if (importedDomIdToRawId.has(el.id) && el.id.indexOf('monster-') === 0) {
    body.insertAdjacentHTML(
      'beforeend',
      '<div class="imported-actions"><button type="button" class="btn-danger" data-imported-action="delete-monster" data-imported-id="' +
      escapeHtml(importedDomIdToRawId.get(el.id)) + '">Delete this imported stat block</button></div>'
    );
  }
  addSearchBarTo(el);
  enrichSpellEntry(el); // before highlighting, because it replaces pieces of the text
  if (!skipHighlight && lastHighlight) {
    highlightMatchesWithin(el, lastHighlight.terms, lastHighlight.wholeWord);
  }
}

// Turns HTML entities in a piece of text into the characters they stand for, in
// ONE pass (so "&amp;#39;" correctly becomes "&#39;", exactly as the browser shows it).
// Numeric entities ("&#39;", "&#189;", "&#x2019;") are all handled; named ones are
// handled for the list below, and any other name is left as it is.
const SEARCH_NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', mdash: '\u2014', ndash: '\u2013',
  middot: '\u00b7', hellip: '\u2026', rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d', ldquo: '\u201c',
  times: '\u00d7', minus: '\u2212', frac12: '\u00bd'
};

function decodeSearchEntities(text) {
  return text.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]*));/g, (match, dec, hex, name) => {
    if (name) return Object.prototype.hasOwnProperty.call(SEARCH_NAMED_ENTITIES, name) ? SEARCH_NAMED_ENTITIES[name] : match;
    const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

// The searchable text of a lazy dropdown (its title plus the text of its
// stat block or spell), worked out from the stored html so nothing has to be built.
function lazyOwnText(el) {
  let t = lazyEntryText.get(el.id);
  if (t === undefined) {
    const summary = el.querySelector(':scope > summary');
    const plain = decodeSearchEntities((lazyEntryHtml.get(el.id) || '').replace(/<[^>]*>/g, ''));
    t = ((summary ? summary.textContent : '') + plain).toLowerCase();
    lazyEntryText.set(el.id, t);
  }
  return t;
}

// A search that matches only a handful of lazy dropdowns opens them; a search
// that matches hundreds leaves them closed (their names are listed).
function openFewLazyMatches(list) {
  if (list.length === 0 || list.length > LAZY_AUTO_OPEN_LIMIT) return;
  list.forEach((el) => {
    el.open = true;
    fillLazyEntry(el, true);
  });
}

// Renders a whole data object (intro + top-level entries) into the given
// container element id. Does nothing if either the data or the container
// isn't present, so any one of these data files can be added later without
// breaking the others.
function renderDataSection(data, containerId) {
  const container = document.getElementById(containerId);
  if (!container || !data) return;
  let html = '';
  if (data.intro) html += data.intro;
  html += '<div class="condition-list">' + (data.entries || []).map(renderDataEntryHtml).join('') + '</div>';
  container.innerHTML = html;
}

// Inserts a list of data entries into "container" around whatever
// hand-written children it already has (calculator dropdowns with real
// inputs/selects, which can't be plain data), keeping everything in
// alphabetical order by title. Reads each hand-written child's own
// <summary> text (rather than hard-coding their titles) and, for every
// data entry, finds the first hand-written sibling that alphabetically
// follows it, then inserts the entry immediately before that sibling —
// or appends it at the end if every hand-written sibling sorts earlier.
// Because the entries list is already alphabetically sorted and is
// processed in that order, this naturally lands every entry in the
// right slot relative to however many hand-written calculators the
// container happens to contain, without this function needing to know
// their names or how many there are — adding another hand-written
// calculator later only requires placing its <details> in the correct
// alphabetical spot in index.html.
function insertDataEntriesAroundHandWritten(container, entries) {
  if (!container) return;
  const handWrittenChildren = Array.from(container.children);

  (entries || []).forEach((entry) => {
    const title = entry.title.toLowerCase();
    const refChild = handWrittenChildren.find((child) => {
      const summaryEl = child.querySelector(':scope > summary');
      const childTitle = summaryEl ? summaryEl.textContent.trim().toLowerCase() : '';
      return childTitle > title;
    });

    const wrapper = document.createElement('div');
    wrapper.innerHTML = renderDataEntryHtml(entry);
    const newEl = wrapper.firstElementChild;

    if (refChild) {
      container.insertBefore(newEl, refChild);
    } else {
      container.appendChild(newEl);
    }
  });
}

// Renders RULES_DATA.entries (Ability Score Modifiers, Businesses,
// Character Advancement, Cover, Creature Types by Skill, Obscured,
// Skills by Ability, etc.) into the "Rules" dropdown, and
// RULES_DATA.downtimeActivities (Businesses, Craft an Item, etc.) into
// the nested "Downtime Activities" dropdown one level down — each
// using insertDataEntriesAroundHandWritten above, since both
// #rulesContainer and #downtimeActivitiesContainer mix data-driven
// entries with hand-written calculator dropdowns (Carrying &
// Encumbrance and Jumping at the top level; Buy a Magic Item, and
// more to come, inside Downtime Activities).
function renderRulesSection() {
  if (typeof RULES_DATA === 'undefined') return;

  const rulesContainer = document.getElementById('rulesContainer');
  if (rulesContainer && RULES_DATA.intro) {
    rulesContainer.insertAdjacentHTML('afterbegin', RULES_DATA.intro);
  }
  insertDataEntriesAroundHandWritten(rulesContainer, RULES_DATA.entries);

  const downtimeContainer = document.getElementById('downtimeActivitiesContainer');
  insertDataEntriesAroundHandWritten(downtimeContainer, RULES_DATA.downtimeActivities);
}

// Called first thing on page load, before anything else touches the
// Reference pane (saved open/closed state, search indexing, etc.), so the
// dropdowns it builds are already real DOM elements by the time those run.
function renderDataDrivenReferenceSections() {
  renderRulesSection();
  if (typeof RULES_GLOSSARY_DATA !== 'undefined') renderDataSection(RULES_GLOSSARY_DATA, 'glossaryContainer');
  if (typeof CONDITIONS_DATA !== 'undefined') renderDataSection(CONDITIONS_DATA, 'conditionsContainer');
  if (typeof LORE_DATA !== 'undefined') renderDataSection(LORE_DATA, 'loreContainer');
  if (typeof SPELLS_DATA !== 'undefined') renderDataSection(SPELLS_DATA, 'spellsContainer');
  if (typeof CLASSES_DATA !== 'undefined') renderDataSection(CLASSES_DATA, 'classesContainer');
  if (typeof FEATS_DATA !== 'undefined') renderDataSection(FEATS_DATA, 'featsContainer');
  if (typeof ITEMS_DATA !== 'undefined') renderDataSection(ITEMS_DATA, 'itemsContainer');
  // Magic Items isn't its own top-level dropdown -- it's a sibling of
  // Equipment (items-equipment) inside the "Items" dropdown, so instead
  // of rendering into its own container, its single entry is appended
  // right after Equipment inside the same #itemsContainer that
  // renderDataSection(ITEMS_DATA, ...) just built above. MAGIC_ITEMS_DATA
  // is a single {id, title, html, children} entry (not an {intro,
  // entries} wrapper like the other *_DATA objects), so it's rendered
  // directly with renderDataEntryHtml() rather than renderDataSection().
  if (typeof MAGIC_ITEMS_DATA !== 'undefined') {
    const itemsContainer = document.getElementById('itemsContainer');
    const itemsList = itemsContainer ? itemsContainer.querySelector('.condition-list') : null;
    if (itemsList) itemsList.insertAdjacentHTML('beforeend', renderDataEntryHtml(MAGIC_ITEMS_DATA));
  }
  if (typeof MONSTERS_DATA !== 'undefined') renderDataSection(MONSTERS_DATA, 'monstersContainer');
  if (typeof GENERATORS_DATA !== 'undefined') renderDataSection(GENERATORS_DATA, 'generatorsContainer');
  renderImportedLibrary();
  applyDefaultOpenState();
}

// ---- GLOSSARY / RULES CROSS-REFERENCES ----
// Anywhere on the page, an important rules term can be a gold clickable
// link (class "gloss-ref", with data-ref="targetId") pointing at a
// <details> element elsewhere on the page — a Rules Glossary entry, a
// Condition, or a whole reference dropdown like Conditions or Jumping.
// Clicking one opens that target AND every dropdown it's nested inside
// (so a glossary entry buried inside the collapsed Rules Glossary
// dropdown still opens correctly), scrolls it into view, and briefly
// flashes it gold so it's easy to spot. It also records where you
// jumped FROM, so the "Back" button in the Reference pane's header can
// retrace the whole chain of links one step at a time.
// "place" (optional) names a spot inside the target to scroll to instead of the target as a whole: the Nth table with a
// roll button, or the element with a certain id (see "Others" in generators-data.js).
function findReferencePlace(target, place) {
  if (!place) return null;
  if (place.focusId) return document.getElementById(place.focusId);
  const bars = Array.from(target.querySelectorAll('.table-roll-bar')).filter((bar) => bar.closest('details') === target);
  return bars[place.table - 1] || null;
}

function openAndFlashTarget(target, place) {
  // Open the target itself (if it's a dropdown/entry) plus every
  // <details> ancestor it's nested inside, top-down. Also un-hide it
  // from the search filter (if one is active) so a followed link
  // always reveals its destination, even if the destination didn't
  // match whatever's currently typed in the search box.
  let el = target;
  while (el) {
    if (el.tagName === 'DETAILS') {
      el.open = true;
      el.classList.remove('search-hidden');
    }
    el = el.parentElement;
  }

  fillLazyEntry(target);
  enrichSpellEntry(target);

  // Remember this newly opened state so a page refresh keeps it —
  // but only when there's no active search filter, since a
  // search-driven reveal shouldn't overwrite the saved base layout.
  if (!referenceSearchActive) {
    saveReferenceState();
  }

  // Give the browser a moment to lay out the newly opened content
  // before scrolling, so it lands in the right place.
  requestAnimationFrame(() => {
    const spot = findReferencePlace(target, place) || target;
    scrollTargetToCenter(spot);
    spot.classList.add('reference-flash');
    setTimeout(() => spot.classList.remove('reference-flash'), 1500);
    updateScrollNav();
  });
}

function openReference(targetId, sourceId, place) {
  const target = document.getElementById(targetId);
  if (!target) return;

  // A link clicked outside the Reference pane (for example in the Combat
  // pane's stat block) has no source dropdown to return to, so remember
  // which part of the Reference pane was on screen instead.
  const anchor = sourceId ? null : captureReferenceLocation();
  referenceBackStack.push({ scrollY: getReferenceScrollTop(), targetId: sourceId || null, anchor: anchor, destinationId: targetId, place: place || null });
  referenceForwardStack = []; // a new link starts a new chain, so there is nothing to go forward to any more
  updateBackButtonVisibility();

  openAndFlashTarget(target, place);
}

// ---- REFERENCE "BACK" BUTTON ----
// A stack of { scrollY, targetId } entries, one pushed every time a
// gloss-ref link is followed (see openReference above) — targetId is
// the section the link itself was sitting inside AT THE MOMENT it was
// clicked (found by the click handler below via .closest('details')),
// or null if the link wasn't inside any dropdown at all. Pressing Back
// pops the most recent entry: if it has a targetId, that section is
// re-opened, scrolled to, and flashed again exactly like following a
// link does — including the very first link in a chain, since that
// link's enclosing section is captured directly from the DOM rather
// than from a "what was previously opened" variable that starts out
// empty. If there's no targetId (an edge case with no enclosing
// dropdown), it falls back to just scrolling to where the jump
// happened. This retraces the whole chain of jumps one step at a
// time; once the stack is empty the button hides itself again. It
// lives only in memory — it resets on refresh, and is explicitly
// cleared whenever the Reference pane's Reset button is used.

let referenceBackStack = [];

// ---- REFERENCE "FORWARD" BUTTON ----
// Every step taken back is kept here, so the Forward button can follow the same links again, one at a time.
// The button is only shown while there is something to go forward to: after pressing Back, until the end of
// the chain is reached again, a new link is followed or the Reference pane is reset.
let referenceForwardStack = [];

function updateBackButtonVisibility() {
  const backBtn = document.getElementById('referenceBackBtn');
  const forwardBtn = document.getElementById('referenceForwardBtn');
  if (backBtn) backBtn.classList.toggle('hidden', referenceBackStack.length === 0);
  if (forwardBtn) forwardBtn.classList.toggle('hidden', referenceForwardStack.length === 0);
}

function goBackReference() {
  if (referenceBackStack.length === 0) return;
  const entry = referenceBackStack.pop();
  referenceForwardStack.push(entry);
  updateBackButtonVisibility();

  const target = entry.targetId ? document.getElementById(entry.targetId) : null;
  if (target) {
    openAndFlashTarget(target);
  } else {
    if (!restoreReferenceLocation(entry.anchor)) scrollReferenceTo(entry.scrollY);
  }
}

function goForwardReference() {
  if (referenceForwardStack.length === 0) return;
  const entry = referenceForwardStack.pop();
  referenceBackStack.push(entry);
  updateBackButtonVisibility();
  const target = document.getElementById(entry.destinationId);
  if (target) openAndFlashTarget(target, entry.place);
}

function clearBackChain() {
  referenceBackStack = [];
  referenceForwardStack = [];
  updateBackButtonVisibility();
}

// ---- REFERENCE PANE STATE (which dropdowns are open) ----
// Saved to sessionStorage rather than localStorage, so refreshing the
// page keeps whatever was open/closed, but closing the browser tab
// starts fresh again next time — matching how the pane behaved before
// this feature existed.

const REFERENCE_STORAGE_KEY = 'dmScreenReferenceState';
// IDs of the dropdowns that are open by default (a brand-new visit,
// or after pressing the Reference pane's Reset button). Currently
// empty — every dropdown in the Reference pane starts closed. Left as
// a list (rather than removed) so the Reset button, applyDefaultOpenState()
// below, and this mechanism generally are all ready to go if any
// dropdown should default to open again in the future.
const REFERENCE_DEFAULT_OPEN_IDS = [];

function getAllReferenceDetails() {
  return Array.from(document.querySelectorAll('.lookup-panel details'));
}

// Opens every dropdown listed in REFERENCE_DEFAULT_OPEN_IDS (currently
// none, so this is a no-op — see the comment on that constant above).
// Called once right after the data-driven sections are built (see
// renderDataDrivenReferenceSections above), so a brand-new visit
// (nothing saved in sessionStorage yet) shows the same dropdowns open
// as this constant lists — loadReferenceState() further below still
// runs afterward and overrides this with whatever was actually saved.
function applyDefaultOpenState() {
  REFERENCE_DEFAULT_OPEN_IDS.forEach((id) => {
    const el = document.getElementById(id);
    if (el && el.tagName === 'DETAILS') el.open = true;
  });
}

// The ids of every dropdown that is open now.
function getOpenReferenceIds() {
  return Array.from(document.querySelectorAll('.lookup-panel details[open]')).map((el) => el.id);
}

// Opens exactly these dropdowns and closes all others.
function setOpenReferenceIds(ids) {
  const wanted = new Set(ids);
  document.querySelectorAll('.lookup-panel details[open]').forEach((el) => {
    if (!wanted.has(el.id)) el.open = false;
  });
  wanted.forEach((id) => {
    const el = document.getElementById(id);
    if (!el || el.tagName !== 'DETAILS' || !el.closest('.lookup-panel')) return;
    fillLazyEntry(el, true);
    if (!el.open) el.open = true;
  });
}

function saveReferenceState() {
  try {
    sessionStorage.setItem(REFERENCE_STORAGE_KEY, JSON.stringify(getOpenReferenceIds()));
  } catch (err) {
    console.warn('Could not save reference pane state:', err);
  }
}

function loadReferenceState() {
  try {
    const raw = sessionStorage.getItem(REFERENCE_STORAGE_KEY);
    if (!raw) return; // nothing saved this browser session — keep the HTML's defaults
    const state = JSON.parse(raw);
    // An older version saved { id: true or false } for every dropdown.
    setOpenReferenceIds(Array.isArray(state) ? state : Object.keys(state).filter((id) => state[id]));
  } catch (err) {
    console.warn('Could not load saved reference pane state:', err);
  }
}

// ---- REFERENCE PANE: WORK TO DO AFTER DROPDOWNS OPEN OR CLOSE ----
// A search (or clearing one) can open or close thousands of dropdowns in a
// single moment, and the browser then fires one "toggle" event for each of
// them. Saving the whole pane's state once per event used to make the page
// work through that pile of events for many seconds, and a stat block you
// opened in the meantime stayed empty until the pile was gone. Now the
// events themselves do almost nothing (see the single listener in the
// DOMContentLoaded block at the bottom of this file); the saving and the
// scroll-button update are done ONCE, a moment after the burst has ended.
let referenceHousekeepingTimer = null;

function runReferenceHousekeeping() {
  referenceHousekeepingTimer = null;
  // Safety net: any monster dropdown that is open must have its stat block.
  document.querySelectorAll('.lookup-panel details[data-lazy="1"][open]').forEach((el) => fillLazyEntry(el));
  if (!referenceSearchActive) saveReferenceState();
  updateScrollNav();
}

function scheduleReferenceHousekeeping() {
  if (referenceHousekeepingTimer !== null) clearTimeout(referenceHousekeepingTimer);
  referenceHousekeepingTimer = setTimeout(runReferenceHousekeeping, 120);
}

function applyReferenceDefaults() {
  cancelPendingSearches();
  referenceSearchActive = false;
  openIdsBeforeSearch = null;
  const searchInput = document.getElementById('referenceSearchInput');
  if (searchInput) searchInput.value = '';
  clearReferenceHighlights();
  lastHighlight = null;
  document.querySelectorAll('.dropdown-search-input').forEach((input) => {
    input.value = '';
  });
  document.querySelectorAll('.dropdown-search-mode').forEach((select) => {
    select.value = 'partial';
  });
  showAllWithin(document.querySelector('.lookup-panel'));
  setOpenReferenceIds(REFERENCE_DEFAULT_OPEN_IDS);
  saveReferenceState();
  clearBackChain();
}

// Resets the Reference pane back to its default open/closed state
// (clears any active search, every per-dropdown search box, and the
// Back button's chain of jumps), after confirmation.
async function resetReferencePane() {
  const confirmed = await confirmAction('Reset the Reference panel back to its default state?');
  if (!confirmed) return;
  applyReferenceDefaults();
}

// ---- REFERENCE PANE SEARCH (shared helpers) ----
// These helpers back BOTH the main "Search within Reference
// Information" box at the top of the pane AND every individual
// per-dropdown search box injected by initDropdownSearchBars() below
// — the only difference between the two is which root element they
// search underneath.

// True while the search box holds a query, so dropdown toggles and
// gloss-ref link opens don't overwrite the saved pre-search state.
let referenceSearchActive = false;
let openIdsBeforeSearch = null; // which dropdowns were open when the main search started

// ---- SEARCH INDEX ----
// The list of every dropdown in the pane, in page order, with the position of the dropdown it is nested in
// ("parent") and the position just after its last nested dropdown ("end"). It is made once and only made again
// after dropdowns were added or removed (see forgetReferenceIndex).
let referenceIndex = null;

function forgetReferenceIndex() {
  referenceIndex = null;
}

function getReferenceIndex() {
  if (referenceIndex) return referenceIndex;
  const elements = getAllReferenceDetails();
  const positions = new Map();
  const parents = new Int32Array(elements.length).fill(-1);
  const ends = new Int32Array(elements.length);
  elements.forEach((el, i) => {
    positions.set(el, i);
    const outer = el.parentElement.closest('details');
    if (outer && positions.has(outer)) parents[i] = positions.get(outer);
  });
  for (let i = elements.length - 1; i >= 0; i--) {
    ends[i] = Math.max(ends[i], i + 1);
    if (parents[i] !== -1) ends[parents[i]] = Math.max(ends[parents[i]], ends[i]);
  }
  referenceIndex = { elements: elements, positions: positions, parents: parents, ends: ends };
  return referenceIndex;
}

// The searchable text of the stored entries is worked out ahead of time, in small pieces while the browser has
// nothing else to do, so the first search does not have to wait for it.
function whenIdle(work) {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(work, { timeout: 4000 });
  else setTimeout(() => work({ timeRemaining: () => 0 }), 50);
}

function prepareInAdvance() {
  const jobs = [getStatRefIndex, getCounterSpellIndex, getReferenceIndex];
  let position = 0;
  const step = (deadline) => {
    const stopAt = performance.now() + Math.min(Math.max(deadline.timeRemaining(), 4), 12);
    do {
      if (jobs.length > 0) {
        jobs.shift()();
      } else {
        const elements = getReferenceIndex().elements;
        if (position >= elements.length) return;
        const el = elements[position];
        position += 1;
        if (el.dataset.lazy) lazyOwnText(el);
      }
    } while (performance.now() < stopAt);
    whenIdle(step);
  };
  whenIdle(step);
}

// Splits a search query into lowercase terms. A "double-quoted"
// chunk is kept together as one exact phrase; anything else is split
// on whitespace into separate terms. A dropdown must contain EVERY
// term somewhere in its own text (summary + body, including anything
// nested inside it) to match — the terms can appear in any order, and
// partial words count (e.g. "cov" matches "Cover").
function parseReferenceSearchTerms(query) {
  const terms = [];
  const pattern = /"([^"]+)"|(\S+)/g;
  let match;
  while ((match = pattern.exec(query)) !== null) {
    const term = (match[1] !== undefined ? match[1] : match[2]).trim().toLowerCase();
    if (term) terms.push(term);
  }
  return terms;
}

// Collects the text that "belongs" directly to a dropdown — its
// summary plus any of its own paragraphs/lists — WITHOUT pulling in
// text from any dropdown nested inside it, and WITHOUT pulling in the
// text of an injected per-dropdown search box (its placeholder and
// "Partial word / Whole word" option text would otherwise pollute
// every single dropdown's own text with the same boilerplate words).
// This is what stops a huge container like "Lore" (which nests dozens
// of unrelated entries) from falsely matching a search just because
// the search terms happen to appear somewhere in its enormous combined
// nested text.
function collectOwnReferenceText(el) {
  if (el.dataset && el.dataset.lazy) return lazyOwnText(el);
  let text = '';
  el.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      text += child.nodeValue;
    } else if (
      child.nodeType === Node.ELEMENT_NODE &&
      child.tagName !== 'DETAILS' &&
      !child.classList.contains('dropdown-search-row') &&
      !child.classList.contains('add-to-combat-row') &&
      !child.classList.contains('table-roll-bar')
    ) {
      text += collectOwnReferenceText(child);
    }
  });
  return text;
}

// Escapes regex special characters in a string so it can be dropped
// into a `new RegExp(...)` pattern literally.
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Makes a function that says whether a (lowercase) text contains EVERY term: anywhere in Partial word mode, or
// bounded by word breaks on both sides in Whole word mode.
function makeTermsTest(terms, wholeWord) {
  if (!wholeWord) return (text) => terms.every((term) => text.includes(term));
  const patterns = terms.map((term) => new RegExp('\\b' + escapeRegex(term) + '\\b', 'i'));
  return (text) => patterns.every((pattern) => pattern.test(text));
}

// The highlighted search terms. Browsers with the CSS Custom Highlight API color them without changing the
// page; older ones get a <mark class="search-highlight"> around every match.
const HIGHLIGHT_NAME = 'reference-search';
const searchHighlight = typeof Highlight === 'function' && typeof CSS !== 'undefined' && CSS.highlights ? new Highlight() : null;
if (searchHighlight) CSS.highlights.set(HIGHLIGHT_NAME, searchHighlight);

// Removes the highlights found anywhere underneath rootEl.
function clearHighlightsWithin(rootEl) {
  if (searchHighlight) {
    Array.from(searchHighlight).forEach((range) => {
      if (rootEl.contains(range.startContainer)) searchHighlight.delete(range);
    });
    return;
  }
  rootEl.querySelectorAll('mark.search-highlight').forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    parent.replaceChild(document.createTextNode(mark.textContent), mark);
    parent.normalize();
  });
}

function clearReferenceHighlights() {
  if (searchHighlight) {
    searchHighlight.clear();
    return;
  }
  const panel = document.querySelector('.lookup-panel');
  if (panel) clearHighlightsWithin(panel);
}

// Highlights every visible occurrence of any search term (anywhere
// underneath rootEl), so it's
// immediately obvious why something matched. Only text inside
// currently-visible (non search-hidden) dropdowns is touched, and text
// belonging to an injected search box itself is skipped.
function highlightMatchesWithin(rootEl, terms, wholeWord) {
  lastHighlight = terms.length > 0 ? { terms: terms, wholeWord: wholeWord } : null;
  if (terms.length === 0) return;
  if (rootEl.closest && rootEl.closest('.search-hidden')) return;

  const escaped = terms.map((term) => escapeRegex(term));
  const pattern = wholeWord
    ? new RegExp('\\b(' + escaped.join('|') + ')\\b', 'gi')
    : new RegExp('(' + escaped.join('|') + ')', 'gi');

  // Hidden dropdowns and injected search boxes are skipped as whole branches
  // (rather than checking every text node inside them one by one).
  const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (
          node.classList.contains('search-hidden') ||
          node.classList.contains('dropdown-search-row') ||
          node.classList.contains('add-to-combat-row') ||
          node.classList.contains('table-roll-bar')
        ) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_SKIP;
      }
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });

  const textNodes = [];
  let node;
  while ((node = walker.nextNode())) {
    textNodes.push(node);
  }

  textNodes.forEach((textNode) => {
    const text = textNode.nodeValue;
    pattern.lastIndex = 0;
    if (searchHighlight) {
      let found;
      while ((found = pattern.exec(text)) !== null) {
        const range = document.createRange();
        range.setStart(textNode, found.index);
        range.setEnd(textNode, found.index + found[0].length);
        searchHighlight.add(range);
      }
      return;
    }
    if (!pattern.test(text)) return;
    pattern.lastIndex = 0;

    const frag = document.createDocumentFragment();
    let lastIndex = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      if (match.index > lastIndex) {
        frag.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
      }
      const mark = document.createElement('mark');
      mark.className = 'search-highlight';
      mark.textContent = match[0];
      frag.appendChild(mark);
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < text.length) {
      frag.appendChild(document.createTextNode(text.slice(lastIndex)));
    }
    textNode.parentNode.replaceChild(frag, textNode);
  });
}

function highlightReferenceMatches(terms, wholeWord) {
  const panel = document.querySelector('.lookup-panel');
  if (panel) highlightMatchesWithin(panel, terms, wholeWord);
}

// Reads the Partial word / Whole word <select> that sits next to a
// given search <input>, defaulting to 'partial' if it can't be found.
function getSearchModeFor(selectEl) {
  return selectEl && selectEl.value === 'whole' ? 'whole' : 'partial';
}

// Shows every dropdown underneath rootEl that a search had hidden.
function showAllWithin(rootEl) {
  if (rootEl) rootEl.querySelectorAll('details.search-hidden').forEach((el) => el.classList.remove('search-hidden'));
}

// Filters the dropdowns at positions "from" up to (not including) "to" of the index. A dropdown is shown when
// its OWN text contains every term, or when a dropdown nested inside it is shown. Only dropdowns that have to
// change are touched. Shown dropdowns with nested dropdowns are opened; matching entries themselves are opened
// only when there are a handful of them (see openFewLazyMatches).
function filterReferenceEntries(from, to, terms, wholeWord) {
  const index = getReferenceIndex();
  const matches = makeTermsTest(terms, wholeWord);
  const show = new Uint8Array(to - from);
  for (let i = to - 1; i >= from; i--) {
    const el = index.elements[i];
    if (!show[i - from]) {
      const text = el.dataset.lazy ? lazyOwnText(el) : collectOwnReferenceText(el).toLowerCase();
      if (matches(text)) show[i - from] = 1;
    }
    if (show[i - from] && index.parents[i] >= from) show[index.parents[i] - from] = 1;
  }

  const matchedLazy = [];
  for (let i = from; i < to; i++) {
    const el = index.elements[i];
    const visible = show[i - from] === 1;
    if (el.classList.contains('search-hidden') === visible) el.classList.toggle('search-hidden', !visible);
    if (!visible) continue;
    if (el.dataset.lazy) matchedLazy.push(el);
    else if (!el.open) el.open = true;
  }
  openFewLazyMatches(matchedLazy);
}

// Re-filters every dropdown found underneath "scopeEl" (NOT including
// scopeEl itself, so a per-dropdown search box never hides the very
// dropdown it lives inside) for the given query. Clearing the query
// simply reveals every dropdown in scope again — it doesn't try to
// restore whatever finer-grained state existed before the search started.
function performScopedSearch(scopeEl, rawQuery, wholeWord) {
  const terms = parseReferenceSearchTerms(rawQuery);

  clearHighlightsWithin(scopeEl);

  if (terms.length === 0) {
    lastHighlight = null;
    showAllWithin(scopeEl);
    updateScrollNav();
    return;
  }

  const index = getReferenceIndex();
  const position = index.positions.get(scopeEl);
  if (position !== undefined) filterReferenceEntries(position + 1, index.ends[position], terms, wholeWord);

  highlightMatchesWithin(scopeEl, terms, wholeWord);
  updateScrollNav();
}

// Re-filters the WHOLE Reference panel for the main search box's
// current value. Clearing the box removes the filter and restores
// whatever was open/closed before the search started.
function performReferenceSearch(rawQuery) {
  const terms = parseReferenceSearchTerms(rawQuery);
  const wholeWord = getSearchModeFor(document.getElementById('referenceSearchMode')) === 'whole';

  clearReferenceHighlights();

  if (terms.length === 0) {
    lastHighlight = null;
    if (openIdsBeforeSearch) setOpenReferenceIds(openIdsBeforeSearch);
    showAllWithin(document.querySelector('.lookup-panel'));
    referenceSearchActive = false;
    openIdsBeforeSearch = null;
    updateScrollNav();
    return;
  }

  if (!referenceSearchActive) openIdsBeforeSearch = getOpenReferenceIds();
  referenceSearchActive = true;

  filterReferenceEntries(0, getReferenceIndex().elements.length, terms, wholeWord);

  highlightReferenceMatches(terms, wholeWord);
  updateScrollNav();
}

// ---- WHEN A SEARCH RUNS ----
// Not after every letter, but once you pause typing. A single letter matches almost everything, so it waits a
// little longer for a second one. Enter searches at once, and so does emptying the box.
const SEARCH_DELAY_MS = 160;
const SEARCH_DELAY_SHORT_MS = 450;
const pendingSearches = new Set();

function cancelPendingSearches() {
  pendingSearches.forEach((timer) => clearTimeout(timer));
  pendingSearches.clear();
}

function runSearchWhileTyping(input, runSearch) {
  let timer = null;
  const stopWaiting = () => {
    clearTimeout(timer);
    pendingSearches.delete(timer);
    timer = null;
  };
  input.addEventListener('input', () => {
    stopWaiting();
    const length = input.value.trim().length;
    if (length === 0) {
      runSearch();
      return;
    }
    timer = setTimeout(() => {
      stopWaiting();
      runSearch();
    }, length === 1 ? SEARCH_DELAY_SHORT_MS : SEARCH_DELAY_MS);
    pendingSearches.add(timer);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || timer === null) return;
    stopWaiting();
    runSearch();
  });
}

// ---- PER-DROPDOWN SEARCH BARS ----
// Injects a small "Search within '<title>'" box (with its own Partial
// word / Whole word selector, defaulting to Partial) at the very top
// of EVERY dropdown's body in the Reference pane — top-level ones like
// Rules as well as every nested one (an individual spell, a single
// glossary term, a lore entry, a Rules sub-entry like Cover, and so
// on). This is entirely generic: it just walks whatever <details>
// elements already exist in the DOM after the data-driven sections
// have rendered, so a brand-new dropdown added later (by hand or via a
// new data file) automatically gets one too — nothing here needs to
// know what's inside any of them.
function addSearchBarTo(detailsEl) {
  const summaryEl = detailsEl.querySelector(':scope > summary');
  const bodyEl = detailsEl.querySelector(':scope > .dropdown-body, :scope > .condition-body');
  if (!summaryEl || !bodyEl) return;
  if (bodyEl.querySelector(':scope > .dropdown-search-row')) return; // already has one

  const title = summaryEl.textContent.trim();

  const row = document.createElement('div');
  row.className = 'dropdown-search-row';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'dropdown-search-input';
  input.placeholder = 'Search within "' + title + '"';

  const select = document.createElement('select');
  select.className = 'dropdown-search-mode';
  const optPartial = document.createElement('option');
  optPartial.value = 'partial';
  optPartial.textContent = 'Partial word';
  optPartial.selected = true;
  const optWhole = document.createElement('option');
  optWhole.value = 'whole';
  optWhole.textContent = 'Whole word';
  select.appendChild(optPartial);
  select.appendChild(optWhole);

  row.appendChild(input);
  row.appendChild(select);
  bodyEl.insertBefore(row, bodyEl.firstChild);

  // Monster stat blocks also get an "Add to combat" row right under the search bar.
  addCombatRowTo(detailsEl, bodyEl, row);

  const runSearch = () => {
    performScopedSearch(detailsEl, input.value, getSearchModeFor(select) === 'whole');
  };

  runSearchWhileTyping(input, runSearch);
  select.addEventListener('change', runSearch);

  // Typing/clicking inside the search row shouldn't be treated as a
  // click on the <summary> that closes the dropdown.
  row.addEventListener('click', (e) => e.stopPropagation());
}

function initDropdownSearchBars() {
  // A lazy dropdown gets its search box when it is filled (see fillLazyEntry).
  document.querySelectorAll('.lookup-panel details').forEach((detailsEl) => {
    if (!detailsEl.dataset.lazy) addSearchBarTo(detailsEl);
  });
}

// ---- ADD A MONSTER TO COMBAT (button under each stat block's search bar) ----
// Every monster dropdown (any <details> whose id starts with "monster-")
// automatically gets a yellow "Add to combat" button, plus "Initiative
// advantage" and "Initiative disadvantage" checkboxes, placed directly
// under its search bar (see addSearchBarTo above, which calls
// addCombatRowTo). Pressing the button rolls the monster's initiative
// (d20 + the Initiative modifier printed on its stat block, or with
// advantage/disadvantage if one of the checkboxes is ticked) and puts the
// monster into the turn order. At most one of the two checkboxes can be
// ticked at a time.

// Turns text like "+2", "-1", "−1" (real minus sign), "5" into a number.
// Returns null if there is no number to read.
function parseSignedNumber(text) {
  const match = /([+\-\u2212\u2013])?\s*(\d+)/.exec(String(text));
  if (!match) return null;
  const value = parseInt(match[2], 10);
  return match[1] === '-' || match[1] === '\u2212' || match[1] === '\u2013' ? -value : value;
}

// Reads a monster's initiative modifier from its stat block. First choice
// is the "Initiative +2 (12)" line; if a stat block has no such line, the
// Dexterity modifier from its ability table is used instead; if neither is
// found, the modifier is 0.
function readInitiativeModifier(statBlockEl) {
  if (!statBlockEl) return 0;

  const labels = statBlockEl.querySelectorAll('p > strong');
  for (const label of labels) {
    if (label.textContent.trim() !== 'Initiative') continue;
    const lineMatch = /Initiative\s*([+\-\u2212\u2013]?\s*\d+)/.exec(label.parentElement.textContent);
    if (lineMatch) {
      const value = parseSignedNumber(lineMatch[1]);
      if (value !== null) return value;
    }
  }

  const headers = statBlockEl.querySelectorAll('.stat-abilities tbody th');
  for (const header of headers) {
    if (header.textContent.trim() !== 'Dex') continue;
    const scoreCell = header.nextElementSibling;
    const modCell = scoreCell ? scoreCell.nextElementSibling : null;
    const value = modCell ? parseSignedNumber(modCell.textContent) : null;
    if (value !== null) return value;
  }

  return 0;
}

// Rolls the d20 for an initiative roll. mode is 'normal', 'advantage', or
// 'disadvantage'. Returns { die, rolls }: the die that counts, and every
// die that was rolled (two for advantage/disadvantage, one otherwise).
function rollInitiativeD20(mode) {
  const first = rollDie(20);
  if (mode !== 'advantage' && mode !== 'disadvantage') {
    return { die: first, rolls: [first] };
  }
  const second = rollDie(20);
  const die = mode === 'advantage' ? Math.max(first, second) : Math.min(first, second);
  return { die: die, rolls: [first, second] };
}

// Works out the name for a monster being added to the turn order. The first
// copy keeps its plain name. When a second copy is added, the first one is
// renamed "<name> 1" and the new one becomes "<name> 2", and so on, so
// several of the same monster can be in the list at once.
function claimCombatantName(baseName) {
  const pattern = new RegExp('^' + escapeRegex(baseName) + '(?: (\\d+))?$', 'i');
  const matches = combatants.filter((c) => pattern.test(c.name));
  if (matches.length === 0) return baseName;

  const usedNumbers = new Set();
  const unnumbered = [];
  matches.forEach((c) => {
    const found = pattern.exec(c.name);
    if (found[1]) usedNumbers.add(parseInt(found[1], 10));
    else unnumbered.push(c);
  });

  const takeLowestFreeNumber = () => {
    let n = 1;
    while (usedNumbers.has(n)) n += 1;
    usedNumbers.add(n);
    return n;
  };

  unnumbered.forEach((c) => {
    c.name = c.name + ' ' + takeLowestFreeNumber();
  });
  return baseName + ' ' + takeLowestFreeNumber();
}

// Rolls initiative for one monster and adds it to the turn order.
function addMonsterToCombat(detailsEl, mode) {
  const summaryEl = detailsEl.querySelector(':scope > summary');
  const statBlockEl = detailsEl.querySelector('.stat-block');
  const baseName = (detailsEl.dataset.combatName || (summaryEl ? summaryEl.textContent : detailsEl.id)).trim();

  const modifier = readInitiativeModifier(statBlockEl);
  const roll = rollInitiativeD20(mode);
  const total = roll.die + modifier;

  pushUndoSnapshot();
  const name = claimCombatantName(baseName);
  combatants.push(
    makeCombatant(name, total, {
      statBlockId: detailsEl.id,
      ac: readStatBlockNumber(statBlockEl, 'AC'),
      hp: readStatBlockNumber(statBlockEl, 'HP')
    })
  );
  render();

  let rollText;
  if (mode === 'advantage') rollText = 'advantage: ' + roll.rolls.join(', ') + ' \u2192 ' + roll.die;
  else if (mode === 'disadvantage') rollText = 'disadvantage: ' + roll.rolls.join(', ') + ' \u2192 ' + roll.die;
  else rollText = 'd20: ' + roll.die;
  const modText = modifier === 0 ? '' : modifier > 0 ? ' + ' + modifier : ' - ' + Math.abs(modifier);

  showToast(name + ' added to combat \u2014 initiative ' + total + ' (' + rollText + modText + ')', 4000);
}

// Builds the "Add to combat" row and puts it directly after the search bar
// (afterEl) in a monster dropdown's body. Does nothing for any dropdown
// that isn't an individual monster, and never adds a second row.
function addCombatRowTo(detailsEl, bodyEl, afterEl) {
  if (!detailsEl.id || detailsEl.id.indexOf('monster-') !== 0) return;
  if (bodyEl.querySelector(':scope > .add-to-combat-row')) return;

  const row = document.createElement('div');
  row.className = 'add-to-combat-row';

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn-primary add-to-combat-btn';
  button.textContent = 'Add to combat';

  const advLabel = document.createElement('label');
  advLabel.className = 'mob-check';
  const advInput = document.createElement('input');
  advInput.type = 'checkbox';
  advLabel.appendChild(advInput);
  advLabel.appendChild(document.createTextNode(' Initiative advantage'));

  const disLabel = document.createElement('label');
  disLabel.className = 'mob-check';
  const disInput = document.createElement('input');
  disInput.type = 'checkbox';
  disLabel.appendChild(disInput);
  disLabel.appendChild(document.createTextNode(' Initiative disadvantage'));

  // Only one of the two checkboxes can be ticked at a time.
  advInput.addEventListener('change', () => {
    if (advInput.checked) disInput.checked = false;
  });
  disInput.addEventListener('change', () => {
    if (disInput.checked) advInput.checked = false;
  });

  button.addEventListener('click', () => {
    const mode = advInput.checked ? 'advantage' : disInput.checked ? 'disadvantage' : 'normal';
    addMonsterToCombat(detailsEl, mode);
  });

  // Clicking inside the row shouldn't count as a click on anything beneath it.
  row.addEventListener('click', (e) => e.stopPropagation());

  row.appendChild(button);
  row.appendChild(advLabel);
  row.appendChild(disLabel);
  bodyEl.insertBefore(row, afterEl.nextSibling);
}

// ---- STAT BLOCK PANEL (in the Combat pane, under the turn order and dice rollers) ----
// Every combatant that was added from a monster's stat block remembers which
// stat block that was (its "statBlockId", the monster's dropdown id). That
// link is by id, not by name, so renaming the combatant never breaks it.
// Whenever one or more combatants are selected in the turn order, the stat
// blocks they are linked to are shown in the panel under the turn order.

let combatStatBlockKey = ''; // which stat blocks are currently shown, so nothing is rebuilt needlessly

function getMonsterTitle(id) {
  const el = document.getElementById(id);
  const summaryEl = el ? el.querySelector(':scope > summary') : null;
  return summaryEl ? summaryEl.textContent.trim() : id;
}

// ---- STAT BLOCKS IN THE COMBAT PANE: ONE PER SELECTED COMBATANT ----
// Every selected combatant that was added from a stat block gets its own copy of that stat block
// (with a gap between them), followed by that combatant's own row(s) of checkboxes (see further down).

function getCombatStatBlockEntries() {
  return sortedCombatants().filter((c) => selectedIds.has(c.id) && c.statBlockId && lazyEntryHtml.has(c.statBlockId));
}

// A short text that changes whenever something shown in the panel changes (who is selected, their names,
// their checkboxes), so the panel is only rebuilt when it has to be.
function computeCombatStatBlockKey() {
  return getCombatStatBlockEntries()
    .map((c) => [c.id, c.name, c.statBlockId, JSON.stringify(c.counters || {})].join('~'))
    .join('|');
}

function buildCombatStatBlockEntryHtml(c) {
  const monsterTitle = getMonsterTitle(c.statBlockId);
  const baseName = String(c.name).replace(/\s+\d+$/, '').trim().toLowerCase();
  const showTitle = baseName !== monsterTitle.toLowerCase() && String(c.name).trim().toLowerCase() !== monsterTitle.toLowerCase();
  // "Goblin 1 (2014)" instead of "Goblin 1 (Goblin (2014))"
  const titleNote = monsterTitle.toLowerCase().indexOf(baseName + ' (') === 0 ? monsterTitle.slice(baseName.length + 1) : '(' + monsterTitle + ')';
  const heading = escapeHtml(c.name) + (showTitle ? ' <span class="combat-statblock-monster">' + escapeHtml(titleNote) + '</span>' : '');
  return (
    '<div class="combat-statblock-entry" data-combatant-id="' + escapeHtml(c.id) + '">' +
    '<h4 data-combatant-id="' + escapeHtml(c.id) + '" data-statblock-id="' + escapeHtml(c.statBlockId) + '">' + heading + '</h4>' +
    lazyEntryHtml.get(c.statBlockId) +
    buildCounterPanelHtml(c) +
    '</div>'
  );
}

function renderCombatStatBlocks() {
  const panel = document.getElementById('combatStatBlockPanel');
  const body = document.getElementById('combatStatBlockBody');
  if (!panel || !body) return;

  const entries = getCombatStatBlockEntries();
  const key = computeCombatStatBlockKey();
  if (key === combatStatBlockKey) return;
  combatStatBlockKey = key;

  if (entries.length === 0) {
    panel.classList.add('hidden');
    body.innerHTML = '';
    clearReferencePopups();
    return;
  }

  body.innerHTML = entries.map(buildCombatStatBlockEntryHtml).join('');
  enrichStatBlocks(body);
  enrichCounterLabels(body);
  panel.classList.remove('hidden');
}

// ---- LIMITED-USE CHECKBOXES (under each stat block in the Combat pane) ----
// A ticked box means "used". What gets boxes is worked out automatically from the stat block's text
// (see the reader above). Each combatant remembers its own ticks in combatant.counters, so they are saved
// with the page, with Undo, and with saved encounters.

let counterGroupCache = new Map(); // stat block id -> its list of checkbox rows
let counterSpellIndex = null;      // the spell names found in the Spells section, so spell lists can be read

function getCounterSpellIndex() {
  if (!counterSpellIndex) {
    const names = [];
    document.querySelectorAll('details[id^="spell-"]').forEach((el) => {
      if (el.id.indexOf('spell-school-') === 0) return;
      const summaryEl = el.querySelector(':scope > summary');
      if (summaryEl) names.push(summaryEl.textContent.trim());
    });
    counterSpellIndex = scMakeSpellIndex(names);
  }
  return counterSpellIndex;
}

// Works out the checkbox rows of a stat block from its HTML (no caching).
function computeCounterGroups(html) {
  const reactions = scReactionCount(html);
  return [
    { key: 'reactions', kind: 'reaction', label: reactions > 1 ? 'Reactions' : 'Reaction', count: reactions, usedByDefault: 0, tag: '' }
  ].concat(scExtractGroups(html, getCounterSpellIndex()));
}

// Every stat block gets a Reaction row first (one box, or as many as the stat block says it has).
function getCounterGroups(statBlockId) {
  let groups = counterGroupCache.get(statBlockId);
  if (!groups) {
    groups = computeCounterGroups(lazyEntryHtml.get(statBlockId) || '');
    counterGroupCache.set(statBlockId, groups);
  }
  return groups;
}

// The ticks a row starts with (for example 5 Legendary Resistance boxes where 1 only counts in the lair:
// the last box starts ticked).
function getCounterDefaultState(group) {
  const state = [];
  for (let i = 0; i < group.count; i++) state.push(i >= group.count - group.usedByDefault);
  return state;
}

function getCounterState(combatant, group) {
  const state = getCounterDefaultState(group);
  const saved = combatant.counters && combatant.counters[group.key];
  if (Array.isArray(saved)) {
    for (let i = 0; i < state.length; i++) {
      if (typeof saved[i] === 'boolean') state[i] = saved[i];
    }
  }
  return state;
}

function buildCounterPanelHtml(c) {
  const groups = getCounterGroups(c.statBlockId);
  let rows = '';
  groups.forEach((g) => {
    const state = getCounterState(c, g);
    const boxes = state
      .map(
        (used, i) =>
          '<input type="checkbox" class="counter-box" data-key="' + escapeHtml(g.key) + '" data-index="' + i + '"' +
          (used ? ' checked' : '') +
          ' aria-label="' + escapeHtml(g.label) + ' ' + (i + 1) + '" />'
      )
      .join('');
    rows +=
      '<div class="counter-row" data-kind="' + escapeHtml(g.kind) + '"><span class="counter-label">' + escapeHtml(g.label) +
      (g.tag ? ' <span class="counter-tag">' + escapeHtml(g.tag) + '</span>' : '') +
      '</span><span class="counter-boxes">' + boxes + '</span></div>';
  });
  return (
    '<div class="counter-panel" data-combatant-id="' + escapeHtml(c.id) + '">' +
    '<div class="counter-head">' +
    '<button type="button" class="btn-secondary counter-reset-btn">Reset boxes</button></div>' +
    rows +
    '</div>'
  );
}

// The spell names in the labels of the spell rows of the ability-use checkboxes ("Dimension Door" of
// "Dimension Door 1/Day") lead to the spell, like the spell names in the stat block itself. "Recharge 5-6" in
// any other label rolls the d6, like it does in the stat block.
function enrichCounterLabels(root) {
  const index = getStatRefIndex();
  const spellIndex = { targets: index.targets, regex: index.spellRegex };
  const rechargeOnly = { targets: index.targets, regex: null };
  root.querySelectorAll('.counter-row .counter-label').forEach((labelEl) => {
    const rowIndex = labelEl.parentElement.dataset.kind === 'spell' ? spellIndex : rechargeOnly;
    const walker = document.createTreeWalker(labelEl, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let node;
    while ((node = walker.nextNode())) nodes.push(node);
    nodes.forEach((n) => {
      if (!n.nodeValue || !n.nodeValue.trim()) return;
      if (n.parentElement && n.parentElement.closest('.counter-tag, .stat-click')) return;
      enrichTextNode(n, rowIndex, false, true);
    });
  });
}

// Pressing "Next combatant" or "Next monster" gives that combatant its reaction back.
function resetReactionBoxes(combatant) {
  if (combatant && combatant.counters && combatant.counters.reactions) delete combatant.counters.reactions;
}

function handleCounterBoxChange(box) {
  const panelEl = box.closest('.counter-panel');
  const rowEl = box.closest('.counter-row');
  if (!panelEl || !rowEl) return;
  const combatant = combatants.find((c) => c.id === panelEl.dataset.combatantId);
  if (!combatant) return;
  if (!combatant.counters) combatant.counters = {};
  combatant.counters[box.dataset.key] = Array.from(rowEl.querySelectorAll('.counter-box')).map((b) => b.checked);
  combatStatBlockKey = computeCombatStatBlockKey(); // the boxes on screen are already up to date: no rebuild needed
  save();
}

async function handleCounterReset(button) {
  const panelEl = button.closest('.counter-panel');
  if (!panelEl) return;
  const combatant = combatants.find((c) => c.id === panelEl.dataset.combatantId);
  if (!combatant) return;
  const confirmed = await confirmAction('Reset all checkboxes for ' + combatant.name + '?', 'Reset');
  if (!confirmed) return;
  delete combatant.counters;
  combatStatBlockKey = '';
  renderCombatStatBlocks();
  save();
}

// ---- ENCOUNTER BALANCE (the yellow button under the turn order) ----
// A window that compares the monsters in the turn order with the party. A combatant stands for one TYPE of monster, so
// each combatant remembers how many of it there are (combatant.count; not there = 1) and whether it fights on the
// players' side (combatant.ally). Both are part of the combatant, so Undo, saved encounters, export and import keep
// them. Allies fight the enemies, so they are subtracted from the sum.

const BALANCE_CR_XP = {
  0: 10, 0.125: 25, 0.25: 50, 0.5: 100, 1: 200, 2: 450, 3: 700, 4: 1100, 5: 1800, 6: 2300, 7: 2900, 8: 3900, 9: 5000, 10: 5900,
  11: 7200, 12: 8400, 13: 10000, 14: 11500, 15: 13000, 16: 15000, 17: 18000, 18: 20000, 19: 22000, 20: 25000, 21: 33000,
  22: 41000, 23: 50000, 24: 62000, 25: 75000, 26: 90000, 27: 105000, 28: 120000, 29: 135000, 30: 155000
};

// perPlayer: one line per level (1 to 20), with the budget of ONE player for each difficulty.
const BALANCE_RULES = {
  mcdm: {
    label: 'Flee, Mortals!',
    unit: 'CR',
    names: ['Easy', 'Standard', 'Hard'],
    perPlayer: [
      [0.125, 0.125, 0.25], [0.125, 0.25, 0.5], [0.25, 0.5, 0.75], [0.5, 0.75, 1], [1, 1.5, 2.5],
      [1.5, 2, 3], [2, 2.5, 3.5], [2.5, 3, 4], [3, 3.5, 4.5], [3.5, 4, 5],
      [4, 4.5, 5.5], [4.5, 5, 6], [5, 5.5, 6.5], [5.5, 6, 7], [6, 6.5, 7.5],
      [6.5, 7, 8], [7, 7.5, 8.5], [7.5, 8, 9], [8, 8.5, 9.5], [8.5, 9, 10]
    ],
    highestCr: [1, 3, 4, 6, 8, 9, 10, 12, 13, 15, 16, 17, 19, 20, 22, 24, 25, 26, 28, 30]
  },
  dnd2024: {
    label: 'D&D 2024',
    unit: 'XP',
    names: ['Low', 'Moderate', 'High'],
    perPlayer: [
      [50, 75, 100], [100, 150, 200], [150, 225, 400], [250, 375, 500], [500, 750, 1100],
      [600, 1000, 1400], [750, 1300, 1700], [1000, 1700, 2100], [1300, 2000, 2600], [1600, 2300, 3100],
      [1900, 2900, 4100], [2200, 3700, 4700], [2600, 4200, 5400], [2900, 4900, 6200], [3300, 5400, 7800],
      [3800, 6100, 9800], [4500, 7200, 11700], [5000, 8700, 14200], [5500, 10700, 17200], [6400, 13200, 22000]
    ]
  },
  dnd2014: {
    label: 'D&D 2014',
    unit: 'adjusted XP',
    names: ['Easy', 'Medium', 'Hard', 'Deadly'],
    perPlayer: [
      [25, 50, 75, 100], [50, 100, 150, 200], [75, 150, 225, 400], [125, 250, 375, 500], [250, 500, 750, 1100],
      [300, 600, 900, 1400], [350, 750, 1100, 1700], [450, 900, 1400, 2100], [550, 1100, 1600, 2400], [600, 1200, 1900, 2800],
      [800, 1600, 2400, 3600], [1000, 2000, 3000, 4500], [1100, 2200, 3400, 5100], [1250, 2500, 3800, 5700], [1400, 2800, 4300, 6400],
      [1600, 3200, 4800, 7200], [2000, 3900, 5900, 8800], [2100, 4200, 6300, 9500], [2400, 4900, 7300, 10900], [2800, 5700, 8500, 12700]
    ]
  }
};

const BALANCE_COLORS = ['#55703f', '#8f8a35', '#b9862c', '#b3552c', '#8f2a2a'];

let balanceUndoTaken = false; // one Undo step covers everything changed while the window was open

// How many of this monster there are.
function getMonsterCount(combatant) {
  const count = combatant ? combatant.count : 1;
  return typeof count === 'number' && count >= 1 ? Math.floor(count) : 1;
}

// A combatant with a stat block that fights on the players' side.
function isAlly(combatant) {
  return !!(combatant && combatant.ally === true && combatantHasStatBlock(combatant));
}

function readBalanceNumber(value, max) {
  const n = Math.floor(Number(value));
  return value !== '' && value !== null && n >= 1 ? Math.min(n, max) : null;
}

function readBalanceState(saved) {
  const data = saved && typeof saved === 'object' ? saved : {};
  return {
    players: readBalanceNumber(data.players === undefined ? null : data.players, 20),
    level: readBalanceNumber(data.level === undefined ? null : data.level, 20),
    rules: BALANCE_RULES.hasOwnProperty(data.rules) ? data.rules : 'mcdm'
  };
}

// The CR and XP of a combatant's stat block: { text: '1/4', cr: 0.25, xp: 50 }, or null if it has no CR.
function getCombatantCr(combatant) {
  const line = /<strong>(?:CR|Challenge)<\/strong>([\s\S]*?)<\/p>/.exec(lazyEntryHtml.get(combatant.statBlockId) || '');
  if (!line) return null;
  const text = line[1].replace(/<[^>]*>/g, '').replace('\u215b', '1/8').replace('\u00bc', '1/4').replace('\u00bd', '1/2');
  const crMatch = /^[\s:]*(\d+)(?:\s*\/\s*(\d+)|(\.\d+))?/.exec(text);
  if (!crMatch) return null;
  const cr = crMatch[2] ? Number(crMatch[1]) / Number(crMatch[2]) : Number(crMatch[1] + (crMatch[3] || ''));
  const xpMatch = /XP\s*([\d,]+)/.exec(text) || /([\d,]+)\s*XP/.exec(text);
  const xp = xpMatch ? parseInt(xpMatch[1].replace(/,/g, ''), 10) : BALANCE_CR_XP[cr] || 0;
  const fractions = { 0.125: '1/8', 0.25: '1/4', 0.5: '1/2' };
  return { text: fractions[cr] || String(cr), cr: cr, xp: xp };
}

// 2014 only: the XP is multiplied by how many monsters there are, and a small or large party moves one step.
function getBalanceMultiplier(monsterCount, players) {
  const steps = [0.5, 1, 1.5, 2, 2.5, 3, 4, 5];
  let step = monsterCount <= 1 ? 1 : monsterCount === 2 ? 2 : monsterCount <= 6 ? 3 : monsterCount <= 10 ? 4 : monsterCount <= 14 ? 5 : 6;
  if (players < 3) step += 1;
  else if (players > 5) step -= 1;
  return steps[step];
}

// foes and allies = [{ cr, xp, count }]. The allies are subtracted from the foes, but never below 0. In 2014 that happens
// before the multiplier, which depends on the number of foes: equal sides then cancel out. Returns { spent, sum (how
// spent was worked out, as text, when there are allies), starts, index, verdict }: starts = where each box of the scale
// begins (the first one, at 0, is under the lowest difficulty), index = the box this encounter is in.
function computeBalance(rulesKey, players, level, foes, allies) {
  const rules = BALANCE_RULES[rulesKey];
  const limits = rules.perPlayer[level - 1].map((n) => n * players);
  const field = rulesKey === 'mcdm' ? 'cr' : 'xp';
  const add = (list) => list.reduce((total, c) => total + c[field] * c.count, 0);
  const against = add(foes);
  const helping = add(allies || []);
  const multiplier = rulesKey === 'dnd2014' ? getBalanceMultiplier(foes.reduce((total, foe) => total + foe.count, 0), players) : 1;
  let spent = Math.max(0, against - helping) * multiplier;
  if (rulesKey === 'dnd2014') spent = Math.floor(spent);
  let sum = '';
  if (helping > 0) {
    sum = formatBalanceNumber(against) + ' \u2212 ' + formatBalanceNumber(helping);
    if (multiplier !== 1) sum = '(' + sum + ') \u00d7 ' + multiplier;
    sum += ' = ' + formatBalanceNumber((against - helping) * multiplier).replace('-', '\u2212');
  }

  // Flee, Mortals! and 2024 have no name for what lies far above their highest difficulty.
  const starts = [0].concat(limits);
  const top = limits[limits.length - 1];
  if (rulesKey === 'mcdm') starts.push(top + (top - limits[limits.length - 2]) / 2);
  else if (rulesKey === 'dnd2024') starts.push(top * 1.5);

  let index = 0;
  starts.forEach((start, i) => {
    if (spent >= start) index = i;
  });
  let verdict = rules.names[index - 1];
  if (index === 0) verdict = 'Below ' + rules.names[0];
  else if (index > rules.names.length) verdict = 'Beyond ' + rules.names[rules.names.length - 1];
  return { spent: spent, sum: sum, starts: starts, index: index, verdict: verdict };
}

function formatBalanceNumber(n) {
  return (Math.round(n * 1000) / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 });
}

function getBalanceCombatants() {
  return sortedCombatants().filter(combatantHasStatBlock);
}

function renderBalanceMonsters() {
  const box = document.getElementById('balanceMonsters');
  const list = getBalanceCombatants();
  if (list.length === 0) {
    box.innerHTML = '<p class="saved-empty">There are no monsters in the turn order.</p>';
    return;
  }
  box.innerHTML =
    '<div class="balance-row balance-head"><span>Monster</span><span>CR</span><span>Number</span><span>Ally</span></div>' +
    list
      .map((c) => {
        const cr = getCombatantCr(c);
        const name = escapeHtml(c.name);
        return (
          '<div class="balance-row' + (isAlly(c) ? ' is-ally' : '') + '" data-id="' + escapeHtml(c.id) + '">' +
          '<span title="' + name + '">' + name + '</span>' +
          '<span class="balance-cr">' + (cr ? cr.text : '\u2013') + '</span>' +
          '<span class="balance-count">' +
          '<button type="button" class="round-btn" data-step="-1" aria-label="One ' + name + ' fewer">\u2212</button>' +
          '<input type="number" min="1" max="999" value="' + getMonsterCount(c) + '" aria-label="Number of ' + name + '" />' +
          '<button type="button" class="round-btn" data-step="1" aria-label="One ' + name + ' more">+</button></span>' +
          '<input type="checkbox" class="balance-ally"' + (c.ally === true ? ' checked' : '') + ' aria-label="' + name + ' is an ally" />' +
          '</div>'
        );
      })
      .join('');
}

function renderBalanceResult() {
  const result = document.getElementById('balanceResult');
  const players = balanceState.players;
  const level = balanceState.level;
  const highest = level && balanceState.rules === 'mcdm' ? BALANCE_RULES.mcdm.highestCr[level - 1] : null;

  const foes = [];
  const allies = [];
  const tooStrong = [];
  getBalanceCombatants().forEach((c) => {
    const cr = getCombatantCr(c);
    const over = !!(cr && highest !== null && !isAlly(c) && cr.cr > highest);
    if (over) tooStrong.push(c.name + ' (CR ' + cr.text + ')');
    const row = Array.from(document.querySelectorAll('#balanceMonsters .balance-row[data-id]')).find((el) => el.dataset.id === c.id);
    if (row) row.querySelector('.balance-cr').classList.toggle('balance-over', over);
    if (cr) (isAlly(c) ? allies : foes).push({ cr: cr.cr, xp: cr.xp, count: getMonsterCount(c) });
  });

  if (!players || !level || foes.length === 0) {
    result.innerHTML = '';
    return;
  }

  const rules = BALANCE_RULES[balanceState.rules];
  const main = computeBalance(balanceState.rules, players, level, foes, allies);

  // The scale: one box per difficulty, all equally wide, so close limits never touch each other. The box this
  // encounter is in is lit up, and the white line shows how far into that box it is.
  const names = ['Below ' + rules.names[0]].concat(rules.names, main.starts.length > rules.names.length + 1 ? ['Beyond ' + rules.names[rules.names.length - 1]] : []);
  const boxes = names.map((name, i) => {
    const from = main.starts[i];
    const to = i + 1 < main.starts.length ? main.starts[i + 1] : from * 1.5;
    const into = to > from ? Math.min(1, (main.spent - from) / (to - from)) : 0;
    return (
      '<div class="balance-box-step' + (i === main.index ? ' active' : '') + '" style="--step-color: ' + BALANCE_COLORS[i] + '">' +
      '<span class="balance-strip">' + (i === main.index ? '<i style="left: ' + Math.round(20 + into * 960) / 10 + '%"></i>' : '') + '</span>' +
      '<span>' + name + '</span>' +
      '<span class="balance-from">' + (i === 0 ? 'under ' + formatBalanceNumber(main.starts[1]) : 'from ' + formatBalanceNumber(from)) + '</span></div>'
    );
  });

  const others = Object.keys(BALANCE_RULES)
    .filter((key) => key !== balanceState.rules)
    .map((key) => {
      const other = computeBalance(key, players, level, foes, allies);
      return escapeHtml(BALANCE_RULES[key].label) + ': ' + other.verdict + ' (' + formatBalanceNumber(other.spent) + ' ' + BALANCE_RULES[key].unit + ')';
    });

  result.innerHTML =
    '<div class="balance-verdict"><strong>' + main.verdict + '</strong><span>' + (main.sum || formatBalanceNumber(main.spent)) + ' ' + rules.unit +
    (highest !== null ? ' \u00b7 highest allowed CR: ' + highest : '') +
    '</span></div>' +
    (tooStrong.length > 0
      ? '<p class="balance-warning">\u26a0 Above the highest allowed CR of ' + highest + ': ' + escapeHtml(tooStrong.join(', ')) + '</p>'
      : '') +
    '<div class="balance-scale">' + boxes.join('') + '</div>' +
    '<div class="balance-others">' + others.join(' \u00b7 ') + '</div>';
}

function openEncounterBalance() {
  balanceUndoTaken = false;
  document.getElementById('balanceRules').value = balanceState.rules;
  document.getElementById('balancePlayers').value = balanceState.players || '';
  document.getElementById('balanceLevel').value = balanceState.level || '';
  renderBalanceMonsters();
  renderBalanceResult();
  document.getElementById('balanceOverlay').classList.remove('hidden');
  const first = document.getElementById(balanceState.players ? 'balanceCloseBtn' : 'balancePlayers');
  first.focus();
}

function closeEncounterBalance() {
  document.getElementById('balanceOverlay').classList.add('hidden');
  document.getElementById('balanceBtn').focus();
}

// Changes one combatant from the window. change() returns nothing; it edits the combatant it is given.
function changeBalanceCombatant(id, change) {
  const combatant = combatants.find((c) => c.id === id);
  if (!combatant) return null;
  if (!balanceUndoTaken) {
    pushUndoSnapshot();
    balanceUndoTaken = true;
  }
  change(combatant);
  save();
  return combatant;
}

function setMonsterCount(id, count) {
  const value = Math.min(999, Math.max(1, Math.floor(count) || 1));
  const current = combatants.find((c) => c.id === id);
  if (!current || getMonsterCount(current) === value) return value;
  changeBalanceCombatant(id, (c) => {
    if (value === 1) delete c.count;
    else c.count = value;
  });
  renderBalanceResult();
  return value;
}

function setupEncounterBalance() {
  const overlay = document.getElementById('balanceOverlay');
  const button = document.getElementById('balanceBtn');
  const monsters = document.getElementById('balanceMonsters');
  if (!overlay || !button || !monsters) return;

  button.addEventListener('click', openEncounterBalance);
  document.getElementById('balanceCloseBtn').addEventListener('click', closeEncounterBalance);
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) closeEncounterBalance();
  });
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeEncounterBalance();
  });
  // Clicking a number selects it, so typing replaces it.
  overlay.addEventListener('focusin', (e) => {
    if (e.target.type === 'number') setTimeout(() => e.target.select(), 0);
  });

  document.getElementById('balanceRules').addEventListener('change', (e) => {
    balanceState.rules = e.target.value;
    save();
    renderBalanceResult();
  });
  [['balancePlayers', 'players'], ['balanceLevel', 'level']].forEach(([id, field]) => {
    const input = document.getElementById(id);
    input.addEventListener('input', () => {
      balanceState[field] = readBalanceNumber(input.value, 20);
      save();
      renderBalanceResult();
    });
    input.addEventListener('change', () => {
      input.value = balanceState[field] || '';
    });
  });

  monsters.addEventListener('click', (e) => {
    const stepBtn = e.target.closest('[data-step]');
    if (!stepBtn) return;
    const input = stepBtn.parentElement.querySelector('input');
    input.value = setMonsterCount(stepBtn.closest('.balance-row').dataset.id, Number(input.value) + Number(stepBtn.dataset.step));
  });
  monsters.addEventListener('input', (e) => {
    if (e.target.type === 'number' && e.target.value !== '') setMonsterCount(e.target.closest('.balance-row').dataset.id, Number(e.target.value));
  });
  monsters.addEventListener('change', (e) => {
    const row = e.target.closest('.balance-row');
    if (e.target.type === 'number') {
      e.target.value = setMonsterCount(row.dataset.id, Number(e.target.value));
      return;
    }
    const ally = e.target.checked;
    changeBalanceCombatant(row.dataset.id, (c) => {
      if (ally) c.ally = true;
      else delete c.ally;
    });
    row.classList.toggle('is-ally', ally);
    refreshMonsterRows();
    renderBalanceResult();
  });
}

// ---- SAVED ENCOUNTERS ----
// "Save encounter" stores every combatant in the turn order (with initiative, AC, HP, hidden state and
// checkbox ticks) under a name, in this browser's local storage. In the Reference pane, "Saved Encounters"
// lists them; adding one puts its combatants back into the turn order (without clearing what is there).

const SAVED_ENCOUNTERS_KEY = 'dmScreenSavedEncounters';
let savedEncounters = []; // { id, name, savedAt, combatants: [...] }
let lastEncounterName = '';
let encounterIdCounter = 0;

function loadSavedEncounters() {
  try {
    const raw = localStorage.getItem(SAVED_ENCOUNTERS_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    savedEncounters = Array.isArray(data.encounters) ? data.encounters : [];
    savedEncounters.forEach((enc) => (enc.combatants || []).forEach(normalizeHpFields));
    lastEncounterName = typeof data.lastName === 'string' ? data.lastName : '';
    encounterIdCounter = savedEncounters.length;
  } catch (err) {
    console.warn('Could not load saved encounters:', err);
  }
}

function persistSavedEncounters(silent) {
  if (suspendSaving) return false;
  try {
    localStorage.setItem(SAVED_ENCOUNTERS_KEY, JSON.stringify({ encounters: savedEncounters, lastName: lastEncounterName }));
    return true;
  } catch (err) {
    if (!silent) showToast('Could not store the saved encounters in this browser');
    return false;
  }
}

function renderSavedEncounters() {
  const list = document.getElementById('savedEncountersList');
  if (!list) return;
  forgetReferenceIndex();
  if (savedEncounters.length === 0) {
    list.innerHTML = '<p class="saved-empty">No saved encounters yet. Press "Save encounter" to save the current turn order.</p>';
    return;
  }
  const sorted = [...savedEncounters].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  const removeButton = savedEncounters.some(isImportedEncounter)
    ? '<div class="imported-actions"><button type="button" class="btn-danger" data-enc-action="remove-imported">Remove all imported encounters</button></div>'
    : '';
  list.innerHTML = removeButton + sorted
    .map((enc) => {
      const members = [...enc.combatants]
        .sort((a, b) => b.initiative - a.initiative)
        .map((c) => {
          const bits = ['Init ' + c.initiative];
          if (typeof c.ac === 'number') bits.push('AC ' + c.ac);
          if (typeof c.hp === 'number') bits.push('HP ' + c.hp + (typeof c.maxHp === 'number' ? '/' + c.maxHp : ''));
          return '<li>' + escapeHtml(c.name) + (getMonsterCount(c) > 1 ? ' \u00d7 ' + getMonsterCount(c) : '') + (c.ally === true ? ' (ally)' : '') + (c.isHidden ? ' (hidden)' : '') + ' \u2014 ' + escapeHtml(bits.join(', ')) + '</li>';
        })
        .join('');
      const count = enc.combatants.length;
      return (
        '<details class="condition-dropdown saved-encounter" id="saved-encounter-' + escapeHtml(enc.id) + '">' +
        '<summary>' + escapeHtml(enc.name) + ' <span class="saved-encounter-count">(' + count + (count === 1 ? ' combatant' : ' combatants') + ')</span></summary>' +
        '<div class="condition-body">' +
        '<div class="saved-encounter-actions">' +
        '<button type="button" class="btn-primary" data-enc-action="load" data-enc-id="' + escapeHtml(enc.id) + '">Add to initiative order</button>' +
        '<button type="button" class="btn-secondary" data-enc-action="rename" data-enc-id="' + escapeHtml(enc.id) + '">Rename</button>' +
        '<button type="button" class="btn-danger" data-enc-action="delete" data-enc-id="' + escapeHtml(enc.id) + '">Delete</button>' +
        '</div>' +
        '<ul class="saved-encounter-members">' + members + '</ul>' +
        '</div>' +
        '</details>'
      );
    })
    .join('');
}

// Did this encounter come from an import? Imports mark their encounters. Older ones have no mark, but an import makes
// the encounter and all its combatants within the same moment; by hand, naming and saving always takes longer.
function isImportedEncounter(enc) {
  if (enc.imported !== undefined) return enc.imported === true;
  const madeAt = (id) => {
    const match = /^(?:enc|c)-(\d+)-\d+$/.exec(String(id));
    return match ? Number(match[1]) : NaN;
  };
  const together = (time) => Math.abs(enc.savedAt - time) < 500;
  return together(madeAt(enc.id)) && enc.combatants.length > 0 && enc.combatants.every((c) => together(madeAt(c.id)));
}

async function removeImportedEncounters() {
  const count = savedEncounters.filter(isImportedEncounter).length;
  if (count === 0) return;
  const own = savedEncounters.length - count;
  let question = count === 1 ? 'Remove the imported encounter?' : 'Remove all ' + count + ' imported encounters?';
  if (own > 0) question += ' The ' + (own === 1 ? 'one' : own) + ' you saved yourself ' + (own === 1 ? 'is' : 'are') + ' kept.';
  const confirmed = await confirmAction(question, 'Remove');
  if (!confirmed) return;
  savedEncounters = savedEncounters.filter((e) => !isImportedEncounter(e));
  persistSavedEncounters();
  renderSavedEncounters();
  showToast(count === 1 ? 'Removed 1 imported encounter' : 'Removed ' + count + ' imported encounters');
}

// A small pop-up with a text box. Resolves with the text, or null if cancelled.
function showTextPrompt(message, defaultValue, confirmLabel) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('modalOverlay');
    const messageEl = document.getElementById('modalMessage');
    const buttonsEl = document.getElementById('modalButtons');

    messageEl.textContent = message;
    buttonsEl.innerHTML = '';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'modal-input';
    input.value = defaultValue || '';
    messageEl.insertAdjacentElement('afterend', input);

    const finish = (value) => {
      input.remove();
      overlay.classList.add('hidden');
      resolve(value);
    };

    const okBtn = document.createElement('button');
    okBtn.textContent = confirmLabel || 'OK';
    okBtn.className = 'btn-primary';
    okBtn.addEventListener('click', () => finish(input.value));
    const cancelBtn = document.createElement('button');
    cancelBtn.textContent = 'Cancel';
    cancelBtn.className = 'btn-secondary';
    cancelBtn.addEventListener('click', () => finish(null));
    buttonsEl.appendChild(okBtn);
    buttonsEl.appendChild(cancelBtn);

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(input.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
      }
    });

    overlay.classList.remove('hidden');
    input.focus();
    input.select();
  });
}

function findSavedEncounterByName(name, exceptId) {
  const wanted = String(name).trim().toLowerCase();
  return savedEncounters.find((e) => e.id !== exceptId && e.name.trim().toLowerCase() === wanted);
}

async function saveCurrentEncounter() {
  if (combatants.length === 0) {
    showToast('There are no combatants to save yet');
    return;
  }
  const answer = await showTextPrompt('Name this encounter:', lastEncounterName, 'Save');
  if (answer === null) return;
  const name = answer.trim();
  if (!name) {
    showToast('Enter a name to save the encounter');
    return;
  }

  const existing = findSavedEncounterByName(name);
  if (existing) {
    const replace = await confirmAction('An encounter called "' + existing.name + '" is already saved. Replace it?', 'Replace');
    if (!replace) return;
  }

  const snapshot = JSON.parse(JSON.stringify(combatants));
  if (existing) {
    existing.name = name;
    existing.savedAt = Date.now();
    existing.combatants = snapshot;
    existing.imported = false; // now it is the user's own version
  } else {
    encounterIdCounter += 1;
    savedEncounters.push({ id: 'enc-' + Date.now() + '-' + encounterIdCounter, name: name, savedAt: Date.now(), imported: false, combatants: snapshot });
  }
  lastEncounterName = name;
  persistSavedEncounters();
  renderSavedEncounters();
  showToast('Encounter saved as "' + name + '"');
}

// The name a loaded combatant gets: its saved name, unless someone in the turn order already has it
// (then it is numbered, exactly like adding a second copy of the same monster).
function nameForLoadedCombatant(name) {
  const taken = combatants.some((c) => c.name.trim().toLowerCase() === String(name).trim().toLowerCase());
  if (!taken) return name;
  const base = String(name).replace(/\s+\d+$/, '').trim() || name;
  return claimCombatantName(base);
}

function loadSavedEncounter(encId) {
  const enc = savedEncounters.find((e) => e.id === encId);
  if (!enc) return;

  pushUndoSnapshot();
  let added = 0;
  let skipped = 0;
  enc.combatants.forEach((saved) => {
    const copy = JSON.parse(JSON.stringify(saved));
    normalizeHpFields(copy);
    if (copy.statBlockId) {
      copy.name = nameForLoadedCombatant(copy.name);
    } else if (combatants.some((c) => c.name.trim().toLowerCase() === String(copy.name).trim().toLowerCase())) {
      skipped += 1; // a player that is already in the turn order is not added twice
      return;
    }
    idCounter += 1;
    copy.id = 'c-' + Date.now() + '-' + idCounter;
    combatants.push(copy);
    added += 1;
  });

  if (added === 0) undoStack.pop();
  lastEncounterName = enc.name;
  persistSavedEncounters();
  render();

  let message = added + (added === 1 ? ' combatant' : ' combatants') + ' added from "' + enc.name + '"';
  if (skipped > 0) message += ' (' + skipped + ' already in the list, skipped)';
  showToast(message, 4000);
}

async function renameSavedEncounter(encId) {
  const enc = savedEncounters.find((e) => e.id === encId);
  if (!enc) return;
  const answer = await showTextPrompt('Rename this encounter:', enc.name, 'Rename');
  if (answer === null) return;
  const name = answer.trim();
  if (!name || name === enc.name) return;
  if (findSavedEncounterByName(name, enc.id)) {
    showToast('An encounter with that name already exists');
    return;
  }
  enc.name = name;
  persistSavedEncounters();
  renderSavedEncounters();
}

async function deleteSavedEncounter(encId) {
  const enc = savedEncounters.find((e) => e.id === encId);
  if (!enc) return;
  const confirmed = await confirmAction('Delete the saved encounter "' + enc.name + '"?', 'Delete');
  if (!confirmed) return;
  savedEncounters = savedEncounters.filter((e) => e.id !== encId);
  persistSavedEncounters();
  renderSavedEncounters();
}

function setupCounterAndEncounterEvents() {
  setupEncounterBalance();
  const statBlockBody = document.getElementById('combatStatBlockBody');
  if (statBlockBody) {
    statBlockBody.addEventListener('change', (e) => {
      const box = e.target.closest ? e.target.closest('.counter-box') : null;
      if (box) handleCounterBoxChange(box);
    });
    statBlockBody.addEventListener('click', (e) => {
      const btn = e.target.closest ? e.target.closest('.counter-reset-btn') : null;
      if (btn) handleCounterReset(btn);
    });
  }

  ['saveEncounterBtn', 'saveEncounterBtn2'].forEach((id) => {
    const btn = document.getElementById(id);
    if (btn) btn.addEventListener('click', saveCurrentEncounter);
  });

  const list = document.getElementById('savedEncountersList');
  if (list) {
    list.addEventListener('click', (e) => {
      const btn = e.target.closest ? e.target.closest('[data-enc-action]') : null;
      if (!btn) return;
      const id = btn.dataset.encId;
      if (btn.dataset.encAction === 'load') loadSavedEncounter(id);
      else if (btn.dataset.encAction === 'rename') renameSavedEncounter(id);
      else if (btn.dataset.encAction === 'delete') deleteSavedEncounter(id);
      else if (btn.dataset.encAction === 'remove-imported') removeImportedEncounters();
    });
  }
}

// ---- ROLLABLE DICE IN SPELLS ----
// Spell entries in the Reference pane (and the copies of them shown in the Combat pane) get the same
// clickable dice as stat blocks: every dice expression such as "8d6" or "1d4 + 1" can be rolled.
// (Only dice are made clickable here; stat blocks additionally make "+7" style modifiers clickable.)

const SPELL_DICE_SOURCE = '(\\d*d\\d+(?:\\s*[+\\-\\u2212]\\s*\\d+)?)';
const SPELL_DICE_REGEX = new RegExp(SPELL_DICE_SOURCE, 'gi');

function enrichDiceIn(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (parent && parent.closest('.stat-click, a, button, input, textarea, select, option, script, style, .dropdown-search-row, .add-to-combat-row')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  const nodes = [];
  let node;
  while ((node = walker.nextNode())) nodes.push(node);
  nodes.forEach((n) => enrichTextNode(n, null, true));
}

function enrichSpellEntry(detailsEl) {
  if (!detailsEl || !detailsEl.id || detailsEl.id.indexOf('spell-') !== 0 || detailsEl.id.indexOf('spell-school-') === 0) return;
  const body = detailsEl.querySelector(':scope > .condition-body, :scope > .dropdown-body');
  if (!body || body.dataset.diceEnriched === '1') return;
  body.dataset.diceEnriched = '1';
  enrichDiceIn(body);
}

// What a spell roll was: "Fire damage", "Damage", "Healing", "Temporary hit points".
function describeSpellRoll(el) {
  const block = el.closest('p, li, td, th') || el.parentElement;
  if (!block) return '';
  const range = document.createRange();
  range.selectNodeContents(block);
  range.setStartAfter(el);
  const after = range.toString().slice(0, 80);
  range.selectNodeContents(block);
  range.setEndBefore(el);
  const before = range.toString().slice(-70);

  if (/^[^.;]{0,25}\btemporary hit points?\b/i.test(after)) return 'Temporary hit points';
  const typed = /^[^.;]{0,30}?\b(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)\b[^.;]{0,25}?\bdamage\b/i.exec(after);
  if (typed) return capitalizeWord(typed[1].toLowerCase()) + ' damage';
  if (/^[^.;]{0,25}\bdamage\b/i.test(after)) return 'Damage';
  if (/\b(regains?|restores?|heals?|recovers?|healing)\b[^.;]{0,50}$/i.test(before) || /^[^.;]{0,25}\bhit points?\b/i.test(after)) return 'Healing';
  return '';
}


// ---- LIMITED-USE CHECKBOXES: READING A STAT BLOCK ----
// Everything in this block reads the HTML of one monster's stat block and works out
// which abilities have a limited number of uses (spell slots, spells with "3/Day",
// legendary actions, legendary resistance, recharge abilities, charges, and so on).
// It only READS text; it never changes anything on the page.
// Result: a list of "groups". Each group is one row of checkboxes:
//   { key, label, count, usedByDefault, kind, tag }

const SC_PERIOD = '(?:short or long rest|short\\/long rest|short rest|long rest|rest|day|week|hour|month|turn|round)';
const SC_NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, once: 1, twice: 2, thrice: 3 };
const SC_ORDINAL_WORDS = { first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th', sixth: '6th', seventh: '7th', eighth: '8th', ninth: '9th' };

// "4/Day in Lair", "4 in Lair", "4 while in its lair": the number of uses a monster has in its lair.
const SC_IN_LAIR = new RegExp('\\b(\\d+|one|two|three|four|five|six)(?:\\s*\\/\\s*' + SC_PERIOD + ')?\\s+(?:(?:while|when|if)\\s+)?(?:it\\s+is\\s+|it\'s\\s+)?in\\s+(?:its\\s+|the\\s+|their\\s+|his\\s+|her\\s+|a\\s+)?lair\\b', 'i');

function scDecode(str) {
  return String(str)
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(parseInt(n, 10)))
    .replace(/&amp;/g, '&');
}

// HTML -> plain text. A literal "<br>" (written as &lt;br&gt; in some stat blocks)
// becomes a line break, which always ends a spell list.
function scPlain(html) {
  return scDecode(String(html).replace(/<br\s*\/?>/gi, '\n').replace(/<\/(?:p|li|div|h\d)>/gi, '\n').replace(/<[^>]*>/g, ''))
    .replace(/\u00a0/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/[ \t\r]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .trim();
}

function scNorm(str) {
  return String(str).replace(/[\u2019\u2018]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}

function scNumberFrom(word) {
  const w = String(word).toLowerCase();
  if (/^\d+$/.test(w)) return parseInt(w, 10);
  return SC_NUMBER_WORDS[w] || null;
}

// Splits a stat block into its paragraphs and list items, remembering which heading
// (Traits, Actions, ...) each one sits under, and the bold feature name if it has one.
function scParseBlocks(html) {
  const out = [];
  let section = 'Header';
  const re = /<h4>([\s\S]*?)<\/h4>|<(p|li)((?: [^>]*)?)>([\s\S]*?)<\/\2>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    if (m[1] !== undefined) {
      section = scPlain(m[1]);
      continue;
    }
    if (m[3] && m[3].indexOf('stat-source') !== -1) continue;
    const tag = m[2];
    const inner = m[4];
    const named = tag === 'p' ? /^<strong><em>([\s\S]*?)<\/em><\/strong>([\s\S]*)$/.exec(inner) : null;
    out.push({
      section: section,
      tag: tag,
      name: named ? scPlain(named[1]) : null,
      text: scPlain(named ? named[2] : inner)
    });
  }
  return out;
}

// ---------- usage parentheticals: "(3/Day)", "(Recharge 5-6)", ... ----------

// Reads the text inside one pair of brackets. Returns null if it is not a usage note.
function scUsageFromParen(paren) {
  if (/\brecharge/i.test(paren)) return { kind: 'recharge' };

  const lair = SC_IN_LAIR.exec(paren);
  const re = new RegExp('(\\d+)\\s*\\/\\s*(' + SC_PERIOD.slice(3, -1) + ')\\b', 'gi');
  const found = [];
  let m;
  while ((m = re.exec(paren)) !== null) {
    found.push({ n: parseInt(m[1], 10), period: m[2].toLowerCase(), index: m.index });
  }
  if (found.length === 0) return null;

  if (lair) {
    const lairN = scNumberFrom(lair[1]);
    const base = found.find((f) => f.index !== lair.index);
    const baseN = base ? base.n : lairN;
    return { kind: 'uses', total: Math.max(lairN, baseN), base: Math.min(lairN, baseN), period: found[0].period };
  }
  return { kind: 'uses', total: found[0].n, base: found[0].n, period: found[0].period };
}

// Looks at a feature name (and the start of its text) for a usage note.
// Returns { label, usage } or null.
function scNameUsage(rawName, bodyText) {
  const name = rawName.replace(/[.\s]+$/, '');
  const parens = [];
  const re = /\(([^)]*)(?:\)|$)/g;
  let m;
  while ((m = re.exec(name)) !== null) parens.push({ text: m[1], full: m[0] });

  // Some stat blocks put the note right after the name: "Spellcasting. (3/Day)The ..."
  const lead = /^\s*\(([^)]*)\)/.exec(bodyText || '');
  if (lead) parens.push({ text: lead[1], full: lead[0].trim() });

  const usages = [];
  parens.forEach((p) => {
    const u = scUsageFromParen(p.text);
    if (u) usages.push({ u: u, text: p.text, full: p.full });
  });
  if (usages.length === 0) return null;

  let chosen = usages.find((x) => x.u.kind === 'uses' && x.u.total !== x.u.base);
  if (!chosen) chosen = usages.find((x) => x.u.kind === 'uses');
  if (!chosen) chosen = usages[0];

  let base = name;
  usages.forEach((x) => {
    if (x.full.charAt(0) === '(' && name.indexOf(x.full) !== -1) base = base.replace(x.full, '');
  });
  base = base.replace(/\s+/g, ' ').trim();
  return { label: (base + ' (' + chosen.text.trim() + ')').trim(), usage: chosen.u };
}

// ---------- spells ----------

// Builds the list of spell names the checkbox reader can recognise.
// "names" is a plain array of spell names (from the Spells section of the page).
function scMakeSpellIndex(names) {
  const set = new Set();
  (names || []).forEach((n) => {
    const base = scNorm(n);
    set.add(base);
    if (base.indexOf(' / ') !== -1) {
      set.add(base.replace(/\s*\/\s*/g, '/'));
      base.split(' / ').forEach((p) => set.add(p.trim()));
    }
  });
  const sorted = Array.from(set).sort((a, b) => b.length - a.length);
  return { set: set, sorted: sorted };
}

function scCleanSpellToken(tok) {
  return tok
    .replace(/[_*]/g, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^(?:and|or)\s+/i, '')
    .replace(/[.;:]+$/, '')
    .trim();
}

// Splits "a, b (c, d), e" at the commas that are not inside brackets.
function scSplitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if ((ch === ',' || ch === ';') && depth === 0) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  return parts;
}

// Cuts a spell list off where the sentence ends (first full stop outside brackets, or a line break).
function scCutListEnd(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === '\n') return text.slice(0, i);
    if (ch === '.' && depth === 0 && (i === text.length - 1 || /\s/.test(text.charAt(i + 1)))) return text.slice(0, i);
  }
  return text;
}

function scTitleCaseSpell(name) {
  const small = { of: 1, and: 1, the: 1, to: 1, in: 1, on: 1, a: 1, an: 1, with: 1, from: 1, for: 1, as: 1, or: 1 };
  const m = /^([^(]*?)(\s*\(.*)?$/.exec(name);
  const base = m ? m[1] : name;
  const rest = m && m[2] ? m[2] : '';
  const words = base.split(' ').map((w, i) => {
    if (!w) return w;
    const lower = w.toLowerCase();
    if (i > 0 && small[lower]) return lower;
    return w
      .split('/')
      .map((seg) => seg.split('-').map((s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)).join('-'))
      .join('/')
      .replace(/(^|')(\w)/g, (x, a, b) => (a === "'" ? "'" + b.toLowerCase() : x))
      .replace(/^(.)/, (c) => c.toUpperCase());
  });
  return words.join(' ') + rest;
}

// One piece of a spell list -> a clean spell name, or null if it does not look like a spell.
function scSpellFromToken(raw, spellIndex) {
  let tok = scCleanSpellToken(raw);
  if (!tok) return null;
  // repair a list item whose first letter got lost ("eath ward" -> "death ward")
  if (spellIndex && !spellIndex.set.has(scNorm(tok.replace(/\([^)]*\)/g, '').trim()))) {
    const fixes = [];
    for (let c = 97; c <= 122; c++) {
      const cand = String.fromCharCode(c) + scNorm(tok.replace(/\([^)]*\)/g, '').trim());
      if (spellIndex.set.has(cand)) fixes.push(cand);
    }
    if (fixes.length === 1 && /^[a-z]/.test(tok)) tok = fixes[0].charAt(0) + tok;
  }

  // keep a spell name followed by notes in brackets, drop any other text glued on at the end
  const idx = spellIndex ? spellIndex.sorted : [];
  const low = scNorm(tok);
  for (let i = 0; i < idx.length; i++) {
    const nm = idx[i];
    if (low.indexOf(nm) !== 0) continue;
    const after = low.slice(nm.length);
    if (after !== '' && !/^[\s(]/.test(after)) continue;
    // the spell name (keeping its capital letters from the stat block)
    let keep = tok.slice(0, nm.length);
    let rest = tok.slice(nm.length);
    const par = /^\s*\([^)]*\)/.exec(rest);
    if (par) keep += par[0];
    return keep.replace(/\s+/g, ' ').trim();
  }

  // unknown to the site: accept only if it still looks like a spell name
  const plain = tok.replace(/\([^)]*\)/g, '').trim();
  const words = plain.split(' ').filter(Boolean);
  if (words.length === 0 || words.length > 6) return null;
  if (/\d/.test(plain)) return null;
  if (/\b(can|must|is|are|has|have|takes?|uses?|casts?|deals?|spent|while|when|that|which|without|requires?|per)\b/i.test(plain)) return null;
  return tok;
}

// Finds the lines in one paragraph/list item that give a number of uses per day to spells,
// like "3/Day Each: misty step, mirror image" or "At will: ... 1/day: geas".
// Every spell in the list gets its own number of uses.
function scSpellSegments(text, spellIndex) {
  const out = [];
  const re = /(?:^|[\s,;.:])(?:(at[ -]will)|(\d+)\s*\/\s*(day|week|month|hour|short or long rest|short rest|long rest|rest))\b(\s+each\b)?(\s*\([^)]*\))?\s*([:\u2013\u2014-])?/gi;
  const heads = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    const start = m.index + (m[0].length - m[0].replace(/^[\s,;.:]/, '').length);
    const before = text.slice(0, start).replace(/^[^:]{0,40}?,\s*/, '').trim();
    const atStart = start === 0 || before === '';
    const hasColon = !!m[6];
    heads.push({
      atWill: !!m[1],
      n: m[2] ? parseInt(m[2], 10) : 0,
      period: m[3] ? scPeriodLabel(m[3]) : '',
      start: start,
      end: m.index + m[0].length,
      note: m[5] ? m[5].replace(/^\s*\(|\)\s*$/g, '').trim() : '',
      ok: hasColon || (atStart && !m[5]),
      colon: hasColon
    });
  }

  heads.forEach((h, i) => {
    if (!h.ok || h.atWill) return;
    const nextStart = i + 1 < heads.length ? heads[i + 1].start : text.length;
    const listText = scCutListEnd(text.slice(h.end, nextStart));
    const items = [];
    scSplitTopLevel(listText).forEach((piece) => {
      const spell = scSpellFromToken(piece, spellIndex);
      if (spell) {
        items.push(spell);
      } else {
        // "plane shift and teleport": accept if every part is a known spell
        const parts = scCleanSpellToken(piece).split(/\s+and\s+/i);
        if (parts.length > 1 && spellIndex && parts.every((p) => spellIndex.set.has(scNorm(p.replace(/\([^)]*\)/g, '').trim())))) {
          parts.forEach((p) => items.push(p.trim()));
        }
      }
    });
    if (items.length === 0) return;

    let qualifier = h.note;
    if (!qualifier && i === 0) {
      const pre = text.slice(0, h.start).replace(/[\s,:;]+$/, '').trim();
      if (pre && pre.length <= 30 && !/[.:]/.test(pre)) qualifier = pre;
    }
    out.push({ n: h.n, period: h.period, items: items, qualifier: qualifier });
  });
  return out;
}

// "Name (2/day)" written inside a list of spells.
function scInlineSpellUses(text, spellIndex) {
  const out = [];
  const re = /(?:^|[,;:]\s*)([A-Za-z][A-Za-z\u2019' \/-]{1,40}?)\s*\(\s*(\d+)\s*\/\s*day\s*\)/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const spell = scSpellFromToken(m[1], spellIndex);
    if (spell) out.push({ n: parseInt(m[2], 10), name: spell });
  }
  return out;
}

// ---------- spell slots ----------

function scOrdinal(word) {
  const w = String(word).toLowerCase();
  return SC_ORDINAL_WORDS[w] || w;
}

function scSlotLines(text) {
  const out = [];
  const re = /\b(\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)(?:[\s-]*level)?(?:\s*[\u2013-]\s*(\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)(?:[\s-]*level)?)?\s*\(\s*(\d+)\s+(?:(\d+(?:st|nd|rd|th))[- ]level\s+)?(?:spell\s+)?slots?\s*\)/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const low = scOrdinal(m[1]);
    const high = m[2] ? scOrdinal(m[2]) : (m[4] ? scOrdinal(m[4]) : null);
    out.push({ level: high || low, range: m[2] ? low + '\u2013' + high : '', n: parseInt(m[3], 10) });
  }
  return out;
}

// ---------- legendary actions ----------

// How many legendary actions the text promises, if it says so.
function scLegendaryCountFromText(text) {
  const re = /\b(?:can|may|could)\s+(?:only\s+)?take\s+(?:up to\s+)?(\d+|one|two|three|four|five|six)\s+legendary\s+actions?\b|\bhas\s+(\d+|one|two|three|four|five|six)\s+legendary\s+actions?\s+it\s+can\s+take/i;
  const m = re.exec(text);
  if (!m) return null;
  return scNumberFrom(m[1] || m[2]);
}

// "Legendary Action Uses: 3 (4 in Lair)." -> { base: 3, total: 4 }. Older wordings ("can take 3 legendary
// actions") are read too, with the number for the lair if it stands right after them. Returns null if the
// text gives no number.
function scLegendaryUses(text) {
  const uses = /\blegendary\s+actions?\s+uses?\s*:\s*(\d+|one|two|three|four|five|six)\b/i.exec(text);
  const base = uses ? scNumberFrom(uses[1]) : scLegendaryCountFromText(text);
  if (base === null) return null;
  const from = uses ? uses.index + uses[0].length : text.search(/\blegendary\s+actions?\b/i);
  const lair = SC_IN_LAIR.exec(text.slice(from).split(/[.\n]/)[0]);
  const lairN = lair ? scNumberFrom(lair[1]) : base;
  return { base: Math.min(base, lairN), total: Math.max(base, lairN) };
}

// Some stat blocks have lore text pasted under the "Legendary Actions" heading (before, after, or around
// the real actions). This decides whether one paragraph reads like a real legendary action.
function scLegendaryBlockLooksReal(b) {
  const modal = /\b(might|may|can|could|would|should|will|must)\b/i;
  const action = /^((?:[A-Za-z\u2019'-]+\s+){0,5}?)(makes?|uses?|moves?|casts?|attacks?|regains?|swims?|teleports?|exhales?|releases?|summons?|targets?)\b/;
  if (b.name && /\(\s*(costs?\s+)?\d+(?:-\d+)?\s+actions?\s*\)|\(\s*costs?\b/i.test(b.name)) return true;
  if (/can(?:'|\u2019)?t (?:take|use) this (?:legendary )?(?:action|option) again/i.test(b.text)) return true;
  if (scLegendaryUses((b.name ? b.name + ' ' : '') + b.text) !== null) return true;
  if (b.name && /^legendary actions/i.test(b.name)) return true;
  if (b.name && b.text.length <= 600) {
    const m = action.exec(b.text);
    if (m && !modal.test(m[1])) return true;
  }
  return false;
}

function scLegendaryBlockIsLore(b) {
  return ((!b.name && b.text.length > 150) || (b.name && b.text.length > 700)) && !/legendary action/i.test((b.name || '') + ' ' + b.text);
}

// Keeps only the real legendary actions of each "Legendary Actions" section.
function scTrimLoreFromLegendary(blocks) {
  const out = [];
  let i = 0;
  while (i < blocks.length) {
    if (blocks[i].section !== 'Legendary Actions') {
      out.push(blocks[i]);
      i++;
      continue;
    }
    let j = i;
    while (j < blocks.length && blocks[j].section === 'Legendary Actions') j++;
    const sec = blocks.slice(i, j);
    const start = sec.findIndex((b) => scLegendaryBlockLooksReal(b) && !scLegendaryBlockIsLore(b));
    if (start !== -1) {
      for (let k = start; k < sec.length; k++) {
        if (k > start && scLegendaryBlockIsLore(sec[k])) break;
        out.push(sec[k]);
      }
    }
    i = j;
  }
  return out;
}

function scLegendarySectionIsReal(blocks) {
  return blocks.some((b) => b.section === 'Legendary Actions');
}

// ---------- more ways a stat block can describe limited uses ----------

// "Summon Demon (1/Day): ..." written without bold, or "Flamecharm (Recharges after a Short or Long Rest). ..."
function scPlainNameUsage(text) {
  const out = [];
  const lead = /^([A-Z][A-Za-z\u2019' -]{1,60}?)\s*\(([^)]*)\)(?=\s*(?:[.:]|$)|[A-Z]|\s+[A-Z])/.exec(text);
  if (lead) {
    const u = scUsageFromParen(lead[2]);
    if (u) out.push({ label: lead[1].trim() + ' (' + lead[2].trim() + ')', usage: u });
  }
  return out;
}

function scMidNameUsage(text) {
  const out = [];
  const re = /(?:^|[.!?]\s+)([A-Z][\w\u2019'-]*(?:\s+(?:of|the|and|in|to|a|an|[A-Z][\w\u2019'-]*)){0,5})\s*\(([^)]*)\)\s*[.:]/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const u = scUsageFromParen(m[2]);
    if (u) out.push({ label: m[1].trim() + ' (' + m[2].trim() + ')', usage: u });
  }
  return out;
}

const SC_COUNT_RE = '(once|twice|thrice|(?:\\d+|one|two|three|four|five|six)\\s+times?)';
const SC_PER_RE = '(?:per|a|each|every)\\s+(day|week|month|short or long rest|long rest|short rest|rest)';

function scCountFromWord(word) {
  const w = word.toLowerCase().replace(/\s*times?$/, '');
  return scNumberFrom(w);
}

function scPeriodLabel(period) {
  const p = period.toLowerCase();
  if (p === 'day') return 'Day';
  if (p === 'week') return 'Week';
  if (p === 'month') return 'Month';
  if (p === 'short or long rest') return 'Short or Long Rest';
  if (p === 'long rest') return 'Long Rest';
  if (p === 'short rest') return 'Short Rest';
  return 'Rest';
}

// "a, b (c, d) and e" -> ["a", "b (c, d)", "e"]  (splits only outside brackets)
function scSplitClause(clause) {
  const parts = [];
  let depth = 0;
  let cur = '';
  let i = 0;
  while (i < clause.length) {
    const ch = clause.charAt(i);
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0) {
      const rest = clause.slice(i);
      const sep = /^(?:\s*,\s*(?:and\s+|or\s+)?|\s+and\s+|\s+or\s+)/.exec(rest);
      if (sep) {
        parts.push(cur);
        cur = '';
        i += sep[0].length;
        continue;
      }
    }
    cur += ch;
    i++;
  }
  parts.push(cur);
  return parts;
}

function scSpellsFromClause(clause, spellIndex) {
  if (!spellIndex) return null;
  const parts = scSplitClause(clause).map((p) => scCleanSpellToken(p)).filter(Boolean);
  if (parts.length === 0) return null;
  const spells = [];
  for (let i = 0; i < parts.length; i++) {
    const base = scNorm(parts[i].replace(/\([^)]*\)/g, '').replace(/^the\s+/, ''));
    if (!spellIndex.set.has(base)) return null;
    spells.push(parts[i].replace(/^the\s+/i, ''));
  }
  return spells;
}

// Sentences that state a limit in plain words: "Once per long rest, the guard can reroll ...",
// "can cast Blur and Major Image once each per long rest", "can't use it again until it finishes a short rest".
function scProseGroups(text, owner, spellIndex, unnamed, hasSpellLines) {
  const out = [];
  const sentences = text.replace(/([.!?])\s+/g, '$1\u0001').split('\u0001');
  sentences.forEach((s, si) => {
    const limitNoise = /\bat least\b|\bno more than\b|\bone to\b|\bto (?:one|two|three|four|five|six) (?:times|wishes)\b|\bnever\b/i.test(s);

    // "Once the djinni has cast it three times, the djinni can't do so again for 365 days."
    const wish = /\bonce\b[^.]{0,40}\bhas cast it (\w+) times?\b[^.]*can(?:'|\u2019)?t do so again for (\d+) days/i.exec(s);
    if (wish && scNumberFrom(wish[1])) {
      const n = scNumberFrom(wish[1]);
      out.push({ key: 'prose:' + scNorm(owner) + ':' + n + '/' + wish[2] + 'days', kind: 'ability', label: (owner || 'Limited use') + ' (' + n + '/' + wish[2] + ' Days)', count: n, usedByDefault: 0 });
      return;
    }

    // "can cast fly and lightning bolt once each without expending a spell slot, but can't do so again until he finishes a short or long rest"
    const slotFree = /\bcan cast ([^.]{3,120}?)\s+(?:once each\s+)?without expending (?:a|an) (?:spell )?slot(?: slot)?,? but (?:(?:he|she|it|they) )?can(?:'|\u2019)?t do so again until (?:(?:he|she|it|they) )?finish(?:es)? a (short or long|long|short) rest/i.exec(s);
    if (slotFree) {
      const spells = scSpellsFromClause(slotFree[1], spellIndex);
      if (spells) {
        const per = scPeriodLabel(slotFree[2] + ' rest');
        spells.forEach((sp) => {
          const label = scTitleCaseSpell(sp);
          out.push({ key: 'spell:' + scNorm(label) + ':1', kind: 'spell', label: label, count: 1, usedByDefault: 0, tag: '1/' + per });
        });
        return;
      }
    }

    // "Once this property is used, it can't be used again until the next dawn." and similar "can't use it again" limits
    const cant = /\bcan(?:'|\u2019)?t\s+(?:use|do so|make|perform|cast|breathe|activate|create|change|assume|transform|take on|be used)\b[^.]{0,90}?\bagain\s+(until|for)\s+([^.]*)/i.exec(s);
    if (cant && /\bonce (?:a|an|any) creature\b|\breceived\b/i.test(s)) return;
    if (cant && !/\bnext turn\b|\bstart of (?:its|her|his|their|the)\b|\bend of (?:its|her|his|their|the)\b/i.test(cant[2])) {
      const when = cant[1] + ' ' + cant[2];
      let period = '';
      const rest = /finish(?:es)? a (short or long|long|short)? ?rest/i.exec(when);
      if (rest) period = '1/' + scPeriodLabel((rest[1] ? rest[1] + ' ' : '') + 'rest');
      else if (/next dawn|next sunrise/i.test(when)) period = '1/Day';
      else {
        const hrs = /for (\d+) (hours|days)/i.exec(when);
        period = hrs ? '1 per ' + hrs[1] + ' ' + hrs[2] : '1 use';
      }
      let base = owner;
      const first = sentences[0].replace(/^[\u2022\s-]+/, '').replace(/[.]+$/, '');
      if (unnamed && si > 0 && first.length <= 45 && /^[A-Z]/.test(first)) base = (owner ? owner + ': ' : '') + first;
      else if (!base) base = first.slice(0, 60);
      out.push({ key: 'prose:' + scNorm(base) + ':' + period, kind: 'ability', label: base + ' (' + period + ')', count: 1, usedByDefault: 0 });
      return;
    }

    // "once before the next sunrise"
    const dawn = /\bonce (?:before|until) the next (?:sunrise|dawn)\b/i.exec(s);
    if (dawn && /\b(can|may)\b/i.test(s)) {
      out.push({ key: 'prose:' + scNorm(owner) + ':1/day', kind: 'ability', label: (owner || 'Limited use') + ' (1/Day)', count: 1, usedByDefault: 0 });
      return;
    }

    // "once per day", "3 times per long rest", "once each per long rest", "three times each day"
    const re = new RegExp('\\b(?:(each)\\s+)?' + SC_COUNT_RE + '\\s+(each\\s+)?' + SC_PER_RE + '(\\s+each)?\\b', 'i');
    if (limitNoise) return;
    const m = re.exec(s);
    if (!m) {
      // "once per 30 days", and "N/day" written inside a sentence ("can use both plane shift and teleport 1/day")
      const long = /\bonce per (\d+) days\b/i.exec(s);
      if (long && /\b(can|may)\b/i.test(s)) {
        out.push({ key: 'prose:' + scNorm(owner) + ':1/' + long[1] + 'days', kind: 'ability', label: (owner || 'Limited use') + ' (1/' + long[1] + ' Days)', count: 1, usedByDefault: 0 });
        return;
      }
      const slash = /\b(\d+)\s*\/\s*(day|week|month)\b/i.exec(s);
      if (slash && /\b(can|may)\b/i.test(s) && !/\brate of\b/i.test(s) && !hasSpellLines && s.indexOf(':') === -1 && !/\bfollowing spells\b/i.test(s)) {
        const n2 = parseInt(slash[1], 10);
        let count2 = 1;
        let each2 = /\beach\b/i.test(s.slice(slash.index, slash.index + 20));
        if (/\bthese spells\b/i.test(s)) {
          let sum = 0;
          (text.match(/\b(one|two|three|four|five|six|\d+)\s+(?:\d+(?:st|nd|rd|th)[- ]level\s+)?spells?\b/gi) || []).forEach((x) => { sum += scNumberFrom(x.split(/\s+/)[0]) || 0; });
          if (sum > 0) count2 = sum;
        }
        out.push({ key: 'prose:' + scNorm(owner) + ':' + n2 + '/' + slash[2], kind: 'ability', label: (owner || 'Limited use') + (/\bthese spells\b/i.test(s) ? ' spells' : '') + ' (' + n2 + '/' + scPeriodLabel(slash[2]) + (each2 ? ' each' : '') + ')', count: /\bthese spells\b/i.test(s) ? count2 : n2, usedByDefault: 0 });
      }
      return;
    }
    const atStart = m.index === 0 || /^(?:as an? [a-z ]+ )?$/i.test(s.slice(0, m.index));
    const gateOpen = /\b(can|may)\b/i.test(s) || atStart;
    if (/\beach one\b|\beach of (?:these|those)\b/i.test(s)) return;
    const n = scCountFromWord(m[2]);
    if (!n) return;
    const eachFlag = !!(m[1] || m[3] || m[5]);
    const per = scPeriodLabel(m[4]);

    // is it a list of known spells ("can innately cast Blur, Disguise Self, and Major Image once each per long rest")?
    const before = s.slice(0, m.index);
    let clause = before;
    const castMatches = Array.from(before.matchAll(/\bcast\s+(?:the\s+)?/gi));
    if (castMatches.length > 0) {
      const last = castMatches[castMatches.length - 1];
      clause = before.slice(last.index + last[0].length);
    }
    clause = clause
      .replace(/^.*\bat will\b[,\s]*(?:and\s+)?/i, '')
      .replace(/\s+(?:spells?|innately)$/i, '')
      .replace(/^.*\bas a cantrip\b[,\s]*(?:and\s+)?/i, '')
      .trim();
    const spells = clause ? scSpellsFromClause(clause, spellIndex) : null;
    if (spells && spells.length > 0 && (castMatches.length > 0 || eachFlag)) {
      const joinedByOr = /\sor\s/i.test(clause) && !/\sand\s/i.test(clause);
      if (spells.length === 1 || !joinedByOr) {
        spells.forEach((sp) => {
          const label = scTitleCaseSpell(sp);
          out.push({ key: 'spell:' + scNorm(label) + ':' + n, kind: 'spell', label: label, count: n, usedByDefault: 0, tag: n + '/' + per, via: 'prose' });
        });
      } else {
        const label = spells.map(scTitleCaseSpell).join(' or ');
        out.push({ key: 'spell:' + scNorm(label) + ':' + n, kind: 'spell', label: label, count: n, usedByDefault: 0, tag: n + '/' + per + ' total', via: 'prose' });
      }
      return;
    }

    if (!gateOpen) return;
    const label = (owner || 'Limited use') + ' (' + n + '/' + per + ')';
    out.push({ key: 'prose:' + scNorm(owner) + ':' + n + '/' + per, kind: 'ability', label: label, count: n, usedByDefault: 0 });
  });
  return out;
}

// "The staff has 7 charges" -> a row of 7 checkboxes.
function scChargeGroups(text, owner) {
  const out = [];
  const re = /\b(?:has|have|with)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+charges?\b/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const n = scNumberFrom(m[1]);
    if (!n) continue;
    out.push({ key: 'charges:' + scNorm(owner) + ':' + n, kind: 'ability', label: (owner ? owner + ': ' : '') + 'charges', count: n, usedByDefault: 0 });
  }
  return out;
}

// ---------- reactions ----------

// How many reactions the stat block says it has. Normally 1.
function scReactionCount(html) {
  const text = scPlain(html.replace(/<h4>[\s\S]*?<\/h4>/g, ' '));
  let best = 1;
  let m;
  const re1 = /\b(?:can|may)\s+take\s+(\d+|one|two|three|four|five|six)\s+reactions?\s+(?:per|each|every)\s+round/gi;
  while ((m = re1.exec(text)) !== null) best = Math.max(best, scNumberFrom(m[1]) || 1);
  const re2 = /\b(?:has|have)\s+(\d+|one|two|three|four|five|six)\s+reactions?\b/gi;
  while ((m = re2.exec(text)) !== null) best = Math.max(best, scNumberFrom(m[1]) || 1);
  const re3 = /\b(?:gets|gains|has|have)\s+(?:up to\s+)?(\d+|one|two|three|four|five|six)\s+extra\s+reactions?\b/gi;
  while ((m = re3.exec(text)) !== null) best = Math.max(best, 1 + (scNumberFrom(m[1]) || 0));
  return best;
}

// ---------- the main reader ----------

function scOwnerForProse(b, ctxName) {
  return b.name ? b.name.replace(/[.\s]+$/, '') : ctxName;
}

function scSectionIsUsable(section, legendaryReal) {
  if (section === 'Traits' || section === 'Actions' || section === 'Bonus Actions' || section === 'Reactions') return true;
  if (section === 'Legendary Actions') return legendaryReal;
  return false;
}

function scExtractGroups(html, spellIndex) {
  const blocks = scTrimLoreFromLegendary(scParseBlocks(html));
  const groups = [];
  const keyCount = {};
  let ctxName = '';
  let ctxSection = '';
  let curBlock = -1;

  function add(group) {
    group.owner = ctxName;
    group.block = curBlock;
    group.section = ctxSection;
    if (keyCount[group.key]) return; // the same checkbox row is never listed twice
    keyCount[group.key] = 1;
    groups.push(group);
  }

  const legendaryReal = scLegendarySectionIsReal(blocks);

  // legendary action count: from a sentence, or from a name like "Legendary Actions (3/Turn)"
  let legendaryUses = null;
  blocks.forEach((b) => {
    if (!scSectionIsUsable(b.section, legendaryReal)) return;
    if (legendaryUses === null) legendaryUses = scLegendaryUses((b.name ? b.name + ' ' : '') + b.text);
    if (legendaryUses === null && b.name && /^legendary actions?\b/i.test(b.name)) {
      const u = scNameUsage(b.name, b.text);
      if (u && u.usage.kind === 'uses') legendaryUses = { base: u.usage.base, total: u.usage.total };
    }
  });
  if (legendaryUses === null && legendaryReal) legendaryUses = { base: 3, total: 3 };
  let legendaryAdded = false;

  blocks.forEach((b, bi) => {
    curBlock = bi;
    if (b.section !== ctxSection) {
      ctxSection = b.section;
      ctxName = '';
    }
    if (!scSectionIsUsable(b.section, legendaryReal)) return;
    if (b.name) ctxName = b.name.replace(/[.\s]+$/, '');

    if (b.section === 'Legendary Actions' && !legendaryAdded && legendaryUses !== null) {
      const lairExtra = legendaryUses.total - legendaryUses.base;
      add({
        key: 'legendary-actions',
        kind: 'legendary',
        label: 'Legendary Actions' + (lairExtra > 0 ? ' (' + legendaryUses.base + ', or ' + legendaryUses.total + ' in Lair)' : ''),
        count: legendaryUses.total,
        usedByDefault: lairExtra,
        tag: ''
      });
      legendaryAdded = true;
    }

    let handledAsNameCounter = false;

    // 1. a usage note in the feature's name: "Legendary Resistance (3/Day)", "Fire Breath (Recharge 5-6)"
    if (b.name) {
      const nu = scNameUsage(b.name, b.text);
      if (nu && !/^legendary actions?\b/i.test(b.name)) {
        handledAsNameCounter = true;
        if (nu.usage.kind === 'recharge') {
          add({ key: 'ability:' + scNorm(nu.label), kind: 'recharge', label: nu.label, count: 1, usedByDefault: 0, tag: '' });
        } else {
          add({ key: 'ability:' + scNorm(nu.label), kind: 'ability', label: nu.label, count: nu.usage.total, usedByDefault: nu.usage.total - nu.usage.base, tag: '' });
        }
      }
    }

    // 1b. usage notes written without bold, or in the middle of a paragraph
    if (!handledAsNameCounter) {
      const found = [];
      if (!b.name) scPlainNameUsage(b.text).forEach((x) => found.push(x));
      scMidNameUsage(b.text).forEach((x) => found.push(x));
      found.forEach((nu) => {
        if (nu.usage.kind === 'recharge') {
          add({ key: 'ability:' + scNorm(nu.label), kind: 'recharge', label: nu.label, count: 1, usedByDefault: 0, tag: '' });
        } else {
          add({ key: 'ability:' + scNorm(nu.label), kind: 'ability', label: nu.label, count: nu.usage.total, usedByDefault: nu.usage.total - nu.usage.base, tag: '' });
        }
      });
      if (found.length > 0) handledAsNameCounter = true;
    }

    // 2. spell slots
    scSlotLines(b.text).forEach((s) => {
      add({
        key: 'slots:' + s.level + (s.range ? ':' + s.range : ''),
        kind: 'slots',
        label: s.level + ' level slots' + (s.range ? ' (' + s.range + ')' : ''),
        count: s.n,
        usedByDefault: 0,
        tag: ''
      });
    });

    // 3. spells with uses per day (the list may even start in the bold name: "1/day each.")
    const spellText = b.name && /^\d+\s*\/\s*(?:day|week|month|hour|rest|short rest|long rest)(?:\s+each)?\.?$/i.test(b.name) ? b.name.replace(/\.$/, '') + ': ' + b.text : b.text;
    if (/\(\s*\d+\s*\/\s*day\s*\)/i.test(b.text) && /spell|magic|cast/i.test(ctxName + ' ' + b.text)) {
      scInlineSpellUses(b.text, spellIndex).forEach((u) => {
        const label = scTitleCaseSpell(u.name);
        add({ key: 'spell:' + scNorm(label) + ':' + u.n + 'Day', kind: 'spell', label: label, count: u.n, usedByDefault: 0, tag: u.n + '/Day' });
      });
    }
    const spellSegments = scSpellSegments(spellText, spellIndex);
    spellSegments.forEach((seg) => {
      seg.items.forEach((spell) => {
        const label = scTitleCaseSpell(spell) + (seg.qualifier ? ' (' + seg.qualifier + ')' : '');
        add({ key: 'spell:' + scNorm(label) + ':' + seg.n + seg.period, kind: 'spell', label: label, count: seg.n, usedByDefault: 0, tag: seg.n + '/' + seg.period });
      });
    });
    // 4. limits written in plain words, and charges
    if (!handledAsNameCounter && !b.name || (b.name && !handledAsNameCounter)) {
      scProseGroups(b.text, scOwnerForProse(b, ctxName), spellIndex, !b.name, spellSegments.length > 0).forEach((g) => add(g));
    }
    scChargeGroups(b.text, scOwnerForProse(b, ctxName)).forEach((g) => add(g));
  });

  return groups;
}


// ---- AC / HP FIELDS IN THE TURN ORDER ----

// What to show in an AC / HP field: the number, or nothing if there isn't one.
function statFieldValue(value) {
  return typeof value === 'number' && !isNaN(value) ? value : '';
}

// Reads the AC or HP number printed on a stat block ("AC 19 (...)",
// "HP 212 (25d8 + 100)"). label is 'AC' or 'HP'. Returns null if not found.
function readStatBlockNumber(statBlockEl, label) {
  if (!statBlockEl) return null;
  const labels = statBlockEl.querySelectorAll('p > strong');
  for (const el of labels) {
    if (el.textContent.trim() !== label) continue;
    const match = new RegExp('\\b' + label + '\\s*([\\d,]+)').exec(el.parentElement.textContent);
    if (match) {
      const value = parseInt(match[1].replace(/,/g, ''), 10);
      if (!isNaN(value)) return value;
    }
  }
  return null;
}

// Players (combatants that did NOT come from a stat block) get their AC and
// HP remembered by name, so the next time that name is added the fields are
// already filled in. Monsters are never remembered.
function rememberPlayerStat(combatant, field) {
  if (combatant.statBlockId) return;
  const key = String(combatant.name).trim().toLowerCase();
  if (!key) return;
  const profile = playerProfiles[key] || {};
  if (typeof combatant[field] === 'number') profile[field] = combatant[field];
  else delete profile[field];
  if (Object.keys(profile).length === 0) delete playerProfiles[key];
  else playerProfiles[key] = profile;
}

// Called when you click away from (or press Enter in) an AC or HP field.
// The list is deliberately NOT rebuilt here (AC/HP never change the order),
// so pressing Tab to jump from one field to the next keeps working.
function commitStatEdit(input) {
  const combatant = combatants.find((c) => c.id === input.dataset.id);
  if (!combatant) return;
  const field = input.dataset.field === 'maxHp' ? 'maxHp' : 'ac';

  const raw = input.value.trim();
  const parsed = raw === '' ? null : parseFloat(raw);
  const value = parsed === null || isNaN(parsed) ? null : parsed;
  input.value = value === null ? '' : value;

  const current = typeof combatant[field] === 'number' ? combatant[field] : null;
  if (value === current) return;

  pushUndoSnapshot();
  combatant[field] = value;
  // The first time a max HP is typed in, the combatant starts at full health.
  if (field === 'maxHp' && value !== null && typeof combatant.hp !== 'number') {
    combatant.hp = value;
    const hpButton = document.querySelector('.row-hp-btn[data-id="' + combatant.id + '"]');
    if (hpButton) hpButton.textContent = value;
  }
  rememberPlayerStat(combatant, field);
  save();
}

// ---- CLICKABLE TEXT IN STAT BLOCKS ----
// Done the same way Improved Initiative does it. Inside every stat block (in
// the Reference pane and in the Combat pane) the text is scanned and:
//   - dice expressions ("2d6 + 2") and loose modifiers ("+7", "-1") become
//     rollable. A loose modifier rolls a d20 plus that modifier.
//   - the name of every spell on this site, and the name of every condition,
//     becomes a link to its entry in the Reference pane.
// There are no exceptions or context rules: every match is clickable (matching
// ignores capitalization and whole words only, like Improved Initiative).
// This runs automatically on every stat block the moment it is built, so any
// stat block added in the future gets it too.

const STAT_DICE_SOURCE = '(\\d*d\\d+(?:\\s*[+\\-\\u2212]\\s*\\d+)?|[+\\-\\u2212]\\s*\\d+)';
const STAT_DICE_REGEX = new RegExp(STAT_DICE_SOURCE, 'gi');
let statRefIndex = null;

// Builds (once) the list of spell and condition names found in the Reference
// pane, and one regular expression that finds any of them.
function getStatRefIndex() {
  if (statRefIndex) return statRefIndex;

  const targets = new Map(); // lowercase name -> id of its Reference entry
  const addName = (name, id) => {
    const key = String(name).replace(/\u2019/g, "'").trim().toLowerCase();
    if (key.length > 2 && !targets.has(key)) targets.set(key, id);
  };

  document.querySelectorAll('details[id^="spell-"]').forEach((el) => {
    if (el.id.indexOf('spell-school-') === 0) return;
    const summaryEl = el.querySelector(':scope > summary');
    if (!summaryEl) return;
    const title = summaryEl.textContent.trim();
    addName(title, el.id);
    // "Blindness / Deafness": also match "Blindness/Deafness" and each half.
    if (title.indexOf(' / ') !== -1) {
      addName(title.replace(/\s*\/\s*/g, '/'), el.id);
      title.split(' / ').forEach((part) => addName(part, el.id));
    }
  });

  document.querySelectorAll('details[id^="condition-"]').forEach((el) => {
    const summaryEl = el.querySelector(':scope > summary');
    if (summaryEl) addName(summaryEl.textContent.trim(), el.id);
  });

  const names = Array.from(targets.keys()).sort((a, b) => b.length - a.length);
  const regexSource = names.length > 0 ? '\\b(' + names.map(escapeRegex).join('|') + ')\\b' : null;
  // The same index, but with the spells only (used for the labels of the ability-use checkboxes).
  const spellNames = names.filter((name) => String(targets.get(name)).indexOf('spell-') === 0);
  const spellRegexSource = spellNames.length > 0 ? '\\b(' + spellNames.map(escapeRegex).join('|') + ')\\b' : null;
  statRefIndex = {
    targets: targets,
    regex: regexSource ? new RegExp(regexSource, 'gi') : null,
    spellRegex: spellRegexSource ? new RegExp(spellRegexSource, 'gi') : null
  };
  return statRefIndex;
}

// Turns "2d6 + 2", "d20", "+7", "- 1" into { count, sides, modifier }.
// A loose modifier means a d20 roll.
function parseRollExpression(raw) {
  const text = String(raw).replace(/\u2212/g, '-').trim();
  const dice = /^(\d*)d(\d+)\s*([+\-]\s*\d+)?$/i.exec(text);
  if (dice) {
    return {
      count: dice[1] === '' ? 1 : parseInt(dice[1], 10),
      sides: Math.max(1, parseInt(dice[2], 10)),
      modifier: dice[3] ? parseInt(dice[3].replace(/\s+/g, ''), 10) : 0
    };
  }
  const loose = /^([+\-])\s*(\d+)$/.exec(text);
  if (loose) return { count: 1, sides: 20, modifier: parseInt(loose[1] + loose[2], 10) };
  return null;
}

function rollParsedExpression(parsed) {
  const count = Math.min(Math.max(parsed.count, 0), 200);
  const rolls = [];
  for (let i = 0; i < count; i++) rolls.push(rollDie(parsed.sides));
  const total = rolls.reduce((sum, r) => sum + r, 0) + parsed.modifier;
  return { rolls: rolls, total: total };
}

function formatRollModifier(modifier) {
  if (modifier === 0) return '';
  return ' ' + (modifier > 0 ? '+' : '-') + ' ' + Math.abs(modifier);
}

// Finds the dice, spell names and condition names inside one piece of text
// and wraps each in a clickable <span class="stat-click ...">.
function enrichTextNode(node, refIndex, diceOnly, refsOnly) {
  const text = node.nodeValue;
  const norm = text.replace(/\u2019/g, "'"); // same length as text, so positions line up
  const found = [];
  let m;

  const diceRe = diceOnly ? SPELL_DICE_REGEX : STAT_DICE_REGEX;
  diceRe.lastIndex = 0;
  while (!refsOnly && (m = diceRe.exec(norm)) !== null) {
    const first = m[0].charAt(0);
    const startsWithDie = /[0-9dD]/.test(first);
    const prev = m.index > 0 ? norm.charAt(m.index - 1) : '';
    const next = norm.charAt(m.index + m[0].length);
    if (startsWithDie && (/[A-Za-z0-9]/.test(prev) || /[A-Za-z]/.test(next))) continue; // part of a longer word
    found.push({ start: m.index, end: m.index + m[0].length, kind: 'roll', value: m[0] });
  }

  if (!diceOnly) {
    // "Recharge 6" and "Recharge 4-6" (any kind of dash) are NOT dice modifiers: they roll a d6.
    const rechargeRe = /\bRecharge\s+([1-6])(?:\s*[-\u2013\u2014\u2212]\s*([1-6]))?(?![0-9])/gi;
    while ((m = rechargeRe.exec(norm)) !== null) {
      found.push({ start: m.index, end: m.index + m[0].length, kind: 'recharge', value: m[1] });
    }
  }

  if (!diceOnly && refIndex.regex) {
    const refRe = refIndex.regex;
    refRe.lastIndex = 0;
    while ((m = refRe.exec(norm)) !== null) {
      const id = refIndex.targets.get(m[0].toLowerCase());
      if (id) found.push({ start: m.index, end: m.index + m[0].length, kind: 'ref', value: id });
    }
  }
  if (found.length === 0) return;

  // When two matches overlap, the earlier one wins (a dice roll wins a tie).
  found.sort((a, b) => a.start - b.start || (a.kind === 'roll' ? -1 : 1) - (b.kind === 'roll' ? -1 : 1) || b.end - a.end);
  const accepted = [];
  let lastEnd = 0;
  found.forEach((f) => {
    if (f.start >= lastEnd) {
      accepted.push(f);
      lastEnd = f.end;
    }
  });

  const frag = document.createDocumentFragment();
  let pos = 0;
  accepted.forEach((f) => {
    if (f.start > pos) frag.appendChild(document.createTextNode(text.slice(pos, f.start)));
    const span = document.createElement('span');
    span.tabIndex = 0;
    if (f.kind === 'roll') {
      span.className = 'stat-click stat-roll';
      span.dataset.roll = f.value.replace(/\s+/g, ' ').trim();
      span.setAttribute('role', 'button');
    } else if (f.kind === 'recharge') {
      span.className = 'stat-click stat-recharge';
      span.dataset.recharge = f.value;
      span.setAttribute('role', 'button');
      span.title = 'Roll a d6 to see if this ability recharges';
    } else {
      span.className = 'stat-click stat-ref';
      span.dataset.ref = f.value;
      span.setAttribute('role', 'link');
    }
    span.textContent = text.slice(f.start, f.end);
    frag.appendChild(span);
    pos = f.end;
  });
  if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
  node.parentNode.replaceChild(frag, node);
}

function enrichStatBlock(block) {
  if (block.dataset.enriched === '1') return;
  block.dataset.enriched = '1';
  const refIndex = getStatRefIndex();

  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (parent && parent.closest('.stat-click, a, button, input, textarea, script, style, .stat-source')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  const nodes = [];
  let node;
  while ((node = walker.nextNode())) nodes.push(node);
  nodes.forEach((n) => enrichTextNode(n, refIndex));
}

// Makes every stat block inside rootEl (or rootEl itself) clickable, and adds the roll buttons to its tables.
function enrichStatBlocks(rootEl) {
  if (!rootEl) return;
  if (rootEl.matches && rootEl.matches('.stat-block')) enrichStatBlock(rootEl);
  rootEl.querySelectorAll('.stat-block').forEach(enrichStatBlock);
  addTableRollers(rootEl);
}

// ---- DICE ROLL POP-UPS ----
// Clicking a rollable value rolls it and shows a small square (a "card")
// pinned to the very top of the page, over the top bar. A card has three lines:
// who rolled what, the total, and the sum. Its top row holds the reroll icon,
// the green A (reroll with advantage), the red D (reroll with disadvantage)
// and the X.

// Rolls the expression once, or twice for advantage / disadvantage (keeping the higher / lower total).
// The discarded roll is kept so the pop-up can show it.
function rollWithMode(parsed, mode) {
  const first = rollParsedExpression(parsed);
  if (mode !== 'advantage' && mode !== 'disadvantage') return first;
  const second = rollParsedExpression(parsed);
  const keepFirst = mode === 'advantage' ? first.total >= second.total : first.total <= second.total;
  const kept = keepFirst ? first : second;
  const dropped = keepFirst ? second : first;
  return { rolls: kept.rolls, total: kept.total, mode: mode, dropped: dropped };
}

// The reroll icon: two arrows chasing each other's tail in a circle.
const REROLL_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>' +
  '<path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>';

// The dice values of a roll as "3 + 5", with the modifier after them ("3 + 5 + 2").
// The highest possible value is green and a 1 is red.
function appendRollParts(container, parsed, rolls) {
  rolls.forEach((value, index) => {
    if (index > 0) container.appendChild(document.createTextNode(' + '));
    const span = document.createElement('span');
    if (value === parsed.sides) span.className = 'roll-num-max';
    else if (value === 1) span.className = 'roll-num-min';
    span.textContent = value;
    container.appendChild(span);
  });
  const modifierText = formatRollModifier(parsed.modifier);
  if (modifierText) container.appendChild(document.createTextNode(modifierText));
}

// "9 + 2 = 11". A single die without a modifier is just "9".
function appendRollSum(container, parsed, rolls, total) {
  if (rolls.length === 0) {
    container.appendChild(document.createTextNode(String(total)));
    return;
  }
  appendRollParts(container, parsed, rolls);
  if (!(rolls.length === 1 && parsed.modifier === 0)) {
    container.appendChild(document.createTextNode(' = ' + total));
  }
}

// "1d20 + 2 = 9 + 2 = 11"
function renderRollFormula(el, parsed, rolls, total) {
  el.innerHTML = '';
  el.appendChild(document.createTextNode(parsed.count + 'd' + parsed.sides + formatRollModifier(parsed.modifier) + ' = '));
  appendRollSum(el, parsed, rolls, total);
}

function updateRollCard(card, parsed, result) {
  latestRollTotal = result.total;
  card._rollTotal = result.total;
  card.querySelector('.roll-card-total').textContent = result.total;
  renderRollFormula(card.querySelector('.roll-card-formula'), parsed, result.rolls, result.total);
  updateRollStrip();
}

// How many roll pop-ups fit side by side across the screen (always at least 4). When the window gets
// narrower, the oldest pop-ups are closed to make room (see trimRollCards).
const ROLL_CARD_WIDTH = 150; // keep in step with .roll-card in styles.css
const ROLL_CLEAR_ALL_WIDTH = 90; // room kept free for the "Close all" button in the title row
const ROLL_CARD_GAP = 8;     // keep in step with .roll-cards in styles.css

function getMaxRollCards() {
  if (combatSplit) {
    // In the title row of the maximized Combat pane: as many as fit on one line next to the buttons.
    const room = document.getElementById('rollDock').clientWidth - ROLL_CLEAR_ALL_WIDTH;
    return Math.max(1, Math.floor((room + ROLL_CARD_GAP) / (ROLL_CARD_WIDTH + ROLL_CARD_GAP)));
  }
  const available = window.innerWidth - 16;
  return Math.max(4, Math.floor((available + ROLL_CARD_GAP) / (ROLL_CARD_WIDTH + ROLL_CARD_GAP)));
}

function trimRollCards() {
  const cardsEl = document.getElementById('rollCards');
  if (!cardsEl) return;
  const max = getMaxRollCards();
  while (cardsEl.children.length > max) cardsEl.removeChild(cardsEl.firstChild);
  updateRollDock();
}

// The roll pop-ups live in a dock that is pinned to the very top of the page (see .roll-dock in styles.css),
// whatever panes are showing. Returns false only if the dock does not exist.
function syncRollDock() {
  const dock = document.getElementById('rollDock');
  if (!dock) return false;
  dock.classList.remove('hidden');
  return true;
}

// The one line "who what" at the top of a pop-up, for example "Living Cloudkill Initiative".
function setRollCardTitle(card, who, what) {
  const titleEl = card.querySelector('.roll-card-title');
  titleEl.innerHTML = '';
  if (who) {
    const whoEl = document.createElement('span');
    whoEl.className = 'roll-card-who';
    whoEl.textContent = who;
    titleEl.appendChild(whoEl);
  }
  if (who && what) titleEl.appendChild(document.createTextNode(' '));
  if (what) {
    const whatEl = document.createElement('span');
    whatEl.className = 'roll-card-what';
    whatEl.textContent = what;
    titleEl.appendChild(whatEl);
  }
  card.title = [who, what].filter(Boolean).join(' ');
}

// Builds an empty pop-up: a top row with the small icons (reroll, A, D, X), then the title, the total,
// the sum and the status line.
function createRollCard(who, what, withAdvantage) {
  const card = document.createElement('div');
  card.className = 'roll-card';
  card.innerHTML =
    '<div class="roll-card-bar">' +
    '<button type="button" class="roll-card-icon roll-card-reroll" title="Reroll" aria-label="Reroll">' + REROLL_ICON_SVG + '</button>' +
    (withAdvantage
      ? '<button type="button" class="roll-card-icon roll-card-adv" title="Reroll with advantage" aria-label="Reroll with advantage">A</button>' +
      '<button type="button" class="roll-card-icon roll-card-dis" title="Reroll with disadvantage" aria-label="Reroll with disadvantage">D</button>'
      : '') +
    '<button type="button" class="roll-card-icon roll-card-close" title="Close" aria-label="Close">\u00d7</button>' +
    '</div>' +
    '<div class="roll-card-title"></div>' +
    '<div class="roll-card-total"></div>' +
    '<div class="roll-card-formula"></div>' +
    '<div class="roll-card-status"></div>';
  setRollCardTitle(card, who, what);
  card.querySelector('.roll-card-close').addEventListener('click', () => {
    card.remove();
    updateRollDock();
  });
  return card;
}

const ABILITY_NAMES = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };

// Who made a roll: the creature whose stat block it is in (or the spell / entry the dice are in). In the
// Combat pane, each stat block belongs to one combatant, so that combatant's own name is used
// (for example "Goblin 2").
function getRollOwnerName(el) {
  const refCard = el.closest('.combat-ref-card');
  if (refCard) {
    const titleEl = refCard.querySelector('.combat-ref-title');
    return titleEl ? titleEl.textContent.trim() : '';
  }
  const spell = el.closest('details[id^="spell-"]');
  if (spell) return getMonsterTitle(spell.id);
  const monster = el.closest('details[id^="monster-"]');
  if (monster) return getMonsterTitle(monster.id);
  const counterPanel = el.closest('.counter-panel');
  if (counterPanel) {
    const combatant = combatants.find((c) => c.id === counterPanel.dataset.combatantId);
    return combatant ? combatant.name : '';
  }
  const block = el.closest('.stat-block');
  const head = block ? block.previousElementSibling : null;
  if (head && head.tagName === 'H4') {
    const owner = head.dataset.combatantId ? combatants.find((c) => c.id === head.dataset.combatantId) : null;
    return owner ? owner.name : head.textContent.trim();
  }
  return '';
}

// What the roll was, worked out from where it sits in the stat block:
// "Dexterity save", "Arcana check", "Initiative", "Scimitar attack",
// "Scimitar damage", ...
function getRollDescription(el, expression) {
  if (el.closest('details[id^="spell-"], .combat-ref-card')) return describeSpellRoll(el);

  const cell = el.closest('td');
  if (cell && cell.closest('.stat-abilities')) {
    let abilityCell = null;
    for (let n = cell.previousElementSibling; n; n = n.previousElementSibling) {
      if (n.tagName === 'TH') {
        abilityCell = n;
        break;
      }
    }
    const headRow = cell.closest('table').querySelector('thead tr');
    const index = Array.prototype.indexOf.call(cell.parentElement.children, cell);
    const headCell = headRow ? headRow.children[index] : null;
    const kind = headCell ? headCell.textContent.trim().toLowerCase() : '';
    const abbreviation = abilityCell ? abilityCell.textContent.trim().toLowerCase() : '';
    const name = ABILITY_NAMES[abbreviation] || (abilityCell ? abilityCell.textContent.trim() : 'Ability');
    return name + (kind === 'save' ? ' save' : kind === 'mod' ? ' check' : '');
  }

  const block = el.closest('p, li');
  if (!block) return '';

  // The closest bold label in front of the roll: "Initiative", "Skills",
  // "Scimitar", and so on.
  let strong = null;
  block.querySelectorAll('strong').forEach((s) => {
    if (s.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) strong = s;
  });
  const label = strong
    ? strong.textContent.trim().replace(/[.:]+$/, '').replace(/\s*\([^)]*\)\s*$/, '').trim()
    : '';
  const lower = label.toLowerCase();

  const range = document.createRange();
  range.selectNodeContents(block);
  range.setEndBefore(el);
  const before = range.toString();
  range.selectNodeContents(block);
  range.setStartAfter(el);
  const after = range.toString().slice(0, 90);

  if (lower === 'initiative') return 'Initiative';
  if (lower === 'skills') {
    const skill = before.split(/[,;]/).pop().replace(/^\s*Skills\s*/i, '').trim();
    return skill ? skill + ' check' : 'Skill check';
  }
  if (lower === 'saves' || lower === 'saving throws' || lower === 'saving throw') {
    const ability = before.split(/[,;]/).pop().replace(/^\s*(Saves|Saving Throws?)\s*/i, '').trim().toLowerCase();
    return (ABILITY_NAMES[ability.slice(0, 3)] || ability || 'Saving') + ' save';
  }
  if (lower === 'hp') return 'Hit points';
  if (lower === 'ac') return 'Armor class';
  if (lower === 'cr') return /PB\s*$/i.test(before) ? 'Proficiency bonus' : 'Challenge rating';
  if (!label) return '';
  if (/^\s*to hit/i.test(after)) return label + ' attack';
  if (/d\d/i.test(expression) && /^[^.]{0,70}\bdamage\b/i.test(after)) return label + ' damage';
  return label;
}

function describeRollSource(el) {
  const what = getRollDescription(el, el.dataset.roll || '');
  return { who: getRollOwnerName(el), what: what, kind: rollTargetKind(el, what) };
}

// "initiative" for the roll of the Initiative line of a stat block, "maxhp" for the dice of its HP line, and
// null for every other roll (an ability that happens to have such a name, an attack, a saving throw, ...).
function rollTargetKind(el, what) {
  const label = what === 'Initiative' ? 'Initiative' : what === 'Hit points' ? 'HP' : '';
  if (!label) return null;
  const block = el.closest('p, li');
  if (!block) return null;
  let strong = null;
  block.querySelectorAll('strong').forEach((s) => {
    if (s.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) strong = s;
  });
  if (!strong || strong.textContent.trim() !== label || strong.querySelector('em')) return null;
  return label === 'Initiative' ? 'initiative' : 'maxhp';
}

// Which combatant(s) such a roll belongs to:
//   - rolled in a stat block in the Combat pane: that one combatant
//   - rolled in a stat block in the Reference pane: every combatant that uses that stat block
// Returns null if no combatant is connected to the stat block (then the pop-up gets no "Add to Combatant" button).
function getRollTargetContext(el) {
  const entry = el.closest('.combat-statblock-entry');
  if (entry) {
    const owner = combatants.find((c) => c.id === entry.dataset.combatantId);
    return owner ? { combatantId: owner.id } : null;
  }
  const monster = el.closest('details[id^="monster-"]');
  if (monster && combatants.some((c) => c.statBlockId === monster.id)) return { statBlockId: monster.id };
  return null;
}

function updateInitiativeButton(card) {
  const btn = card.querySelector('.roll-card-add');
  if (!btn) return;
  btn.textContent = card._added ? 'Added' : 'Add to Combatant';
  btn.disabled = !!card._added;
  btn.classList.toggle('is-added', !!card._added);
}

let rollChoiceOpen = false; // true while the "top one or all" question is on screen

// The "Add to Combatant" button of an initiative or max HP pop-up. It works once per pop-up: after it has been
// used, the button is used up, even if the pop-up is rerolled afterwards.
async function addRollToCombatants(card) {
  const context = card._targetContext;
  const kind = card._targetKind;
  if (!context || !kind || card._added) return;
  if (rollChoiceOpen) return;
  const noun = kind === 'maxhp' ? 'max HP' : 'initiative';

  const linked = context.combatantId
    ? combatants.filter((c) => c.id === context.combatantId)
    : sortedCombatants().filter((c) => c.statBlockId === context.statBlockId);
  if (linked.length === 0) {
    showToast('No combatant is connected to this stat block any more');
    return;
  }

  let targets;
  if (linked.length === 1) {
    targets = [linked[0]];
  } else {
    rollChoiceOpen = true;
    let choice;
    try {
      choice = await showModal(
        linked.length + ' combatants use this stat block. Give the ' + noun + ' ' + card._rollTotal + ' to which of them?',
        [
          { label: 'Top one (' + linked[0].name + ')', value: 'top', className: 'btn-primary' },
          { label: 'All ' + linked.length, value: 'all', className: 'btn-primary' },
          { label: 'Cancel', value: 'cancel', className: 'btn-secondary' }
        ]
      );
    } finally {
      rollChoiceOpen = false;
    }
    if (choice === 'top') targets = [linked[0]];
    else if (choice === 'all') targets = linked;
    else return;
  }

  const ids = targets.map((c) => c.id);
  const value = kind === 'maxhp' ? Math.max(1, card._rollTotal) : card._rollTotal; // read after the question: the pop-up may have been rerolled meanwhile
  const live = combatants.filter((c) => ids.indexOf(c.id) !== -1);
  card._added = true;
  updateInitiativeButton(card);
  if (live.length === 0) return;

  const changed = live.filter((c) => (kind === 'maxhp' ? c.maxHp : c.initiative) !== value);
  if (changed.length > 0) {
    pushUndoSnapshot();
    changed.forEach((c) => {
      if (kind === 'maxhp') setCombatantMaxHp(c, value);
      else c.initiative = value;
    });
    render();
  }
  const what = kind === 'maxhp' ? 'max HP' : 'initiative';
  showToast(
    live.length === 1
      ? live[0].name + ' has ' + what + ' ' + value + '.'
      : live.length + ' combatants have ' + what + ' ' + value + '.'
  );
}

// The "close all" cross is only shown while two or more roll cards are open.
function updateRollDock() {
  const cardsEl = document.getElementById('rollCards');
  const clearBtn = document.getElementById('rollDockClearAll');
  if (cardsEl && clearBtn) clearBtn.classList.toggle('hidden', cardsEl.children.length < 2);
  updateRollStrip();
}

// Gives the elements that use one of the two changing heights (see the top of styles.css) its new value, and
// does nothing when it is the same as before.
const layoutHeights = {};

function setLayoutHeight(name, pixels, selector) {
  if (layoutHeights[name] === pixels) return;
  layoutHeights[name] = pixels;
  document.querySelectorAll(selector).forEach((el) => el.style.setProperty(name, pixels + 'px'));
}

// The top bar grows to the height of the tallest open roll pop-up (so the pop-ups sit entirely inside it) and
// goes back to its normal height when they are all closed. --roll-strip is that height. While a pane is
// maximized the top bar is hidden, so the page content is moved down by the same amount instead. When the
// pop-ups are in the title row of the maximized Combat pane, that row grows by itself.
function updateRollStrip() {
  const cardsEl = document.getElementById('rollCards');
  let strip = 0;
  if (!combatSplit && cardsEl && cardsEl.children.length > 0) strip = Math.ceil(cardsEl.getBoundingClientRect().height) + 16;
  setLayoutHeight('--roll-strip', strip, '.app-header, .app, .columns-wrap');
}

function rollFromStatBlock(expression, sourceEl) {
  const parsed = parseRollExpression(expression);
  if (!parsed) {
    showToast('Could not read "' + expression + '" as a roll');
    return;
  }
  const result = rollParsedExpression(parsed);
  const source = sourceEl ? describeRollSource(sourceEl) : { who: '', what: '', kind: null };

  const cardsEl = document.getElementById('rollCards');
  if (!cardsEl || !syncRollDock()) {
    const who = [source.who, source.what].filter(Boolean).join(' \u00b7 ');
    showToast(
      (who ? who + ': ' : '') +
      'Rolled ' + parsed.count + 'd' + parsed.sides + formatRollModifier(parsed.modifier) +
      ': [' + result.rolls.join(', ') + ']' + formatRollModifier(parsed.modifier) + ' = ' + result.total,
      5000
    );
    return;
  }

  const card = createRollCard(source.who, source.what, true);

  // Only the roll of an Initiative line or an HP line of a stat block that has a combatant gets the
  // "Add to Combatant" button.
  const context = source.kind ? getRollTargetContext(sourceEl) : null;
  if (context) {
    card._targetContext = context;
    card._targetKind = source.kind;
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn-primary roll-card-add';
    addBtn.textContent = 'Add to Combatant';
    addBtn.addEventListener('click', () => addRollToCombatants(card));
    card.appendChild(addBtn);
  }
  updateRollCard(card, parsed, result);

  card.querySelector('.roll-card-reroll').addEventListener('click', () => {
    updateRollCard(card, parsed, rollWithMode(parsed, ''));
  });
  card.querySelector('.roll-card-adv').addEventListener('click', () => {
    updateRollCard(card, parsed, rollWithMode(parsed, 'advantage'));
  });
  card.querySelector('.roll-card-dis').addEventListener('click', () => {
    updateRollCard(card, parsed, rollWithMode(parsed, 'disadvantage'));
  });

  cardsEl.appendChild(card);
  trimRollCards();
}

// ---- RECHARGE ROLLS ----
// "Recharge 4-6" means: roll a d6; on a 4, 5 or 6 the ability is available again. Clicking it rolls that d6
// and, when the ability is shown in the Combat pane and has its own checkbox, unticks the box on a success.

// The bold name that sits in front of a clickable value ("Fire Breath (Recharge 5-6)"), without the final dot.
function getAbilityLabelFor(el) {
  const counterLabel = el.closest ? el.closest('.counter-label') : null;
  if (counterLabel) return counterLabel.textContent.trim();
  const block = el.closest ? el.closest('p, li') : null;
  if (!block) return '';
  let strong = null;
  block.querySelectorAll('strong').forEach((s) => {
    if (s === el || s.contains(el) || (s.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) strong = s;
  });
  return strong ? strong.textContent.trim().replace(/[.:]+$/, '').trim() : '';
}

// The ability's name without any bracketed notes, normalised so two spellings of it compare equal.
function counterBaseName(label) {
  return scNorm(String(label).replace(/\([^)]*\)/g, ' ').replace(/[.:]+\s*$/, ''));
}

// Finds the combatant and the checkbox row that belong to a recharge value clicked in the Combat pane.
function findRechargeTargetFor(el) {
  const entry = el.closest ? el.closest('.combat-statblock-entry') : null;
  if (!entry) return null;
  const combatant = combatants.find((c) => c.id === entry.dataset.combatantId);
  if (!combatant || !combatant.statBlockId) return null;
  // Clicked in the label of a checkbox row: that row is the one.
  const row = el.closest('.counter-row');
  if (row) {
    const box = row.querySelector('.counter-box');
    const rowGroup = getCounterGroups(combatant.statBlockId).find((g) => box && g.key === box.dataset.key && g.kind === 'recharge');
    return rowGroup ? { combatant: combatant, group: rowGroup, entry: entry } : null;
  }
  const label = getAbilityLabelFor(el);
  if (!label) return null;
  const wanted = counterBaseName(label);
  const candidates = getCounterGroups(combatant.statBlockId).filter((g) => g.kind === 'recharge' && counterBaseName(g.label) === wanted);
  if (candidates.length !== 1) return null;
  return { combatant: combatant, group: candidates[0], entry: entry };
}

// A recharged ability is available again, so its box is unticked. Returns true if a box was changed.
function applyRechargeToCheckbox(target) {
  if (!target) return false;
  const state = getCounterState(target.combatant, target.group);
  if (!state.some(Boolean)) return false;
  if (!target.combatant.counters) target.combatant.counters = {};
  target.combatant.counters[target.group.key] = state.map(() => false);
  target.entry.querySelectorAll('.counter-box').forEach((box) => {
    if (box.dataset.key === target.group.key) box.checked = false;
  });
  combatStatBlockKey = computeCombatStatBlockKey();
  save();
  return true;
}

function updateRechargeCard(card, minValue, die, boxChanged) {
  const ok = die >= minValue;
  card.querySelector('.roll-card-total').textContent = die;
  card.querySelector('.roll-card-formula').textContent = 'Recharge ' + (minValue >= 6 ? '6' : minValue + '\u20136') + ' (d6)';
  const statusEl = card.querySelector('.roll-card-status');
  statusEl.className = 'roll-card-status ' + (ok ? 'ok' : 'bad');
  statusEl.textContent = ok ? (boxChanged ? 'Recharged! Box unticked.' : 'Recharged!') : 'Not recharged.';
  updateRollStrip();
}

function rollRechargeFromStatBlock(minValue, sourceEl) {
  const abilityLabel = getAbilityLabelFor(sourceEl);
  const abilityName = abilityLabel.replace(/\s*\([^)]*\)/g, '').trim() || 'Ability';
  const target = findRechargeTargetFor(sourceEl);
  const who = getRollOwnerName(sourceEl);
  const what = abilityName + ' recharge';

  let die = rollDie(6);
  let boxChanged = die >= minValue ? applyRechargeToCheckbox(target) : false;

  const cardsEl = document.getElementById('rollCards');
  if (!cardsEl || !syncRollDock()) {
    showToast(
      (who ? who + ': ' : '') + what + ' (' + (minValue >= 6 ? '6' : minValue + '\u20136') + '): rolled ' + die + ' \u2014 ' +
      (die >= minValue ? 'recharged!' : 'not recharged.'),
      5000
    );
    return;
  }

  const card = createRollCard(who, what, false);
  updateRechargeCard(card, minValue, die, boxChanged);

  card.querySelector('.roll-card-reroll').addEventListener('click', () => {
    die = rollDie(6);
    boxChanged = die >= minValue ? applyRechargeToCheckbox(findRechargeTargetFor(sourceEl)) : false;
    updateRechargeCard(card, minValue, die, boxChanged);
  });

  cardsEl.appendChild(card);
  trimRollCards();
}

// ---- DAMAGE / HEALING POP-UP (click a combatant's current HP) ----
// Works like Improved Initiative: one number field, already filled with the total of the latest dice roll.
// A positive number is damage (HP never drops below 0); a negative number is healing (never above max HP).

function showDamagePrompt(combatant) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('modalOverlay');
    const messageEl = document.getElementById('modalMessage');
    const buttonsEl = document.getElementById('modalButtons');

    const hpText =
      typeof combatant.hp === 'number'
        ? ' (HP ' + combatant.hp + (typeof combatant.maxHp === 'number' ? '/' + combatant.maxHp : '') + ')'
        : '';
    messageEl.textContent = 'Apply damage or healing to ' + combatant.name + hpText;
    buttonsEl.innerHTML = '';

    const hint = document.createElement('p');
    hint.className = 'modal-hint';
    hint.textContent = 'A positive number is damage. A negative number is healing.';
    messageEl.insertAdjacentElement('afterend', hint);

    const input = document.createElement('input');
    input.type = 'number';
    input.step = '1';
    input.className = 'modal-input';
    input.value = String(latestRollTotal);
    hint.insertAdjacentElement('afterend', input);

    const finish = (value) => {
      hint.remove();
      input.remove();
      overlay.classList.add('hidden');
      resolve(value);
    };
    const submit = () => {
      const amount = parseInt(input.value, 10);
      if (isNaN(amount)) {
        showToast('Enter a whole number');
        input.focus();
        return;
      }
      finish(amount);
    };

    const okBtn = document.createElement('button');
    okBtn.textContent = 'Apply';
    okBtn.className = 'btn-primary';
    okBtn.addEventListener('click', submit);
    const cancelBtn = document.createElement('button');
    cancelBtn.textContent = 'Cancel';
    cancelBtn.className = 'btn-secondary';
    cancelBtn.addEventListener('click', () => finish(null));
    buttonsEl.appendChild(okBtn);
    buttonsEl.appendChild(cancelBtn);

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
      }
    });

    overlay.classList.remove('hidden');
    input.focus();
    input.select();
  });
}

function applyDamageOrHealing(combatant, amount) {
  if (amount === 0) return;
  const max = typeof combatant.maxHp === 'number' ? combatant.maxHp : null;
  const current = typeof combatant.hp === 'number' ? combatant.hp : max;
  if (current === null) return;

  pushUndoSnapshot();
  let message;
  if (amount > 0) {
    combatant.hp = Math.max(0, current - amount);
    message = amount + ' damage applied to ' + combatant.name + '.';
  } else {
    const healed = -amount;
    combatant.hp = max === null ? current + healed : Math.min(max, current + healed);
    message = healed + ' HP restored to ' + combatant.name + '.';
  }
  render();
  showToast(message + ' HP is now ' + combatant.hp + (max !== null ? '/' + max : '') + '.', 3500);
}

async function openDamagePrompt(id) {
  const combatant = combatants.find((c) => c.id === id);
  if (!combatant) return;
  if (typeof combatant.hp !== 'number' && typeof combatant.maxHp !== 'number') {
    showToast('Type a max HP for ' + combatant.name + ' first');
    return;
  }
  const amount = await showDamagePrompt(combatant);
  if (amount === null) return;
  applyDamageOrHealing(combatant, amount);
}

// ---- INITIATIVE AND MAX HP POP-UPS (click the initiative or max HP field of a combatant that has a stat block) ----
// Roll it (the d20 + the Initiative modifier, or the HP dice of the stat block), roll with advantage, roll with
// disadvantage, or type a number and press "Add manually". The result goes to that one combatant.

function combatantHasStatBlock(combatant) {
  return !!(combatant && combatant.statBlockId && lazyEntryHtml.has(combatant.statBlockId));
}

function getCombatantInitiativeModifier(combatant) {
  const html = lazyEntryHtml.get(combatant.statBlockId);
  if (!html) return 0;
  const holder = document.createElement('div');
  holder.innerHTML = html;
  return readInitiativeModifier(holder.querySelector('.stat-block'));
}

// The HP dice of a stat block ("HP 7 (2d6)" gives 2d6) and the printed HP number. Either can be missing.
function getCombatantHpInfo(combatant) {
  const html = lazyEntryHtml.get(combatant.statBlockId);
  const holder = document.createElement('div');
  holder.innerHTML = html || '';
  const statBlockEl = holder.querySelector('.stat-block');
  const printed = readStatBlockNumber(statBlockEl, 'HP');
  let parsed = null;
  if (statBlockEl) {
    statBlockEl.querySelectorAll('p > strong').forEach((label) => {
      if (parsed || label.textContent.trim() !== 'HP') return;
      const match = /(\d*d\d+(?:\s*[+\-\u2212]\s*\d+)?)/i.exec(label.parentElement.textContent);
      if (match) parsed = parseRollExpression(match[1]);
    });
  }
  return { parsed: parsed, printed: printed };
}

// Gives a combatant a new max HP. The damage it has already taken is kept.
function setCombatantMaxHp(combatant, newMax) {
  const oldMax = typeof combatant.maxHp === 'number' ? combatant.maxHp : null;
  const oldHp = typeof combatant.hp === 'number' ? combatant.hp : null;
  const damage = oldMax !== null && oldHp !== null ? Math.max(0, oldMax - oldHp) : 0;
  combatant.maxHp = newMax;
  combatant.hp = Math.max(0, newMax - damage);
}

// Resolves with { mode: 'normal' | 'advantage' | 'disadvantage' } or { mode: 'manual', value }, or null if cancelled.
function showRollPrompt(title, initialValue) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('modalOverlay');
    const messageEl = document.getElementById('modalMessage');
    const buttonsEl = document.getElementById('modalButtons');

    messageEl.textContent = title;
    buttonsEl.innerHTML = '';

    const panel = document.createElement('div');
    panel.className = 'init-prompt';

    const rollRow = document.createElement('div');
    rollRow.className = 'init-prompt-rolls';
    [
      { label: 'Roll', mode: 'normal', className: 'btn-primary' },
      { label: 'Advantage', mode: 'advantage', className: 'btn-secondary' },
      { label: 'Disadvantage', mode: 'disadvantage', className: 'btn-secondary' }
    ].forEach((info) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = info.className;
      btn.textContent = info.label;
      btn.addEventListener('click', () => finish({ mode: info.mode }));
      rollRow.appendChild(btn);
    });

    const manualRow = document.createElement('div');
    manualRow.className = 'init-prompt-manual';
    const input = document.createElement('input');
    input.type = 'number';
    input.step = 'any';
    input.value = String(initialValue);
    input.setAttribute('aria-label', 'Value');
    const manualBtn = document.createElement('button');
    manualBtn.type = 'button';
    manualBtn.className = 'btn-primary';
    manualBtn.textContent = 'Add manually';
    manualRow.appendChild(input);
    manualRow.appendChild(manualBtn);

    panel.appendChild(rollRow);
    panel.appendChild(manualRow);
    messageEl.insertAdjacentElement('afterend', panel);

    const finish = (result) => {
      panel.remove();
      overlay.classList.add('hidden');
      resolve(result);
    };
    const submitManual = () => {
      const value = parseFloat(input.value);
      if (isNaN(value)) {
        showToast('Enter a number');
        input.focus();
        return;
      }
      finish({ mode: 'manual', value: value });
    };

    manualBtn.addEventListener('click', submitManual);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitManual();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
      }
    });

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.className = 'btn-secondary';
    cancelBtn.addEventListener('click', () => finish(null));
    buttonsEl.appendChild(cancelBtn);

    overlay.classList.remove('hidden');
    input.focus();
    input.select();
  });
}

async function openInitiativePrompt(id) {
  const asked = combatants.find((c) => c.id === id);
  if (!asked) return;
  const choice = await showRollPrompt('Initiative for ' + asked.name, asked.initiative);
  if (!choice) return;

  const combatant = combatants.find((c) => c.id === id);
  if (!combatant) return;

  if (choice.mode === 'manual') {
    if (choice.value === combatant.initiative) return;
    pushUndoSnapshot();
    combatant.initiative = choice.value;
    render();
    showToast(combatant.name + ' has initiative ' + choice.value + '.');
    return;
  }

  const modifier = getCombatantInitiativeModifier(combatant);
  const roll = rollInitiativeD20(choice.mode);
  const total = roll.die + modifier;

  pushUndoSnapshot();
  combatant.initiative = total;
  render();

  let rollText;
  if (choice.mode === 'advantage') rollText = 'advantage: ' + roll.rolls.join(', ') + ' \u2192 ' + roll.die;
  else if (choice.mode === 'disadvantage') rollText = 'disadvantage: ' + roll.rolls.join(', ') + ' \u2192 ' + roll.die;
  else rollText = 'd20: ' + roll.die;
  const modText = modifier === 0 ? '' : modifier > 0 ? ' + ' + modifier : ' - ' + Math.abs(modifier);
  showToast(combatant.name + ' has initiative ' + total + ' (' + rollText + modText + ')', 4000);
}

async function openMaxHpPrompt(id) {
  const asked = combatants.find((c) => c.id === id);
  if (!asked) return;
  const choice = await showRollPrompt('Max HP for ' + asked.name, typeof asked.maxHp === 'number' ? asked.maxHp : '');
  if (!choice) return;

  const combatant = combatants.find((c) => c.id === id);
  if (!combatant) return;

  let value;
  let rollText = '';
  if (choice.mode === 'manual') {
    value = Math.max(1, Math.round(choice.value));
  } else {
    const info = getCombatantHpInfo(combatant);
    if (info.parsed) {
      const result = rollWithMode(info.parsed, choice.mode === 'normal' ? '' : choice.mode);
      value = Math.max(1, result.total);
      rollText =
        ' (' + info.parsed.count + 'd' + info.parsed.sides + formatRollModifier(info.parsed.modifier) + ': ' +
        result.rolls.join(' + ') + formatRollModifier(info.parsed.modifier) + (result.mode ? ', ' + result.mode : '') + ')';
    } else if (typeof info.printed === 'number') {
      value = info.printed;
    } else {
      showToast('This stat block has no HP to roll');
      return;
    }
  }
  if (value === combatant.maxHp) return;

  pushUndoSnapshot();
  setCombatantMaxHp(combatant, value);
  render();
  showToast(combatant.name + ' has max HP ' + value + rollText + '.', 4000);
}

// ---- REROLL ALL INITIATIVE ----
// Rerolls the initiative of every combatant that has a connected stat block (d20 + its Initiative modifier),
// with Advantage or Disadvantage when one of those is ticked. With Spread ticked, the combatants WITH a stat
// block are rerolled until the turn order alternates between combatants with and without a stat block as well
// as it can (the start and the end of the list count as neighbours). Combatants without a stat block are never
// rerolled and no combatant is ever added.

const SPREAD_MAX_TRIES = 1000;

// How many neighbouring pairs (the last one and the first one are neighbours too) are both with, or both
// without, a connected stat block.
function countSameTypeNeighbours(sorted) {
  const n = sorted.length;
  if (n < 2) return 0;
  let score = 0;
  for (let i = 0; i < n; i++) {
    if (combatantHasStatBlock(sorted[i]) === combatantHasStatBlock(sorted[(i + 1) % n])) score += 1;
  }
  return score;
}

function rerollAllInitiative() {
  const monsters = combatants.filter((c) => combatantHasStatBlock(c));
  if (monsters.length === 0) {
    showToast('No combatant has a connected stat block');
    return;
  }

  const advChecked = document.getElementById('rerollAdvCheck').checked;
  const disChecked = document.getElementById('rerollDisCheck').checked;
  const spread = document.getElementById('rerollSpreadCheck').checked;
  const mode = advChecked ? 'advantage' : disChecked ? 'disadvantage' : 'normal';

  const modifiers = new Map(monsters.map((c) => [c.id, getCombatantInitiativeModifier(c)]));
  const rollFor = (c, rollMode) => rollInitiativeD20(rollMode).die + modifiers.get(c.id);

  pushUndoSnapshot();
  monsters.forEach((c) => {
    c.initiative = rollFor(c, spread ? 'normal' : mode);
  });

  let message = 'Rerolled initiative for ' + plural(monsters.length, 'combatant', 'combatants');

  const withoutCount = combatants.length - monsters.length;
  if (spread && withoutCount > 0) {
    // The best possible number of same-type neighbours in a circle is the difference between the two counts.
    const target = Math.abs(withoutCount - monsters.length);
    let score = countSameTypeNeighbours(sortedCombatants());
    let tries = 0;
    while (score > target && tries < SPREAD_MAX_TRIES) {
      tries += 1;
      const sorted = sortedCombatants();
      const n = sorted.length;
      // The combatants with a stat block that do not fit: the ones next to another one with a stat block.
      const misfits = sorted.filter(
        (c, i) => combatantHasStatBlock(c) && (combatantHasStatBlock(sorted[(i + 1) % n]) || combatantHasStatBlock(sorted[(i - 1 + n) % n]))
      );
      const toReroll = misfits.length > 0 ? misfits : monsters;
      const previous = toReroll.map((c) => c.initiative);
      toReroll.forEach((c) => {
        c.initiative = rollFor(c, 'normal');
      });
      const newScore = countSameTypeNeighbours(sortedCombatants());
      if (newScore > score) {
        toReroll.forEach((c, i) => {
          c.initiative = previous[i];
        });
      } else {
        score = newScore;
      }
    }
    if (score > target) message += ' (Spread: closest order found)';
  }

  render();
  showToast(message);
}

// Advantage, Disadvantage and Spread: at most one of them can be ticked.
function handleRerollCheckChange(changedId) {
  const box = document.getElementById(changedId);
  if (!box || !box.checked) return;
  ['rerollAdvCheck', 'rerollDisCheck', 'rerollSpreadCheck'].forEach((id) => {
    if (id !== changedId) document.getElementById(id).checked = false;
  });
}

// ---- REFERENCE POP-UPS IN THE COMBAT PANE ----
// When the Reference pane is hidden (the Combat pane is maximized), clicking a
// spell or condition in the Combat pane's stat block shows that Reference
// entry in a box under the stat block instead of jumping to the Reference pane.

function isReferencePaneCollapsed() {
  const pane = document.getElementById('paneLookup');
  return !pane || pane.classList.contains('column-collapsed');
}

function clearReferencePopups() {
  const container = document.getElementById('combatReferencePopups');
  if (container) container.innerHTML = '';
}

function showReferencePopup(targetId) {
  const target = document.getElementById(targetId);
  const container = document.getElementById('combatReferencePopups');
  if (!target || !container) {
    showToast('That entry could not be found');
    return;
  }
  fillLazyEntry(target, true);
  enrichSpellEntry(target);

  const summaryEl = target.querySelector(':scope > summary');
  const bodyEl = target.querySelector(':scope > .condition-body, :scope > .dropdown-body');

  Array.from(container.children).forEach((existing) => {
    if (existing.dataset.target === targetId) container.removeChild(existing);
  });

  const card = document.createElement('div');
  card.className = 'combat-ref-card';
  card.dataset.target = targetId;

  const head = document.createElement('div');
  head.className = 'combat-ref-head';
  const title = document.createElement('h4');
  title.className = 'combat-ref-title';
  title.textContent = summaryEl ? summaryEl.textContent.trim() : targetId;
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'combat-ref-close';
  closeBtn.setAttribute('aria-label', 'Close');
  closeBtn.textContent = '\u00d7';
  closeBtn.addEventListener('click', () => card.remove());
  head.appendChild(title);
  head.appendChild(closeBtn);
  card.appendChild(head);

  // Copy the entry's own content (not its search bars or nested entries).
  const content = document.createElement('div');
  content.className = 'dropdown-body combat-ref-body';
  if (bodyEl) {
    Array.from(bodyEl.children).forEach((child) => {
      if (
        child.tagName === 'DETAILS' ||
        child.classList.contains('dropdown-search-row') ||
        child.classList.contains('add-to-combat-row') ||
        child.classList.contains('imported-actions') ||
        child.classList.contains('condition-list')
      ) {
        return;
      }
      content.appendChild(child.cloneNode(true));
    });
  }
  card.appendChild(content);

  container.appendChild(card);
  while (container.children.length > 6) container.removeChild(container.firstChild);
  card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// A click on a spell or condition name inside a stat block.
function openStatReference(targetId, sourceEl) {
  if (!document.getElementById(targetId)) {
    showToast('That entry could not be found');
    return;
  }
  if (sourceEl.closest('#paneGroup') && isReferencePaneCollapsed()) {
    showReferencePopup(targetId);
    return;
  }
  const sourceDetails = sourceEl.closest('details');
  openReference(targetId, sourceDetails ? sourceDetails.id : null);
}

function handleStatClick(el) {
  if (el.dataset.recharge) rollRechargeFromStatBlock(parseInt(el.dataset.recharge, 10), el);
  else if (el.dataset.roll) rollFromStatBlock(el.dataset.roll, el);
  else if (el.dataset.ref) openStatReference(el.dataset.ref, el);
}

// ---- ROLL BUTTONS ON TABLES ----
// Every table whose header is a die ("d6", "1d100", "d100 + Mod", ...) gets a small bar above it with a Roll
// button. The button rolls that die, marks the matching row and shows it next to the button (with working links).
// This is worked out from the table itself when its dropdown is filled, so a table added to a data file later,
// or an imported stat block with such a table, gets its button without any extra work.
// Three special kinds are supported as well:
//   - a header such as "Bardic Insp. Die": the size of the die can be chosen
//   - "Roll" above a column of numbers: a d20 plus a modifier
//   - a table with one row of number ranges per situation (the Teleport spell): the situation can be chosen

const TABLE_DIE_HEADER = /^(\d*)d\s?(\d+|%)(?:\s*\+\s*([^()]+?))?(?:\s*\(([^)]*)\))?$/i;

function cellText(cell) {
  return cell.textContent.replace(/[\u00a0\s]+/g, ' ').trim();
}

function parseTableDie(text) {
  if (/^bardic insp\w*\.? die$/i.test(text)) return { count: 1, sides: 0, label: 'Bardic die' };
  if (/^roll$/i.test(text)) return { count: 1, sides: 20, modifier: 'Mod', label: 'd20 + Mod' };
  const m = TABLE_DIE_HEADER.exec(text);
  if (!m) return null;
  const count = m[1] ? parseInt(m[1], 10) : 1;
  const sides = m[2] === '%' ? 100 : parseInt(m[2], 10);
  const die = (count > 1 ? count : '') + 'd' + sides;
  return { count: count, sides: sides, modifier: m[3] || '', label: die + (m[3] ? ' + ' + m[3] : '') + (m[4] ? ' (' + m[4] + ')' : '') };
}

// "01-20", "7", "00", "91+" -> { min, max }. "00" is 100 on a d100.
function parseTableRange(text, sides) {
  const m = /^(\d+)\s*(?:[-\u2013\u2014]\s*(\d+)|(\+))?$/.exec(text);
  if (!m) return null;
  const read = (digits) => (parseInt(digits, 10) === 0 ? sides || 100 : parseInt(digits, 10));
  const min = read(m[1]);
  const max = m[3] ? Infinity : m[2] ? read(m[2]) : min;
  return max >= min ? { min: min, max: max } : null;
}

// Reads a table. Returns null (no roll button), or { rolls: [ { die, entries: [ { min, max, cells, values } ] } ] }
// or, for the kind with one row per situation, { matrix: [ { name, entries } ], die }.
function readRollTable(table) {
  const rows = Array.from(table.rows);
  let headerIndex = -1;
  for (let i = 0; i < Math.min(rows.length, 2) && headerIndex === -1; i++) {
    if (Array.from(rows[i].cells).some((cell) => parseTableDie(cellText(cell)))) headerIndex = i;
  }
  if (headerIndex === -1) return readMatrixRollTable(rows);

  const headers = Array.from(rows[headerIndex].cells);
  const dice = headers.map((cell) => parseTableDie(cellText(cell)));
  const rolls = [];
  dice.forEach((die, column) => {
    if (!die) return;
    // The columns that belong to this die: the first ones after it that are not dice themselves.
    let first = column + 1;
    while (first < headers.length && dice[first]) first += 1;
    let last = first;
    while (last < headers.length && !dice[last]) last += 1;
    if (first >= headers.length) return;

    const entries = [];
    rows.slice(headerIndex + 1).forEach((row) => {
      const range = row.cells[column] ? parseTableRange(cellText(row.cells[column]), die.sides) : null;
      if (!range) return;
      const values = [];
      for (let c = first; c < last; c++) {
        if (row.cells[c]) values.push({ header: cellText(headers[c]), cell: row.cells[c] });
      }
      entries.push({ min: range.min, max: range.max, cells: [row.cells[column]].concat(values.map((v) => v.cell)), values: values });
    });
    if (entries.length < 2) return;

    // "d100 | Effect | d100 | Effect" is one table printed in two halves.
    const sameDie = rolls.find((roll) => roll.die.label === die.label);
    if (sameDie) sameDie.entries = sameDie.entries.concat(entries);
    else rolls.push({ die: die, entries: entries });
  });
  return rolls.length > 0 ? { rolls: rolls } : null;
}

function readMatrixRollTable(rows) {
  if (rows.length < 3 || rows[0].cells.length < 4) return null;
  const headers = Array.from(rows[0].cells);
  const matrix = [];
  for (const row of rows.slice(1)) {
    const entries = [];
    for (let c = 1; c < row.cells.length; c++) {
      const text = cellText(row.cells[c]);
      const range = /^\d+[-\u2013]\d+$/.test(text) ? parseTableRange(text, 100) : null;
      if (range) entries.push({ min: range.min, max: range.max, cells: [row.cells[c]], values: [{ header: '', cell: headers[c] }] });
      else if (!/^[-\u2013\u2014]?$/.test(text)) return null;
    }
    if (entries.length === 0 || entries[0].min !== 1 || entries[entries.length - 1].max !== 100) return null;
    matrix.push({ name: cellText(row.cells[0]), entries: entries });
  }
  return { matrix: matrix, die: { count: 1, sides: 100, label: 'd100' } };
}

function addTableRollers(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll('table:not([data-roll-table])').forEach((table) => {
    const info = readRollTable(table);
    table.dataset.rollTable = info ? '1' : '0';
    if (!info) return;

    const bar = document.createElement('div');
    bar.className = 'table-roll-bar';
    if (info.matrix) {
      const select = document.createElement('select');
      select.className = 'table-roll-select';
      select.setAttribute('aria-label', 'Row');
      info.matrix.forEach((row, i) => select.add(new Option(row.name, String(i))));
      bar.appendChild(select);
    }
    (info.matrix ? [{ die: info.die }] : info.rolls).forEach((roll, i) => {
      if (roll.die.sides === 0) {
        const select = document.createElement('select');
        select.className = 'table-roll-select';
        select.setAttribute('aria-label', 'Size of the die');
        [6, 8, 10, 12].forEach((sides) => select.add(new Option('d' + sides, String(sides))));
        bar.appendChild(select);
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn-secondary table-roll-btn';
      button.dataset.roll = String(i);
      button.textContent = 'Roll ' + roll.die.label;
      bar.appendChild(button);
      if (roll.die.modifier) {
        const input = document.createElement('input');
        input.type = 'text';
        input.inputMode = 'numeric';
        input.className = 'table-roll-mod';
        input.value = '+0';
        input.setAttribute('aria-label', roll.die.modifier);
        bar.appendChild(input);
      }
    });
    const result = document.createElement('div');
    result.className = 'table-roll-result hidden';
    result.setAttribute('aria-live', 'polite');
    bar.appendChild(result);
    table.parentNode.insertBefore(bar, table);
  });
}

// "12", "+12", "- 3" -> a whole number (0 when it is something else).
function readTypedModifier(text) {
  const value = parseInt(String(text).replace(/\u2212/g, '-').replace(/\s+/g, ''), 10);
  return isNaN(value) ? 0 : value;
}

function formatTypedModifier(value) {
  return (value < 0 ? '-' : '+') + Math.abs(value);
}

function rollTableFromButton(button) {
  const bar = button.closest('.table-roll-bar');
  const table = bar ? bar.nextElementSibling : null;
  const info = table && table.tagName === 'TABLE' ? readRollTable(table) : null;
  if (!info) return;
  const select = bar.querySelector('.table-roll-select');
  const roll = info.matrix
    ? { die: info.die, entries: info.matrix[parseInt(select.value, 10)].entries }
    : info.rolls[parseInt(button.dataset.roll, 10)];
  const die = roll.die;
  const sides = die.sides || parseInt(select.value, 10);

  let rolled = 0;
  for (let i = 0; i < die.count; i++) rolled += rollDie(sides);
  const modInput = die.modifier && button.nextElementSibling;
  const modifier = modInput ? readTypedModifier(modInput.value) : 0;
  const total = rolled + modifier;

  // A total outside the table (because of a modifier) counts as the lowest or the highest row.
  const lowest = Math.min(...roll.entries.map((e) => e.min));
  const highest = Math.max(...roll.entries.map((e) => e.max));
  const wanted = modifier !== 0 ? Math.min(Math.max(total, lowest), highest) : total;
  const entry = roll.entries.find((e) => wanted >= e.min && wanted <= e.max);

  table.querySelectorAll('.table-roll-hit').forEach((cell) => cell.classList.remove('table-roll-hit'));
  const result = bar.querySelector('.table-roll-result');
  result.textContent = '';
  result.classList.remove('hidden');

  const number = document.createElement('strong');
  number.textContent = (die.count > 1 ? die.count : '') + 'd' + sides + ' = ' + rolled +
    (modifier !== 0 ? formatRollModifier(modifier) + ' = ' + total : '');
  result.appendChild(number);
  if (!entry) {
    // For example the chase tables, where an 11 or higher on the d20 means that nothing happens.
    result.appendChild(document.createElement('div')).textContent = 'Nothing happens.';
    return;
  }

  entry.cells.forEach((cell) => cell.classList.add('table-roll-hit'));
  entry.values.forEach((value) => {
    const line = document.createElement('div');
    if (entry.values.length > 1 && value.header) {
      const label = document.createElement('em');
      label.textContent = value.header + ': ';
      line.appendChild(label);
    }
    Array.from(value.cell.cloneNode(true).childNodes).forEach((node) => line.appendChild(node));
    result.appendChild(line);

    // "Effect (1d10 x 10 hours)" in the header: the duration is rolled along with the table.
    const duration = /\((\d*)d(\d+)(?:\s*[\u00d7x*]\s*(\d+))?\s+([a-z]+)\)/i.exec(value.header);
    if (!duration) return;
    let time = 0;
    for (let i = 0; i < (parseInt(duration[1], 10) || 1); i++) time += rollDie(parseInt(duration[2], 10));
    time *= parseInt(duration[3], 10) || 1;
    const durationLine = document.createElement('div');
    durationLine.innerHTML = '<em>Duration: </em>';
    durationLine.appendChild(document.createTextNode(time + ' ' + (time === 1 ? duration[4].replace(/s$/, '') : duration[4])));
    result.appendChild(durationLine);
  });
  result.querySelectorAll(':scope > div').forEach(enrichDiceIn);
  updateScrollNav();
}

// ---- WEATHER GENERATOR ----
// The controls are in generators-data.js (the "Weather" entry), together with the seasonal tables it rolls on.
// The chosen options and the last two results are remembered.

const WEATHER_STORAGE_KEY = 'dmScreenWeather';
let weather = { season: 'Spring', modifier: 0, noSnow: false, slow: false, last: null, previous: null };

function saveWeather() {
  try {
    localStorage.setItem(WEATHER_STORAGE_KEY, JSON.stringify(weather));
  } catch (err) {
    console.warn('Could not save the weather:', err);
  }
}

function loadWeather() {
  try {
    const saved = JSON.parse(localStorage.getItem(WEATHER_STORAGE_KEY));
    if (saved && WEATHER_SEASONS[saved.season]) weather = Object.assign(weather, saved);
  } catch (err) {
    console.warn('Could not load the weather:', err);
  }
}

// Only the links of generators-data.js are ever shown, so a saved result is looked up again instead of trusted.
function weatherLinkFor(result) {
  const row = result && WEATHER_SEASONS[result.season] ? WEATHER_SEASONS[result.season][result.row] : null;
  if (!row) return '';
  return result.noSnow && row.noSnow ? row.noSnow : row.weather;
}

function renderWeather() {
  document.querySelectorAll('.weather-season-btn').forEach((btn) => {
    const chosen = btn.dataset.season === weather.season;
    btn.classList.toggle('active', chosen);
    btn.setAttribute('aria-pressed', String(chosen));
  });
  document.getElementById('weatherModInput').value = formatTypedModifier(weather.modifier);
  document.getElementById('weatherNoSnow').checked = weather.noSnow;
  document.getElementById('weatherSlow').checked = weather.slow;

  const el = document.getElementById('weatherResult');
  const link = weatherLinkFor(weather.last);
  el.classList.toggle('hidden', !link);
  if (!link) return;
  const last = weather.last;
  const modifier = toNumber(last.modifier, 0);
  const lines = ['<div class="weather-result-main">' + link + '</div>'];
  if (/weather-(high-winds|thunderstorm|blizzard)"/.test(link) || (/weather-strange/.test(link) && last.phenomenon === 5)) {
    lines.push('<div>Wind direction (d4 = ' + toNumber(last.wind, 1) + '): ' + (['North', 'East', 'South', 'West'][last.wind - 1] || 'North') + '</div>');
  }
  if (/weather-strange/.test(link)) {
    lines.unshift('<div class="weather-result-main">' + (WEATHER_PHENOMENA[last.phenomenon - 1] || WEATHER_PHENOMENA[0]) + '</div>');
    lines[1] = '<div>' + link + ' (d6 = ' + toNumber(last.phenomenon, 1) + ')</div>';
  }
  lines.push('<div class="weather-result-note">' + last.season + ', d100 = ' + toNumber(last.roll, 1) +
    (modifier !== 0 ? formatRollModifier(modifier) + ' = ' + (toNumber(last.roll, 1) + modifier) : '') + '</div>');
  const before = weatherLinkFor(weather.previous);
  if (before) lines.push('<div class="weather-result-note">Previous: ' + before + '</div>');
  el.innerHTML = lines.join('');
}

function rollWeather() {
  const rows = WEATHER_SEASONS[weather.season];
  const roll = rollDie(100);
  // Strange Phenomena needs a 100 on the die itself; the climate modifier can't cause or prevent it.
  const total = roll === 100 ? 100 : Math.min(Math.max(roll + weather.modifier, 1), 99);
  let row = rows.findIndex((r) => total <= r.max);
  // Slowly changing weather: only one step up or down the table from the current weather.
  const last = weather.last;
  if (weather.slow && last && last.season === weather.season && rows[last.row]) {
    row = last.row + Math.sign(row - last.row);
  }
  weather.previous = weather.last;
  weather.last = {
    season: weather.season, row: row, roll: roll, modifier: weather.modifier, noSnow: weather.noSnow,
    wind: rollDie(4), phenomenon: rollDie(6)
  };
  saveWeather();
  renderWeather();
  updateScrollNav();
}

function setupWeatherAndTableRollers() {
  document.addEventListener('click', (e) => {
    const button = e.target.closest ? e.target.closest('.table-roll-btn') : null;
    if (button) rollTableFromButton(button);
  });
  document.addEventListener('change', (e) => {
    if (e.target.classList && e.target.classList.contains('table-roll-mod') && e.target.id !== 'weatherModInput') {
      e.target.value = formatTypedModifier(readTypedModifier(e.target.value));
    }
  });

  const roller = document.getElementById('weatherRoller');
  if (!roller || typeof WEATHER_SEASONS === 'undefined') return;
  loadWeather();
  renderWeather();
  const change = (values) => {
    Object.assign(weather, values);
    saveWeather();
    renderWeather();
  };
  roller.addEventListener('click', (e) => {
    const season = e.target.closest('.weather-season-btn');
    if (season) change({ season: season.dataset.season });
  });
  document.getElementById('weatherModDown').addEventListener('click', () => change({ modifier: weather.modifier - 1 }));
  document.getElementById('weatherModUp').addEventListener('click', () => change({ modifier: weather.modifier + 1 }));
  document.getElementById('weatherModInput').addEventListener('change', (e) => change({ modifier: readTypedModifier(e.target.value) }));
  document.getElementById('weatherNoSnow').addEventListener('change', (e) => change({ noSnow: e.target.checked }));
  document.getElementById('weatherSlow').addEventListener('change', (e) => change({ slow: e.target.checked }));
  document.getElementById('weatherRollBtn').addEventListener('click', rollWeather);
}

// ---- NPC REACTIONS ----

// Rolls 2d6 and returns the sum.
function roll2d6() {
  return rollDie(6) + rollDie(6);
}

// Rolls the full monster-reaction chain and returns the finished
// result string, using an arrow (→) between each step.
//
// startingAttitude lets the DM pin down the FIRST roll instead of
// leaving it random: 'hostile' forces a roll in the 3-5 range,
// 'uncertain' forces 6-8, 'friendly' forces 9-11 — matching the three
// middle bands of the normal 2d6 table. Leaving it unset (or any other
// value) rolls the first 2d6 completely at random as before, which
// also leaves the two extreme results (Immediate Attack / Immediate
// Friendly) in play.
function rollMonsterReactionResult(startingAttitude) {
  let first;
  if (startingAttitude === 'hostile') {
    first = 3 + Math.floor(Math.random() * 3); // 3, 4, or 5
  } else if (startingAttitude === 'uncertain') {
    first = 6 + Math.floor(Math.random() * 3); // 6, 7, or 8
  } else if (startingAttitude === 'friendly') {
    first = 9 + Math.floor(Math.random() * 3); // 9, 10, or 11
  } else {
    first = roll2d6();
  }

  if (first === 2) return 'Immediate Attack';
  if (first === 12) return 'Immediate Friendly';

  if (first >= 3 && first <= 5) {
    const parts = ['Hostile'];
    const second = roll2d6();
    if (second >= 2 && second <= 8) {
      parts.push('Attack');
    } else {
      parts.push('Uncertain');
      const third = roll2d6();
      if (third >= 2 && third <= 5) parts.push('Attack');
      else if (third >= 6 && third <= 8) parts.push('Leave');
      else parts.push('Friendly');
    }
    return parts.join(' → ');
  }

  if (first >= 6 && first <= 8) {
    const parts = ['Uncertain'];
    const second = roll2d6();
    if (second >= 2 && second <= 5) {
      parts.push('Attack');
    } else if (second >= 9 && second <= 12) {
      parts.push('Friendly');
    } else {
      parts.push('Negotiate');
      const third = roll2d6();
      if (third >= 2 && third <= 5) parts.push('Attack');
      else if (third >= 6 && third <= 8) parts.push('Leave');
      else parts.push('Friendly');
    }
    return parts.join(' → ');
  }

  // first is 9-11
  const second = roll2d6();
  if (second >= 6 && second <= 12) {
    return 'Friendly';
  }
  const parts = ['Friendly', 'Uncertain'];
  const third = roll2d6();
  if (third >= 2 && third <= 5) parts.push('Attack');
  else if (third >= 6 && third <= 8) parts.push('Leave');
  else parts.push('Friendly');
  return parts.join(' → ');
}

function rollMonsterReaction() {
  const select = document.getElementById('monsterReactionAttitude');
  const startingAttitude = select ? select.value : '';
  const result = rollMonsterReactionResult(startingAttitude);
  document.getElementById('monsterReactionResult').textContent = result;
}

// Picks Friendly, Indifferent, or Hostile at random for the humanoid
// attitude grid.
function randomizeAttitude() {
  const options = ['Friendly', 'Indifferent', 'Hostile'];
  const pick = options[Math.floor(Math.random() * options.length)];
  document.getElementById('attitudeResult').textContent = pick;
}

// ---- JUMP CALCULATOR ----
// The base rules are the same in 2014 and 2024: your Strength score is
// your long jump distance (with a running start), and 3 + your Strength
// modifier is your high jump height (with a running start), half of
// either without a running start. The "Rules" choice (#jumpEdition)
// changes three modifiers:
//   - Jump spell and Boots of Striding and Springing: in 2024, a fixed
//     30-foot jump for 10 feet of movement, shown on its own line
//     (#jumpFixed). In 2014, each one triples the jump distance.
//   - Second-Story Work: in 2024, Dexterity may replace Strength. In
//     2014, the Dexterity modifier is added to a running long jump.
// Remarkable Athlete's and the Tiger totem's bonuses are 2014 features
// and work with either choice.

// Reads the height fields and returns the total height in decimal feet
// (e.g. 5 feet 6 inches becomes 5.5).
function getJumpHeightFeetDecimal() {
  const feet = parseFloat(document.getElementById('jumpFeet').value) || 0;
  const inches = parseFloat(document.getElementById('jumpInches').value) || 0;
  return feet + inches / 12;
}

// Called when the feet or inches field changes — recalculates the cm
// field to match, then re-runs the jump math.
function syncHeightFromFeetInches() {
  const feet = parseFloat(document.getElementById('jumpFeet').value) || 0;
  const inches = parseFloat(document.getElementById('jumpInches').value) || 0;
  const totalInches = feet * 12 + inches;
  const cm = totalInches * 2.54;
  document.getElementById('jumpCm').value = Math.round(cm * 10) / 10;
  computeJump();
}

// Called when the cm field changes — recalculates feet/inches to
// match, then re-runs the jump math.
function syncHeightFromCm() {
  const cm = parseFloat(document.getElementById('jumpCm').value) || 0;
  const totalInches = cm / 2.54;
  const feet = Math.floor(totalInches / 12);
  const inches = Math.round((totalInches - feet * 12) * 10) / 10;
  document.getElementById('jumpFeet').value = feet;
  document.getElementById('jumpInches').value = inches;
  computeJump();
}

// Shows the Dexterity score field only when Second-Story Work is
// checked, since that's the only modifier that uses it.
function toggleJumpDexVisibility() {
  const rogueChecked = document.getElementById('jumpRogue').checked;
  document.getElementById('jumpDexRow').classList.toggle('hidden', !rogueChecked);
}

// Rounds a jump result to the nearest half-foot and formats it for
// display, dropping the decimal point entirely for whole numbers
// (e.g. 10 stays "10", but 1.5 stays "1.5").
function formatJumpNumber(value) {
  const rounded = Math.round(value * 2) / 2;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

// Shows the texts that belong to the chosen rules and hides the others.
function toggleJumpEditionTexts(edition) {
  document.querySelectorAll('#dropJumping .jump-only-2024').forEach((el) => el.classList.toggle('hidden', edition !== '2024'));
  document.querySelectorAll('#dropJumping .jump-only-2014').forEach((el) => el.classList.toggle('hidden', edition !== '2014'));
}

// Recalculates every jump result from the current Strength, Dexterity,
// height, and checked modifiers, and writes the results into the page.
function computeJump() {
  const strRaw = parseFloat(document.getElementById('jumpStr').value);
  const dexRaw = parseFloat(document.getElementById('jumpDex').value);
  const strScore = isNaN(strRaw) ? 10 : strRaw;
  const dexScore = isNaN(dexRaw) ? 10 : dexRaw;
  const strMod = Math.floor((strScore - 10) / 2);
  const dexMod = Math.floor((dexScore - 10) / 2);

  const edition = document.getElementById('jumpEdition').value === '2014' ? '2014' : '2024';
  toggleJumpEditionTexts(edition);

  const tiger = document.getElementById('jumpTiger').checked;     // Barbarian Totem: Tiger (while raging)
  const champion = document.getElementById('jumpChampion').checked; // Fighter Champion: Remarkable Athlete
  const monk = document.getElementById('jumpMonk').checked;       // Monk: Step of the Wind
  const rogue = document.getElementById('jumpRogue').checked;     // Rogue Thief: Second-Story Work
  const spell = document.getElementById('jumpSpell').checked;     // Spell: Jump
  const feat = document.getElementById('jumpFeat').checked;       // Feat: Athlete
  const boots = document.getElementById('jumpBoots').checked;     // Boots of Striding and Springing

  // Second-Story Work (2024): calculate jump distance using Dexterity
  // instead of Strength, using whichever of the two scores is higher
  // (ties default to Strength).
  let baseScore = strScore;
  let baseMod = strMod;
  if (edition === '2024' && rogue && dexScore > strScore) {
    baseScore = dexScore;
    baseMod = dexMod;
  }

  // --- Long jump ---
  let runningLong = baseScore;
  if (champion) runningLong += strMod; // Remarkable Athlete only boosts the running long jump
  if (edition === '2014' && rogue) runningLong += dexMod; // Second-Story Work (2014) adds the Dexterity modifier
  if (tiger) runningLong += 10;        // Totem Spirit: Tiger adds a flat 10 feet (while raging)

  let standingLong = baseScore / 2;
  if (tiger) standingLong += 10;       // ...to both running and standing long jumps

  // --- High jump ---
  let runningHigh = Math.max(0, 3 + baseMod);
  if (tiger) runningHigh += 3;         // Totem Spirit: Tiger adds a flat 3 feet (while raging)

  let standingHigh = Math.max(0, 3 + baseMod) / 2;
  if (tiger) standingHigh += 3;        // ...to both running and standing high jumps

  // --- Multipliers that double/triple total jump distance ---
  // The spell and the boots only multiply in the 2014 rules; in the 2024
  // rules they give a fixed jump on a separate line instead.
  const triples = edition === '2014';
  const multiplier = (monk ? 2 : 1) * (triples && spell ? 3 : 1) * (triples && boots ? 3 : 1);
  document.getElementById('jumpFixed').classList.toggle('hidden', triples || !(spell || boots));
  runningLong *= multiplier;
  standingLong *= multiplier;
  runningHigh *= multiplier;
  standingHigh *= multiplier;

  // --- Reach while jumping: the height of the jump itself, plus
  //     1.5x your own height — straight from the High Jump rule
  //     ("you can reach a distance equal to the height of the jump
  //     plus 1½ times your height"). ---
  const heightFeet = getJumpHeightFeetDecimal();

  const runReachVal = runningHigh + heightFeet * 1.5;
  const standReachVal = standingHigh + heightFeet * 1.5;

  document.getElementById('runLongJump').textContent = formatJumpNumber(Math.max(0, runningLong));
  document.getElementById('runHighJump').textContent = formatJumpNumber(Math.max(0, runningHigh));
  document.getElementById('runReach').textContent = formatJumpNumber(Math.max(0, runReachVal));

  document.getElementById('standLongJump').textContent = formatJumpNumber(Math.max(0, standingLong));
  document.getElementById('standHighJump').textContent = formatJumpNumber(Math.max(0, standingHigh));
  document.getElementById('standReach').textContent = formatJumpNumber(Math.max(0, standReachVal));

  // The Athlete feat shortens the running start needed from 10 feet
  // to 5 feet — unchanged between 2014 and 2024 — and does not change
  // how far or high you actually jump.
  document.getElementById('runningStartFeet').textContent = feat ? '5' : '10';
}

// ---- CARRYING & ENCUMBRANCE CALCULATOR ----
// A Small or Medium creature can carry 15 x its Strength score in
// pounds and can drag, push, or lift twice that amount — this is the
// same rule already summarized as a flat table in the Rules Glossary's
// "Carrying Capacity" entry, just calculated live here instead. Each
// size category above Medium doubles both totals (Large x2, Huge x4,
// Gargantuan x8); a Tiny creature halves them (x0.5). The optional
// Encumbrance thresholds (5x/10x/15x Strength) scale by the same size
// multiplier.

// Formats a carrying-capacity weight for display: drops the decimal
// entirely for whole numbers, otherwise keeps exactly one decimal
// place (weights here are always either whole or an exact half, since
// Strength is always a whole number and the size multiplier is always
// 0.5, 1, 2, 4, or 8).
function formatCarryWeight(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

// Recalculates every Carrying & Encumbrance result from the current
// Strength score and chosen size, and writes the results into the page.
function computeCarryingEncumbrance() {
  const strRaw = parseFloat(document.getElementById('carryStr').value);
  const str = isNaN(strRaw) ? 10 : strRaw;
  const sizeMod = parseFloat(document.getElementById('carrySize').value) || 1;

  // "Size Mod" is only shown in the calculation text when it isn't 1 —
  // Small and Medium creatures use the base 15x/30x/5x/10x/15x formula
  // with no size multiplier called out at all, matching how the
  // official rule is normally written.
  const sizeModDisplay = sizeMod === 0.5 ? '½' : String(sizeMod);
  const sizeSuffix = sizeMod !== 1 ? ' x Size Mod [x' + sizeModDisplay + ']' : '';

  const carryCapacity = 15 * str * sizeMod;
  const dragPushLift = 30 * str * sizeMod;
  const regularMax = 5 * str * sizeMod;
  const heavyThreshold = 10 * str * sizeMod;
  const overThreshold = 15 * str * sizeMod;

  document.getElementById('carryStrHeader1').textContent = str;
  document.getElementById('carryStrHeader2').textContent = str;

  document.getElementById('carryCalcCarry').textContent = '15 x Str [' + str + ']' + sizeSuffix;
  document.getElementById('carryResultCarry').textContent = formatCarryWeight(carryCapacity) + ' lbs.';

  document.getElementById('carryCalcDrag').textContent = '2x or 30 x Str [' + str + ']' + sizeSuffix;
  document.getElementById('carryResultDrag').textContent = formatCarryWeight(dragPushLift) + ' lbs.';

  document.getElementById('carryCalcRegular').textContent = '\u2264 5 x Str [' + str + ']' + sizeSuffix;
  document.getElementById('carryResultRegular').textContent = '\u2264 ' + formatCarryWeight(regularMax) + ' lbs.';

  document.getElementById('carryCalcEncumbered').textContent = '> 5 x Str [' + str + ']' + sizeSuffix;
  document.getElementById('carryResultEncumbered').textContent = '> ' + formatCarryWeight(regularMax) + ' lbs.';

  document.getElementById('carryCalcHeavy').textContent = '> 10 x Str [' + str + ']' + sizeSuffix;
  document.getElementById('carryResultHeavy').textContent = '> ' + formatCarryWeight(heavyThreshold) + ' lbs.';

  document.getElementById('carryCalcOver').textContent = '> 15 x Str [' + str + ']' + sizeSuffix;
  document.getElementById('carryResultOver').textContent = '> ' + formatCarryWeight(overThreshold) + ' lbs.';
}

// ---- DOWNTIME: BUY A MAGIC ITEM CALCULATOR ----
// Xanathar's Guide to Everything: finding a magic item to buy takes at
// least 1 workweek and 100 gp. Every additional 100 gp spent (beyond
// the first 100) or every additional workweek spent (beyond the
// first) gives a cumulative +1 bonus on the Persuasion check, up to a
// combined maximum of +10 from both sources together.

// Recalculates the live "search bonus" display from the money/time
// fields, and returns the numeric bonus for use when rolling.
function computeBuyMagicItemSearchBonus() {
  const moneyRaw = parseFloat(document.getElementById('buyItemMoneySpent').value);
  const timeRaw = parseFloat(document.getElementById('buyItemTimeSpent').value);
  const money = isNaN(moneyRaw) ? 100 : moneyRaw;
  const time = isNaN(timeRaw) ? 1 : timeRaw;

  const moneyBonus = Math.max(0, Math.floor((money - 100) / 100));
  const timeBonus = Math.max(0, Math.floor(time - 1));
  const combined = Math.min(moneyBonus + timeBonus, 10);

  document.getElementById('buyItemSearchBonus').textContent = (combined >= 0 ? '+' : '') + combined;
  return combined;
}

// Looks up the "Items Available" row for a given Persuasion check total.
function buyMagicItemResultForTotal(total) {
  if (total <= 5) return 'Roll 1d6 times on Magic Item Table A';
  if (total <= 10) return 'Roll 1d4 times on Magic Item Table B';
  if (total <= 15) return 'Roll 1d4 times on Magic Item Table C';
  if (total <= 20) return 'Roll 1d4 times on Magic Item Table D';
  if (total <= 25) return 'Roll 1d4 times on Magic Item Table E';
  if (total <= 30) return 'Roll 1d4 times on Magic Item Table F';
  if (total <= 35) return 'Roll 1d4 times on Magic Item Table G';
  if (total <= 40) return 'Roll 1d4 times on Magic Item Table H';
  return 'Roll 1d4 times on Magic Item Table I';
}

// Rolls 1d20 and adds the Persuasion modifier, the live search bonus,
// and the chosen campaign modifier, then displays the breakdown and
// the resulting Items Available row.
function rollBuyMagicItemCheck() {
  const searchBonus = computeBuyMagicItemSearchBonus();
  const persuasionRaw = parseFloat(document.getElementById('buyItemPersuasionMod').value);
  const persuasionMod = isNaN(persuasionRaw) ? 0 : persuasionRaw;
  const campaignMod = parseFloat(document.getElementById('buyItemCampaignMod').value) || 0;

  const d20 = rollDie(20);
  const total = d20 + persuasionMod + searchBonus + campaignMod;

  let html = `<strong>${d20}</strong> [d20] + ${persuasionMod} [Persuasion] + ${searchBonus} [search bonus]`;
  if (campaignMod !== 0) {
    html += ` ${campaignMod > 0 ? '+' : '-'} ${Math.abs(campaignMod)} [campaign]`;
  }
  html += ` = <strong>${total}</strong><br>${buyMagicItemResultForTotal(total)}`;

  document.getElementById('buyItemRollResult').innerHTML = html;
}

// ---- DOWNTIME: CAROUSING CALCULATOR ----
// A single Persuasion check against a flat lookup table — social class
// only affects the gp cost (shown for reference in the dropdown text),
// not the check itself, so the calculator just needs the modifier.

function carousingResultForTotal(total) {
  if (total <= 5) return 'The character has made a hostile contact.';
  if (total <= 10) return 'The character makes no new contacts.';
  if (total <= 15) return 'The character makes one allied contact.';
  if (total <= 20) return 'The character makes two allied contacts.';
  return 'The character makes three allied contacts.';
}

function rollCarousing() {
  const modRaw = parseFloat(document.getElementById('carousePersuasionMod').value);
  const mod = isNaN(modRaw) ? 0 : modRaw;
  const d20 = rollDie(20);
  const total = d20 + mod;
  document.getElementById('carouseRollResult').innerHTML =
    `<strong>${d20}</strong> [d20] + ${mod} [Persuasion] = <strong>${total}</strong><br>${carousingResultForTotal(total)}`;
}

// ---- SHARED HELPER: rolling several checks and counting successes ----
// Used by Crime (same DC for all checks), and Gambling/Pit Fighting
// (each check gets its own randomly rolled DC of 5 + 2d10, representing
// a different opponent or bout). Returns an array of
// { label, mod, dc, roll, total, success }.
function rollChecksAgainstDCs(checks, fixedDC) {
  return checks.map((c) => {
    const dc = fixedDC !== undefined ? fixedDC : (5 + rollDie(10) + rollDie(10));
    const roll = rollDie(20);
    const total = roll + c.mod;
    return { label: c.label, mod: c.mod, dc: dc, roll: roll, total: total, success: total >= dc };
  });
}

// Builds one line per check, showing its DC (only if perCheckDC is
// true, since Crime's DC is already shown once, up front), roll,
// modifier, total, and a checkmark/cross for success.
function buildCheckBreakdownHtml(results, perCheckDC) {
  return results
    .map((c) => {
      const dcPart = perCheckDC ? ` (DC ${c.dc})` : '';
      const mark = c.success ? '<span class="crit-hit">\u2713</span>' : '<span class="crit-miss">\u2717</span>';
      return `${c.label}${dcPart}: <strong>${c.roll}</strong> + ${c.mod} = <strong>${c.total}</strong> ${mark}`;
    })
    .join('<br>');
}

// ---- DOWNTIME: CRIME CALCULATOR ----
// Three checks (Stealth, Thieves' Tools, and a third skill of the
// player's choice) all against the same DC, set by the chosen target.
// 3 successes = full loot, 2 = half loot, 1 = escape with nothing,
// 0 = caught (fine equal to the full loot value, and one week in
// jail per 25 gp of the fine).

function rollCrime() {
  const [dcStr, lootStr] = document.getElementById('crimeTarget').value.split('|');
  const dc = parseInt(dcStr, 10);
  const loot = parseInt(lootStr, 10);

  const stealthMod = parseFloat(document.getElementById('crimeStealthMod').value) || 0;
  const toolsMod = parseFloat(document.getElementById('crimeToolsMod').value) || 0;
  const thirdMod = parseFloat(document.getElementById('crimeThirdMod').value) || 0;

  const results = rollChecksAgainstDCs(
    [
      { label: 'Stealth', mod: stealthMod },
      { label: "Thieves' Tools", mod: toolsMod },
      { label: 'Third check', mod: thirdMod }
    ],
    dc
  );
  const successes = results.filter((c) => c.success).length;

  let outcome;
  if (successes === 3) {
    outcome = `Full success \u2014 the character earns <strong>${loot} gp</strong>.`;
  } else if (successes === 2) {
    outcome = `Partial success \u2014 the character earns <strong>${Math.floor(loot / 2)} gp</strong>.`;
  } else if (successes === 1) {
    outcome = 'The heist fails, but the character escapes unnoticed.';
  } else {
    const jailWeeks = Math.ceil(loot / 25);
    outcome = `Caught! Pay a <strong>${loot} gp</strong> fine and spend <strong>${jailWeeks}</strong> week${jailWeeks === 1 ? '' : 's'} in jail.`;
  }

  const breakdown = buildCheckBreakdownHtml(results, false);
  document.getElementById('crimeRollResult').innerHTML =
    `DC ${dc}<br>${breakdown}<br><strong>${successes} success${successes === 1 ? '' : 'es'}</strong> \u2014 ${outcome}`;
}

// ---- DOWNTIME: GAMBLING CALCULATOR ----
// Three checks (Insight, Deception, Intimidation), each against its
// own randomly rolled DC of 5 + 2d10. 3 successes doubles the bet, 2
// wins 1.5x, 1 loses half the bet, 0 loses the whole bet plus an
// equal debt.

function rollGambling() {
  const betRaw = parseFloat(document.getElementById('gambleBet').value);
  const bet = isNaN(betRaw) || betRaw < 0 ? 10 : betRaw;

  const insightMod = parseFloat(document.getElementById('gambleInsightMod').value) || 0;
  const deceptionMod = parseFloat(document.getElementById('gambleDeceptionMod').value) || 0;
  const intimidationMod = parseFloat(document.getElementById('gambleIntimidationMod').value) || 0;

  const results = rollChecksAgainstDCs([
    { label: 'Insight', mod: insightMod },
    { label: 'Deception', mod: deceptionMod },
    { label: 'Intimidation', mod: intimidationMod }
  ]);
  const successes = results.filter((c) => c.success).length;

  let outcome;
  if (successes === 3) {
    outcome = `Win <strong>${formatCarryWeight(bet * 2)} gp</strong> (twice the bet).`;
  } else if (successes === 2) {
    outcome = `Win <strong>${formatCarryWeight(bet * 1.5)} gp</strong> (the bet plus half again).`;
  } else if (successes === 1) {
    outcome = `Lose <strong>${formatCarryWeight(bet / 2)} gp</strong> (half the bet).`;
  } else {
    outcome = `Lose the entire <strong>${formatCarryWeight(bet)} gp</strong> bet, and accrue a debt of ${formatCarryWeight(bet)} gp.`;
  }

  const breakdown = buildCheckBreakdownHtml(results, true);
  document.getElementById('gambleRollResult').innerHTML =
    `${breakdown}<br><strong>${successes} success${successes === 1 ? '' : 'es'}</strong> \u2014 ${outcome}`;
}

// ---- DOWNTIME: PIT FIGHTING CALCULATOR ----
// Three checks (Athletics, Acrobatics, Constitution + a roll of the
// largest Hit Die), each against its own randomly rolled DC of 5 + 2d10.
// 0/1/2/3 successes earn 0/50/100/200 gp.

function rollPitFighting() {
  const athleticsMod = parseFloat(document.getElementById('pitAthleticsMod').value) || 0;
  const acrobaticsMod = parseFloat(document.getElementById('pitAcrobaticsMod').value) || 0;
  const conMod = parseFloat(document.getElementById('pitConMod').value) || 0;
  const hitDie = parseInt(document.getElementById('pitHitDie').value, 10) || 8;
  const hitDieRoll = rollDie(hitDie);

  const results = rollChecksAgainstDCs([
    { label: 'Athletics', mod: athleticsMod },
    { label: 'Acrobatics', mod: acrobaticsMod },
    { label: `Constitution + d${hitDie} [${hitDieRoll}]`, mod: conMod + hitDieRoll }
  ]);
  const successes = results.filter((c) => c.success).length;
  const winnings = [0, 50, 100, 200][successes];
  const outcome = successes === 0 ? 'Lose all bouts, earning nothing.' : `Win <strong>${winnings} gp</strong>.`;

  const breakdown = buildCheckBreakdownHtml(results, true);
  document.getElementById('pitRollResult').innerHTML =
    `${breakdown}<br><strong>${successes} success${successes === 1 ? '' : 'es'}</strong> \u2014 ${outcome}`;
}

// ---- DOWNTIME: RESEARCH CALCULATOR ----
// A single Intelligence check, boosted by gold spent (+1 per 100 gp
// beyond the first 100 gp, capped at +6; the minimum is 50 gp) and optionally rolled with
// Advantage if the character has library/sage access.

function computeResearchGoldBonus() {
  const goldRaw = parseFloat(document.getElementById('researchGoldSpent').value);
  const gold = isNaN(goldRaw) ? 50 : goldRaw;
  const bonus = Math.min(Math.max(0, Math.floor((gold - 100) / 100)), 6);
  document.getElementById('researchGoldBonus').textContent = '+' + bonus;
  return bonus;
}

function researchResultForTotal(total) {
  if (total <= 5) return 'No useful information is found.';
  if (total <= 10) return 'The character learns one piece of information relevant to their research.';
  if (total <= 20) return 'The character learns two pieces of information relevant to their research.';
  return 'The character learns three pieces of information relevant to their research.';
}

function rollResearch() {
  const goldBonus = computeResearchGoldBonus();
  const intRaw = parseFloat(document.getElementById('researchIntMod').value);
  const intMod = isNaN(intRaw) ? 0 : intRaw;
  const hasAdvantage = document.getElementById('researchAdvantage').value === '1';

  let d20, rollLabel;
  if (hasAdvantage) {
    const a = rollDie(20);
    const b = rollDie(20);
    d20 = Math.max(a, b);
    rollLabel = `[${a}, ${b}, Advantage]`;
  } else {
    d20 = rollDie(20);
    rollLabel = '[d20]';
  }
  const total = d20 + intMod + goldBonus;

  document.getElementById('researchRollResult').innerHTML =
    `<strong>${d20}</strong> ${rollLabel} + ${intMod} [Intelligence] + ${goldBonus} [gold bonus] = <strong>${total}</strong><br>${researchResultForTotal(total)}`;
}

const STICKY_LAYOUT_QUERY = '(min-width: 1100px)'; // must match the media query in styles.css
const paneScrollLayout = window.matchMedia(STICKY_LAYOUT_QUERY);

// ---- SCROLLING: WHICH THING SCROLLS ----
// Wide screen (side by side): the Combat pane and the Reference pane each
// scroll on their own. Narrow screen (stacked): the whole page scrolls.

function isPaneScrollLayout() {
  return paneScrollLayout.matches;
}

// The panes that can currently scroll on their own (none when stacked, and a
// pane that is hidden because the other one is maximized doesn't count).
function getPaneScrollers() {
  if (!isPaneScrollLayout()) return [];
  return (combatSplit ? ['paneInitiative', 'paneDice'] : ['paneGroup', 'paneLookup'])
    .map((id) => document.getElementById(id))
    .filter((el) => el && !el.classList.contains('column-collapsed'));
}

function getReferenceScrollTop() {
  const pane = document.getElementById('paneLookup');
  return isPaneScrollLayout() && pane ? pane.scrollTop : window.scrollY;
}

function scrollReferenceTo(top) {
  const pane = document.getElementById('paneLookup');
  if (isPaneScrollLayout() && pane) pane.scrollTo({ top: top, behavior: 'smooth' });
  else window.scrollTo({ top: top, behavior: 'smooth' });
}

// Moves the Reference pane's contents up or down right away (no animation).
function nudgeReferenceScroll(delta) {
  const pane = document.getElementById('paneLookup');
  if (isPaneScrollLayout() && pane) pane.scrollTop += delta;
  else window.scrollBy(0, delta);
}

// Remembers which part of the Reference pane is on screen: the element just
// below its search bar, and where on the screen that element is.
function captureReferenceLocation() {
  const panel = document.querySelector('.lookup-panel');
  const header = document.querySelector('.lookup-sticky-top');
  if (!panel || !header) return null;
  const panelRect = panel.getBoundingClientRect();
  if (panelRect.width < 50) return null;

  const x = panelRect.left + panelRect.width / 2;
  const y = Math.min(Math.max(header.getBoundingClientRect().bottom + 24, 0), window.innerHeight - 8);
  const hit = document.elementFromPoint(x, y);
  if (!hit || !panel.contains(hit)) return null;
  const el = hit.closest('summary, p, li, h4, h5, tr, details');
  if (!el || !panel.contains(el)) return null;
  return { el: el, top: el.getBoundingClientRect().top };
}

// Scrolls the Reference pane back so that remembered element is at the same
// place on the screen again. Returns false if that isn't possible any more.
function restoreReferenceLocation(anchor) {
  if (!anchor || !anchor.el.isConnected || anchor.el.getClientRects().length === 0) return false;
  for (let i = 0; i < 3; i++) {
    const delta = anchor.el.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) < 1) break;
    nudgeReferenceScroll(delta);
  }
  return true;
}

// Scrolls the page so that "target" ends up in the vertical middle of
// the screen. This replaces scrollIntoView for the Reference links:
// a pane that is currently pinned (sticky) is drawn away from the spot
// it would normally occupy, and scrollIntoView doesn't know that, so
// it could scroll the wrong distance. This works out where the target
// would normally sit and scrolls to centre THAT.
function scrollTargetToCenter(target) {
  const pane = isPaneScrollLayout() ? target.closest('#paneLookup, #paneGroup') : null;
  const rect = target.getBoundingClientRect();
  if (pane) {
    const paneRect = pane.getBoundingClientRect();
    const delta = rect.top + rect.height / 2 - (paneRect.top + pane.clientHeight / 2);
    pane.scrollBy({ top: delta, behavior: 'smooth' });
    return;
  }
  const delta = rect.top + rect.height / 2 - document.documentElement.clientHeight / 2;
  window.scrollBy({ top: delta, behavior: 'smooth' });
}

// ---- PANE MAXIMIZE / MINIMIZE ----
// The page has two panes, each with its own maximize button: the
// left-half wrapper box (Initiative + Dice Roller + Mob Attack
// Calculator, one combined pane) and the Reference pane. Pressing a
// pane's button hides the other pane (collapsed via CSS rather than
// removed from the DOM, so nothing about its state is lost) and lets
// the pressed pane fill the page, with the site header hidden out of
// the way too; pressing it again (now showing as a minimize icon)
// brings everything back. Only one pane can be maximized at a time.

// ---- THE MAXIMIZED COMBAT PANE: TWO PANES ----
// On a wide screen, the maximized Combat pane is split in two panes that scroll on their own: the turn order
// with the stat block on the left, and the Dice Roller, the Mob Attack Calculator and the reference pop-ups on
// the right. The dice roll pop-ups sit in the title row, next to the "Next monster" button. This moves those
// parts to their places, and back again when the pane is minimized or the window becomes narrow.
let combatSplit = false;
let setWheelScrollsBothPanes = null; // filled in when the page has loaded (see the scroll wheel part at the bottom)

function syncCombatSplit() {
  const group = document.getElementById('paneGroup');
  const left = document.getElementById('paneInitiative');
  const right = document.getElementById('paneDice');
  const statBlockPanel = document.getElementById('combatStatBlockPanel');
  const popups = document.getElementById('combatReferencePopups');
  const dock = document.getElementById('rollDock');
  const nextMonsterBtn = document.getElementById('nextMonsterBtn');
  if (!group || !left || !right || !statBlockPanel || !popups || !dock || !nextMonsterBtn) return;

  const wanted = isPaneScrollLayout() && group.classList.contains('column-maximized');
  if (wanted === combatSplit) return;
  const scrolled = wanted ? group.scrollTop : left.scrollTop;
  combatSplit = wanted;
  group.classList.toggle('combat-split', wanted);
  if (wanted) {
    left.appendChild(statBlockPanel);
    right.appendChild(popups);
    nextMonsterBtn.after(dock);
    left.scrollTop = scrolled;
  } else {
    group.appendChild(statBlockPanel);
    statBlockPanel.appendChild(popups);
    document.getElementById('toast').before(dock);
    group.scrollTop = scrolled;
  }
  if (setWheelScrollsBothPanes) setWheelScrollsBothPanes(wanted);
  trimRollCards();
  syncDiceColumn();
  updateScrollNav();
}

const PANE_MAXIMIZE_ANIM_MS = 340; // must stay >= the CSS transition duration used on .column-maximized

let paneMaximizeAnimTimeout = null;

function togglePaneMaximize(columnId) {
  const wrap = document.querySelector('.columns-wrap');
  const column = document.getElementById(columnId);
  if (!wrap || !column) return;

  clearTimeout(paneMaximizeAnimTimeout);

  // The other pane (a direct child of the page row): the Reference
  // pane while the wrapper box is pressed, and vice versa.
  const otherPanes = Array.from(wrap.children).filter(
    (el) => el !== column && (el.classList.contains('column-group') || el.classList.contains('column'))
  );

  const wasMaximized = column.classList.contains('column-maximized');

  if (wasMaximized) {
    // MINIMIZING. The other pane is kept fully collapsed (zero width,
    // no transition on it) until the delay below has passed. Only then
    // does it (and the site header) reappear.
    wrap.classList.remove('has-maximized');
    updatePaneMaximizeButtons();

    paneMaximizeAnimTimeout = setTimeout(() => {
      otherPanes.forEach((el) => el.classList.remove('column-collapsed'));
      column.classList.remove('column-maximized');
      document.body.classList.remove('pane-maximized');
      syncCombatSplit();
      updatePaneMaximizeButtons();
      updateScrollNav();
      syncLookupHeaderMask();
    }, PANE_MAXIMIZE_ANIM_MS);
  } else {
    // MAXIMIZING. The other pane collapses instantly (no transition on
    // it at all — see .column-collapsed), so the pressed pane already
    // has the full row width to expand into.
    document.body.classList.add('pane-maximized');
    window.scrollTo({ top: 0, behavior: 'auto' });
    otherPanes.forEach((el) => el.classList.add('column-collapsed'));
    column.classList.add('column-maximized');
    syncCombatSplit();
    // Force layout to flush the instant collapse above before adding
    // has-maximized, so the browser has something concrete (0 width)
    // to grow away from rather than possibly batching both changes
    // into a single frame.
    void wrap.offsetWidth;
    wrap.classList.add('has-maximized');
    updatePaneMaximizeButtons();
    syncLookupHeaderMask();

    paneMaximizeAnimTimeout = setTimeout(() => {
      updateScrollNav();
      syncLookupHeaderMask();
    }, PANE_MAXIMIZE_ANIM_MS);
  }
}

function updatePaneMaximizeButtons() {
  document.querySelectorAll('.pane-maximize-btn').forEach((btn) => {
    const columnId = btn.dataset.column;
    const column = columnId ? document.getElementById(columnId) : null;
    const isMax = !!(column && column.classList.contains('column-maximized'));
    btn.classList.toggle('is-maximized', isMax);
    btn.setAttribute('aria-label', (isMax ? 'Minimize' : 'Maximize') + ' pane');
  });
  syncRollDock(); // hide the dice roll cards while the Combat pane is hidden
}

// ---- REFERENCE PANE HEADER MASK ----
// Keeps the fixed-position mask (see .lookup-header-mask in styles.css)
// aligned with the Reference column's current left edge and width.
// Needs re-syncing whenever that width can change: on load, on window
// resize (including the narrow/wide breakpoint that stacks the
// columns), and whenever a pane is maximized or minimized.
function syncLookupHeaderMask() {
  const mask = document.getElementById('lookupHeaderMask');
  const panel = document.querySelector('.lookup-panel');
  if (!mask || !panel) return;
  const rect = panel.getBoundingClientRect();
  mask.style.left = rect.left + 'px';
  mask.style.width = rect.width + 'px';
}

// ---- DICE ROLLER FOLLOWS THE TURN ORDER ----
// The Dice Roller and Mob Attack Calculator stay on screen while the turn order scrolls (position: sticky in
// styles.css), just below the title row of the Combat pane, or below the top bar on a narrow screen. When the
// two together are taller than the space there is (after a big roll, for example), they first move along with
// the scrolling: down until their bottom edge is visible, and up until their top edge is visible. So every part
// of them can be reached from anywhere in the turn order.
let diceColumnTop = null;
let diceColumnScroll = 0;

function syncDiceColumn() {
  const dice = document.getElementById('paneDice');
  const pane = document.getElementById('paneGroup');
  const titleRow = document.querySelector('#paneGroup > .group-header-row');
  const appHeader = document.querySelector('.app-header');
  if (!dice || !pane || !titleRow) return;
  if (combatSplit) { // the Dice Roller has its own scrolling pane, so it doesn't have to follow anything
    diceColumnTop = null;
    dice.style.top = '';
    return;
  }
  const gap = 8;
  const inPane = isPaneScrollLayout();
  const highest = inPane ? titleRow.offsetHeight : (appHeader ? appHeader.offsetHeight : 0) + gap;
  const room = inPane ? pane.clientHeight : window.innerHeight;
  const lowest = Math.min(highest, room - dice.offsetHeight);
  const scrolled = inPane ? pane.scrollTop : window.scrollY;
  const wanted = diceColumnTop === null ? highest : diceColumnTop - (scrolled - diceColumnScroll);
  diceColumnScroll = scrolled;
  const top = Math.max(lowest, Math.min(highest, wanted));
  if (top === diceColumnTop) return;
  diceColumnTop = top;
  dice.style.top = top + 'px';
}

// ---- SCROLL NAV (up / down arrows, one pair per pane) ----
// Many things call updateScrollNav, often several times in a row. The measuring is done once, just before the
// browser draws the next picture, so it never forces the page to be laid out an extra time.
let scrollNavScheduled = false;

function updateScrollNav() {
  if (scrollNavScheduled) return;
  scrollNavScheduled = true;
  requestAnimationFrame(() => {
    scrollNavScheduled = false;
    measureScrollNav();
  });
}

function measureScrollNav() {
  const EPS = 4;
  const scrollers = getPaneScrollers();
  const wide = isPaneScrollLayout();

  // Everything is measured first and changed afterwards, so the page is laid out only once.
  const states = Array.from(document.querySelectorAll('.scroll-nav')).map((nav) => {
    const state = { nav: nav, up: false, down: false, left: '' };
    if (wide) {
      const pane = scrollers.find((el) => el.id === nav.dataset.pane);
      if (pane) {
        const rect = pane.getBoundingClientRect();
        state.up = pane.scrollTop > EPS;
        state.down = pane.scrollTop + pane.clientHeight < pane.scrollHeight - EPS;
        state.left = Math.round(rect.left + rect.width / 2) + 'px';
      }
    } else if (nav.dataset.pane === 'paneGroup') {
      // Narrow screen: the whole page scrolls, so one pair of arrows is enough.
      state.up = window.scrollY > EPS;
      state.down = window.scrollY + window.innerHeight < document.documentElement.scrollHeight - EPS;
    }
    return state;
  });

  states.forEach((state) => {
    const nav = state.nav;
    nav.querySelector('.scroll-nav-up').classList.toggle('shown', state.up);
    nav.querySelector('.scroll-nav-down').classList.toggle('shown', state.down);
    nav.classList.toggle('both-visible', state.up && state.down);
    nav.classList.toggle('visible', state.up || state.down);
    if (nav.style.left !== state.left) nav.style.left = state.left;
  });
}

// Scrolls one pane (or, on a narrow screen, the page) to its top or bottom.
function scrollPaneToEnd(paneId, toBottom) {
  const pane = isPaneScrollLayout() ? document.getElementById(paneId) : null;
  const scroller = pane || document.documentElement;
  (pane || window).scrollTo({ top: toBottom ? scroller.scrollHeight : 0, behavior: 'smooth' });
}

// ====================================================================
// IMPORT / EXPORT
// ====================================================================
// Export: one JSON file with everything this site keeps in the browser (turn order, round, time and date, timers,
// session notes, remembered players, saved encounters, imported stat blocks and spells).
// Import: that same backup (it replaces everything after one confirmation), or files made by Improved
// Initiative (library exports in the new or the old format, single stat block files, plain lists of stat
// blocks, DnDAppFile XML). Improved Initiative files only ADD things; nothing is ever deleted by them.
// Every import uses exactly ONE pop-up window. The same window shows "Reading files", then (only if a
// choice is needed) the choices, then the result.

const BACKUP_MARKER_KEY = 'DMScreenBackup';
const BACKUP_VERSION = 1;
const LOCAL_STORAGE_PREFIX = 'dmScreen';
const IMPORT_DB_NAME = 'dmScreenImportedLibrary';
const IMPORT_DB_STORE = 'items';
const REPORT_LIST_LIMIT = 6;       // up to this many names are listed one by one; more than that becomes one count line
const REPORT_DETAIL_LIMIT = 10;    // longest list of problem lines shown
const IMPORTED_MONSTERS_ID = 'monsters-imported';
const IMPORTED_SPELLS_ID = 'spells-imported';

let importedCreatures = new Map();   // Improved Initiative id -> stat block object (as stored, Improved Initiative shape)
let importedSpells = new Map();      // Improved Initiative id -> spell object
const importedDomIdToRawId = new Map();   // "monster-imported-..." / "spell-imported-..." -> Improved Initiative id
let importedDbPromise = null;
let importInProgress = false;
let importedLoadWarningShown = false;
let siteNameIndex = null;

// ---- small helpers ----

function toNumber(value, fallback) {
  if (typeof value === 'number') return isFinite(value) ? value : fallback;
  if (value === null || value === undefined || value === '') return fallback;
  const n = parseFloat(String(value).replace(/,/g, ''));
  return isFinite(n) ? n : fallback;
}

function normalizeNameKey(name) {
  return String(name == null ? '' : name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function slugifyForId(text) {
  const slug = String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'item';
}

function shortHash(text) {
  let h = 5381;
  const s = String(text);
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// The same rule Improved Initiative uses to make an id from a name: spaces become "_", other symbols go.
function makeIIId(name) {
  const id = String(name == null ? '' : name).replace(/ /g, '_').replace(/[^a-zA-Z0-9_]/g, '');
  return id || 'item_' + shortHash(String(name));
}

function ucFirst(text) {
  const s = String(text == null ? '' : text).trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function titleCaseWords(text) {
  const small = { or: 1, of: 1, and: 1, the: 1, in: 1, on: 1, to: 1, a: 1, an: 1 };
  return String(text == null ? '' : text)
    .trim()
    .split(/\s+/)
    .map((word, index) => {
      const leadMatch = /^\(+/.exec(word);
      const lead = leadMatch ? leadMatch[0] : '';
      const rest = word.slice(lead.length);
      if (index > 0 && small[rest.toLowerCase()]) return lead + rest.toLowerCase();
      return lead + rest.split('-').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('-');
    })
    .join(' ');
}

function signedNumber(n) {
  return (n >= 0 ? '+' : '-') + Math.abs(n);
}

function plural(n, one, many) {
  return n + ' ' + (n === 1 ? one : many);
}

// ---- the names of everything that is already on the site ----

// Two spellings of the same source must compare equal ("MM'25" and "Monster Manual (2025)", "Tome Of Beasts" and
// "Tome of Beasts"), but different books or editions must NOT ("Tome of Beasts" and "Tome of Beasts 2", the 2014
// and the 2024 rules). So: only capitals, accents, punctuation and spaces are ignored, digits always count, and a
// few known spellings of the same book are listed by hand.
function normalizeSourceKey(source) {
  let s = String(source == null ? '' : source)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\u2018\u2019`\u00b4]/g, "'")
    .trim();
  if (/^(monster manual|mm)\s*[(\[]?\s*('?25|'?24|2025|2024)\s*[)\]]?$/.test(s)) return 'monstermanual2024';
  if (/^(monster manual|mm)(\s*[(\[]?\s*('?14|2014)\s*[)\]]?)?$/.test(s)) return 'monstermanual';
  s = s.replace(/\bdecent to avernus\b/, 'descent into avernus');
  if (s === 'oota') s = 'out of the abyss';
  return s.replace(/[^a-z0-9]/g, '');
}

// The Source line of a stat block of this site ("Source  Monster Manual (2025)"), or "" if it has none.
function sourceOfStatBlockHtml(html) {
  const match = /<p class="stat-source"><strong>Source<\/strong>\s*([^<]*)<\/p>/.exec(html || '');
  return match
    ? match[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim()
    : '';
}

// A short text that describes a stat block by its numbers (AC, HP, the six ability scores, CR) and the names of
// its traits and actions. Two stat blocks with the same fingerprint are the same creature, whatever their
// source is called. The first function reads an Improved Initiative stat block, the second one a stat block
// of this site; both produce the same text for the same creature.
function powerNameKey(name) {
  return String(name == null ? '' : name).replace(/\([^)]*\)/g, ' ').replace(/[.:]+\s*$/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function crKeyOf(text) {
  const match = /^\s*(\d+\/\d+|\d+(?:\.\d+)?)/.exec(String(text == null ? '' : text));
  return match ? match[1] : '';
}

function fingerprintOfImportedStatBlock(sb) {
  const abilities = sb.Abilities && typeof sb.Abilities === 'object' ? sb.Abilities : {};
  const names = [];
  ['Traits', 'Actions', 'BonusActions', 'Reactions', 'LegendaryActions', 'MythicActions'].forEach((list) => {
    (Array.isArray(sb[list]) ? sb[list] : []).forEach((p) => {
      if (p && p.Name) names.push(powerNameKey(p.Name));
    });
  });
  return [
    toNumber(sb.AC && sb.AC.Value, 10),
    toNumber(sb.HP && sb.HP.Value, 1),
    ['Str', 'Dex', 'Con', 'Int', 'Wis', 'Cha'].map((k) => toNumber(abilities[k], 10)).join(','),
    crKeyOf(sb.Challenge),
    names.filter(Boolean).sort().join(',')
  ].join('|');
}

function fingerprintOfSiteStatBlockHtml(html) {
  const text = String(html || '');
  const ac = /<strong>AC<\/strong>\s*(\d+)/.exec(text);
  const hp = /<strong>HP<\/strong>\s*([\d,]+)/.exec(text);
  const cr = /<strong>CR<\/strong>\s*([^\s<(]+)/.exec(text);
  const scores = [];
  const table = /<table[^>]*stat-abilities[^>]*>[\s\S]*?<\/table>/.exec(text);
  if (table) {
    const cells = {};
    const re = /<th>(Str|Dex|Con|Int|Wis|Cha)<\/th><td>(-?\d+)<\/td>/g;
    let m;
    while ((m = re.exec(table[0])) !== null) cells[m[1]] = m[2];
    ['Str', 'Dex', 'Con', 'Int', 'Wis', 'Cha'].forEach((k) => scores.push(cells[k] === undefined ? '10' : cells[k]));
  }
  const names = [];
  const nameRe = /<p><strong><em>([\s\S]*?)<\/em><\/strong>/g;
  let n;
  while ((n = nameRe.exec(text)) !== null) names.push(powerNameKey(n[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'")));
  return [
    ac ? ac[1] : '10',
    hp ? hp[1].replace(/,/g, '') : '1',
    scores.join(','),
    cr ? crKeyOf(cr[1]) : '',
    names.filter(Boolean).sort().join(',')
  ].join('|');
}

// A stat block of the site that has the same name as this one and is identical to it in everything above,
// although its source may be written differently ("5e Core Rules" or "5e 2014 Rules"), or null.
function findEquivalentSiteMonsterId(sb) {
  const ids = getSiteNameIndex().monstersByName.get(normalizeNameKey(sb.Name)) || [];
  if (ids.length === 0) return null;
  const wanted = fingerprintOfImportedStatBlock(sb);
  for (let i = 0; i < ids.length; i++) {
    if (fingerprintOfSiteStatBlockHtml(lazyEntryHtml.get(ids[i])) === wanted) return ids[i];
  }
  return null;
}

// The id of the stat block on the site with this name AND this source, or null.
function findSiteMonsterId(name, source) {
  return getSiteNameIndex().monstersBySource.get(normalizeNameKey(name) + '|' + normalizeSourceKey(source)) || null;
}

// A library stat block is already on the site if the name and source match, or if it is the same creature under another source name.
function isAlreadyOnSite(sb) {
  return !!(findSiteMonsterId(sb.Name, sb.Source) || findEquivalentSiteMonsterId(sb));
}

function getSiteNameIndex() {
  if (siteNameIndex) return siteNameIndex;
  const monsters = new Map();          // normalised title -> id
  const monstersBySource = new Map();  // normalised name + "|" + normalised source -> id
  const monstersByName = new Map();    // normalised name -> [ids] (every source)
  const spells = new Map();
  const walk = (entries, fn) => {
    (entries || []).forEach((entry) => {
      fn(entry);
      if (entry.children) walk(entry.children, fn);
    });
  };
  if (typeof MONSTERS_DATA !== 'undefined') {
    walk(MONSTERS_DATA.entries, (entry) => {
      if (entry.id && entry.id.indexOf('monster-') === 0) {
        const key = normalizeNameKey(entry.title);
        if (key && !monsters.has(key)) monsters.set(key, entry.id);
        // A title may carry its source in brackets ("Aboleth (Monstrous Menagerie)"): the name without it counts too.
        const source = sourceOfStatBlockHtml(entry.html);
        const sourceKey = normalizeSourceKey(source);
        const titleMatch = /^(.*?)\s*\((.+)\)$/.exec(String(entry.title));
        const names = [key];
        // "Goblin (2014)" has the plain name "Goblin" as its combatName, and an import calls it that.
        if (entry.combatName) names.push(normalizeNameKey(entry.combatName));
        if (titleMatch && source && normalizeSourceKey(titleMatch[2]) === sourceKey) names.push(normalizeNameKey(titleMatch[1]));
        const numbered = /^(.*?)\s*\(\d{1,2}\)$/.exec(String(entry.title));
        if (numbered) {
          const plain = normalizeNameKey(numbered[1]);
          if (!monstersByName.has(plain)) monstersByName.set(plain, []);
          if (monstersByName.get(plain).indexOf(entry.id) === -1) monstersByName.get(plain).push(entry.id);
        }
        names.forEach((n) => {
          if (!n) return;
          if (!monstersBySource.has(n + '|' + sourceKey)) monstersBySource.set(n + '|' + sourceKey, entry.id);
          // importSource: how the source of this stat block is written in the Improved Initiative library ("" = left empty).
          if (entry.importSource !== undefined) {
            const importKey = n + '|' + normalizeSourceKey(entry.importSource);
            if (!monstersBySource.has(importKey)) monstersBySource.set(importKey, entry.id);
          }
          if (!monstersByName.has(n)) monstersByName.set(n, []);
          if (monstersByName.get(n).indexOf(entry.id) === -1) monstersByName.get(n).push(entry.id);
        });
      }
    });
  }
  if (typeof SPELLS_DATA !== 'undefined') {
    walk(SPELLS_DATA.entries, (entry) => {
      if (entry.id && entry.id.indexOf('spell-') === 0 && entry.id.indexOf('spell-school-') !== 0) {
        const key = normalizeNameKey(entry.title);
        if (key && !spells.has(key)) spells.set(key, entry.id);
      }
    });
  }
  siteNameIndex = { monsters: monsters, monstersBySource: monstersBySource, monstersByName: monstersByName, spells: spells };
  return siteNameIndex;
}

// ---- IMPORTED LIBRARY: browser storage (IndexedDB, because a big library does not fit in localStorage) ----

function openImportedDb() {
  if (importedDbPromise) return importedDbPromise;
  importedDbPromise = new Promise((resolve, reject) => {
    let request;
    try {
      if (typeof indexedDB === 'undefined') throw new Error('this browser does not provide IndexedDB storage');
      request = indexedDB.open(IMPORT_DB_NAME, 1);
    } catch (err) {
      reject(err);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IMPORT_DB_STORE)) db.createObjectStore(IMPORT_DB_STORE, { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('the browser refused to open its storage'));
    request.onblocked = () => reject(new Error('the storage is blocked by another open tab of this page; close the other tabs and try again'));
  });
  importedDbPromise.catch(() => {
    importedDbPromise = null;
  });
  return importedDbPromise;
}

function idbReadAll() {
  return openImportedDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(IMPORT_DB_STORE, 'readonly');
        const request = tx.objectStore(IMPORT_DB_STORE).getAll();
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error || new Error('the stored library could not be read'));
        tx.onabort = () => reject(tx.error || new Error('the stored library could not be read'));
      })
  );
}

// ops: { clear: true/false, deletes: [key, ...], puts: [{ key, value }, ...] } - all in ONE transaction,
// so either everything is stored or nothing is.
function idbWrite(ops) {
  return openImportedDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(IMPORT_DB_STORE, 'readwrite');
        const store = tx.objectStore(IMPORT_DB_STORE);
        try {
          if (ops.clear) store.clear();
          (ops.deletes || []).forEach((key) => store.delete(key));
          (ops.puts || []).forEach((row) => store.put(row));
        } catch (err) {
          try {
            tx.abort();
          } catch (ignore) {
            /* already aborted */
          }
          reject(err);
          return;
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('the browser could not save the data'));
        tx.onabort = () => reject(tx.error || new Error('the browser cancelled the save (its storage may be full)'));
      })
  );
}

async function loadImportedLibrary() {
  try {
    const rows = await idbReadAll();
    const creatures = new Map();
    const spells = new Map();
    rows.forEach((row) => {
      if (!row || typeof row.key !== 'string' || !row.value || typeof row.value !== 'object') return;
      if (row.key.indexOf('Creatures.') === 0) creatures.set(row.key.slice('Creatures.'.length), row.value);
      else if (row.key.indexOf('Spells.') === 0) spells.set(row.key.slice('Spells.'.length), row.value);
    });
    importedCreatures = creatures;
    importedSpells = spells;
  } catch (err) {
    console.warn('Could not load the imported library:', err);
    if (!importedLoadWarningShown) {
      importedLoadWarningShown = true;
      showToast('The imported stat blocks and spells could not be loaded: ' + (err && err.message ? err.message : err), 6000);
    }
  }
  renderImportedLibrary();
  combatStatBlockKey = '';
  renderCombatStatBlocks();
  refreshMonsterRows();
}

// ---- IMPORTED LIBRARY: Improved Initiative stat block -> this site's stat block layout ----

const CR_TABLE = {
  '0': ['10', 2], '1/8': ['25', 2], '1/4': ['50', 2], '1/2': ['100', 2], '1': ['200', 2], '2': ['450', 2], '3': ['700', 2], '4': ['1,100', 2],
  '5': ['1,800', 3], '6': ['2,300', 3], '7': ['2,900', 3], '8': ['3,900', 3],
  '9': ['5,000', 4], '10': ['5,900', 4], '11': ['7,200', 4], '12': ['8,400', 4],
  '13': ['10,000', 5], '14': ['11,500', 5], '15': ['13,000', 5], '16': ['15,000', 5],
  '17': ['18,000', 6], '18': ['20,000', 6], '19': ['22,000', 6], '20': ['25,000', 6],
  '21': ['33,000', 7], '22': ['41,000', 7], '23': ['50,000', 7], '24': ['62,000', 7],
  '25': ['75,000', 8], '26': ['90,000', 8], '27': ['105,000', 8], '28': ['120,000', 8],
  '29': ['135,000', 9], '30': ['155,000', 9]
};

// One ability / trait / action: the name (with its usage note in brackets, like the rest of the site), then
// the text. A second line of text becomes its own paragraph.
function importedTextHtml(text) {
  return escapeHtml(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*\*/g, '');
}

function importedPowerHtml(power) {
  const name = String(power.Name == null ? '' : power.Name).trim().replace(/[.:]+$/, '');
  const usage = String(power.Usage == null ? '' : power.Usage).trim();
  const heading = escapeHtml(name + (usage ? ' (' + usage + ')' : ''));
  const lines = String(power.Content == null ? '' : power.Content)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return '<p><strong><em>' + heading + '.</em></strong></p>';
  let html = '<p><strong><em>' + heading + '.</em></strong> ' + importedTextHtml(lines[0]) + '</p>';
  for (let i = 1; i < lines.length; i++) html += '<p>' + importedTextHtml(lines[i]) + '</p>';
  return html;
}

function statBlockToHtml(raw) {
  const sb = raw && typeof raw === 'object' ? raw : {};
  const str = (v) => (v == null ? '' : String(v));
  const arr = (v) => (Array.isArray(v) ? v : []);
  const abilities = sb.Abilities && typeof sb.Abilities === 'object' ? sb.Abilities : {};
  const score = (key) => toNumber(abilities[key], 10);
  const modOf = (s) => Math.floor((s - 10) / 2);

  // Saving throws come as { Name: "Wis" or "Wisdom", Modifier: 7 }.
  const saves = {};
  arr(sb.Saves).concat(arr(sb.SavingThrows)).forEach((s) => {
    if (s && s.Name != null) saves[String(s.Name).trim().slice(0, 3).toLowerCase()] = toNumber(s.Modifier, 0);
  });

  // Improved Initiative adds the stat block's Initiative Modifier on top of the Dexterity modifier.
  const initiative = modOf(score('Dex')) + toNumber(sb.InitiativeModifier, 0);

  const html = [];
  const type = str(sb.Type).trim();
  if (type) html.push('<p><em>' + escapeHtml(titleCaseWords(type)) + '</em></p>');

  const acValue = toNumber(sb.AC && sb.AC.Value, 10);
  const acNotes = str(sb.AC && sb.AC.Notes).trim();
  html.push(
    '<p><strong>AC</strong> ' + acValue + (acNotes ? ' ' + escapeHtml(acNotes) : '') +
    ' &nbsp; <strong>Initiative</strong> ' + signedNumber(initiative) + ' (' + (10 + initiative) + ')</p>'
  );

  const hpValue = toNumber(sb.HP && sb.HP.Value, 1);
  const hpNotes = str(sb.HP && sb.HP.Notes).trim();
  html.push('<p><strong>HP</strong> ' + hpValue + (hpNotes ? ' ' + escapeHtml(hpNotes) : '') + '</p>');

  const speed = arr(sb.Speed).map(ucFirst).filter(Boolean);
  if (speed.length) html.push('<p><strong>Speed</strong> ' + escapeHtml(speed.join(', ')) + '</p>');

  const cell = (key) => {
    const s = score(key);
    const m = modOf(s);
    const saveKey = key.toLowerCase();
    const sv = Object.prototype.hasOwnProperty.call(saves, saveKey) ? saves[saveKey] : m;
    return '<th>' + key + '</th><td>' + s + '</td><td>' + signedNumber(m) + '</td><td>' + signedNumber(sv) + '</td>';
  };
  html.push(
    '<table class="humanoid-grid stat-abilities"><thead><tr><th></th><th></th><th>Mod</th><th>Save</th><th></th><th></th><th>Mod</th><th>Save</th><th></th><th></th><th>Mod</th><th>Save</th></tr></thead><tbody><tr>' +
    ['Str', 'Dex', 'Con'].map(cell).join('') + '</tr><tr>' + ['Int', 'Wis', 'Cha'].map(cell).join('') + '</tr></tbody></table>'
  );

  const cutOffSkills = { sleight: 'Sleight of Hand', animal: 'Animal Handling' };
  const skills = arr(sb.Skills)
    .filter((s) => s && s.Name != null && String(s.Name).trim())
    .map((s) => ({ Name: cutOffSkills[String(s.Name).trim().toLowerCase()] || s.Name, Modifier: toNumber(s.Modifier, null) }));
  if (skills.length) {
    html.push(
      '<p><strong>Skills</strong> ' +
      escapeHtml(skills.map((s) => titleCaseWords(s.Name) + (s.Modifier === null ? '' : ' ' + signedNumber(s.Modifier))).join(', ')) + '</p>'
    );
  }

  const listLine = (label, values) => {
    const items = arr(values).map(ucFirst).filter(Boolean);
    if (items.length) html.push('<p><strong>' + label + '</strong> ' + escapeHtml(items.join(', ')) + '</p>');
  };
  listLine('Vulnerabilities', sb.DamageVulnerabilities);
  listLine('Resistances', sb.DamageResistances);
  const damageImmunities = arr(sb.DamageImmunities).map(ucFirst).filter(Boolean);
  const conditionImmunities = arr(sb.ConditionImmunities).map(ucFirst).filter(Boolean);
  if (damageImmunities.length || conditionImmunities.length) {
    const parts = [];
    if (damageImmunities.length) parts.push(damageImmunities.join(', '));
    if (conditionImmunities.length) parts.push(conditionImmunities.join(', '));
    html.push('<p><strong>Immunities</strong> ' + escapeHtml(parts.join('; ')) + '</p>');
  }

  const senses = arr(sb.Senses).map(ucFirst).filter(Boolean);
  if (!senses.some((s) => /passive/i.test(s))) {
    const perception = skills.find((s) => /^perception$/i.test(String(s.Name).trim()));
    const bonus = perception && perception.Modifier !== null ? perception.Modifier : modOf(score('Wis'));
    senses.push('Passive Perception ' + (10 + bonus));
  }
  html.push('<p><strong>Senses</strong> ' + escapeHtml(senses.join('; ')) + '</p>');

  const languages = arr(sb.Languages).map(ucFirst).filter(Boolean);
  if (languages.length) html.push('<p><strong>Languages</strong> ' + escapeHtml(languages.join(', ')) + '</p>');

  const crRaw = str(sb.Challenge).trim();
  if (crRaw) {
    const crMatch = /^(\d+\/\d+|\d+(?:\.\d+)?)/.exec(crRaw);
    const crKey = crMatch ? crMatch[1] : '';
    const row = CR_TABLE[crKey];
    html.push('<p><strong>CR</strong> ' + escapeHtml(crKey || crRaw) + (row ? ' (XP ' + row[0] + '; PB +' + row[1] + ')' : '') + '</p>');
  }

  arr(sb.CustomFields).forEach((field) => {
    if (field && field.Name != null) {
      html.push('<p><strong>' + escapeHtml(str(field.Name)) + '</strong> ' + escapeHtml(str(field.Content)) + '</p>');
    }
  });

  const section = (title, list) => {
    const items = arr(list).filter((p) => p && typeof p === 'object');
    if (items.length === 0) return;
    html.push('<h4>' + title + '</h4>');
    items.forEach((p) => html.push(importedPowerHtml(p)));
  };
  section('Traits', sb.Traits);
  section('Actions', sb.Actions);
  section('Bonus Actions', sb.BonusActions);
  section('Reactions', sb.Reactions);
  section('Legendary Actions', sb.LegendaryActions);
  section('Mythic Actions', sb.MythicActions);
  section('Lair Actions', sb.LairActions);
  section('Regional Effects', sb.RegionalEffects);

  const description = str(sb.Description)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (description.length) {
    html.push('<h4>Description</h4>');
    description.forEach((line) => html.push('<p>' + importedTextHtml(line) + '</p>'));
  }

  const source = str(sb.Source).trim();
  if (source) html.push('<p class="stat-source"><strong>Source</strong> ' + escapeHtml(source) + '</p>');

  return '<div class="stat-block">' + html.join('') + '</div>';
}

const SPELL_CLASS_IDS = {
  artificer: 'class-2024-artificer', barbarian: 'class-2024-barbarian', bard: 'class-2024-bard', cleric: 'class-2024-cleric',
  druid: 'class-2024-druid', fighter: 'class-2024-fighter', monk: 'class-2024-monk', paladin: 'class-2024-paladin',
  ranger: 'class-2024-ranger', rogue: 'class-2024-rogue', sorcerer: 'class-2024-sorcerer', warlock: 'class-2024-warlock',
  wizard: 'class-2024-wizard'
};

function spellToHtml(raw) {
  const sp = raw && typeof raw === 'object' ? raw : {};
  const str = (v) => (v == null ? '' : String(v).trim());
  const level = toNumber(sp.Level, 0);
  const school = ucFirst(str(sp.School));
  const levelLine = level === 0 ? (school ? school + ' Cantrip' : 'Cantrip') : 'Level ' + level + (school ? ' ' + school : '');

  let casting = str(sp.CastingTime);
  if (sp.Ritual && !/ritual/i.test(casting)) casting = (casting ? casting + ' or ' : '') + 'Ritual';

  let header = '<p><strong>' + escapeHtml(levelLine) + '</strong>';
  const fields = [
    ['Casting Time:', casting],
    ['Components:', str(sp.Components)],
    ['Range:', str(sp.Range)],
    ['Duration:', str(sp.Duration)]
  ];
  fields.forEach((field) => {
    if (field[1]) header += '<br/>\n<strong>' + field[0] + '</strong> ' + escapeHtml(field[1]);
  });
  header += '</p>';

  const parts = [header];
  str(sp.Description)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .forEach((line) => {
      const higher = /^\**(At Higher Levels?)\**\s*[.:]?\**\s*(.*)$/i.exec(line);
      if (higher) parts.push('<p><strong>' + escapeHtml(higher[1]) + '.</strong> ' + importedTextHtml(higher[2]) + '</p>');
      else parts.push('<p>' + importedTextHtml(line) + '</p>');
    });

  const classes = (Array.isArray(sp.Classes) ? sp.Classes : []).map((c) => String(c).trim()).filter(Boolean);
  if (classes.length) {
    const links = classes.map((c) => {
      const id = SPELL_CLASS_IDS[c.toLowerCase()];
      return id ? '<a href="#" class="gloss-ref" data-ref="' + id + '">' + escapeHtml(c) + '</a>' : escapeHtml(c);
    });
    parts.push('<p><strong>Known by:</strong> ' + links.join(', ') + '</p>');
  }

  const source = str(sp.Source);
  if (source) parts.push('<p><strong>Source:</strong> ' + escapeHtml(source) + '</p>');
  return parts.join('');
}

// ---- IMPORTED LIBRARY: the two "Imported" dropdowns ----

function importedMonsterDomId(rawId) {
  return 'monster-imported-' + slugifyForId(rawId) + '-' + shortHash(String(rawId));
}

function importedSpellDomId(rawId) {
  return 'spell-imported-' + slugifyForId(rawId) + '-' + shortHash(String(rawId));
}

function sortedImportedEntries(map) {
  const rows = Array.from(map.entries()).map((pair) => ({ rawId: pair[0], item: pair[1] }));
  rows.sort((a, b) => {
    const an = String((a.item && a.item.Name) || a.rawId).toLowerCase();
    const bn = String((b.item && b.item.Name) || b.rawId).toLowerCase();
    return an < bn ? -1 : an > bn ? 1 : a.rawId < b.rawId ? -1 : 1;
  });
  return rows;
}

// A title nobody else uses: "Name", or "Name (Source)", or "Name (2)".
function uniqueImportedTitle(name, source, used, siteKeys) {
  const taken = (title) => used.has(normalizeNameKey(title)) || siteKeys.has(normalizeNameKey(title));
  let title = name;
  if (taken(title)) {
    const withSource = source ? name + ' (' + source + ')' : '';
    if (withSource && !taken(withSource)) title = withSource;
    else {
      let n = 2;
      while (taken(name + ' (' + n + ')')) n += 1;
      title = name + ' (' + n + ')';
    }
  }
  used.add(normalizeNameKey(title));
  return title;
}

function captureOpenIds(el) {
  const open = new Set();
  if (!el) return open;
  if (el.tagName === 'DETAILS' && el.open) open.add(el.id);
  el.querySelectorAll('details[open]').forEach((d) => open.add(d.id));
  return open;
}

function renderImportedSection(containerId, parentId, entry) {
  const container = document.getElementById(containerId);
  const list = container ? container.querySelector(':scope > .condition-list') : null;
  if (!list) return;
  const existing = document.getElementById(parentId);
  const wasOpen = captureOpenIds(existing);

  const wrapper = document.createElement('div');
  wrapper.innerHTML = renderDataEntryHtml(entry);
  const fresh = wrapper.firstElementChild;
  if (existing) existing.replaceWith(fresh);
  else list.insertBefore(fresh, list.firstChild);

  [fresh].concat(Array.from(fresh.querySelectorAll('details'))).forEach((d) => {
    if (!d.dataset.lazy) addSearchBarTo(d);
  });
  wasOpen.forEach((id) => {
    const d = document.getElementById(id);
    if (d && d.tagName === 'DETAILS') {
      d.open = true;
      if (d.dataset.lazy === '1') fillLazyEntry(d, true);
    }
  });
}

function renderImportedLibrary() {
  // The names on the site are only needed to keep imported names different from them.
  const nothingImported = importedCreatures.size === 0 && importedSpells.size === 0;
  const site = nothingImported ? { monsters: new Map(), spells: new Map() } : getSiteNameIndex();
  forgetReferenceIndex();

  // Forget everything that was derived from the previous contents.
  importedDomIdToRawId.forEach((rawId, domId) => {
    lazyEntryHtml.delete(domId);
    lazyEntryText.delete(domId);
    counterGroupCache.delete(domId);
  });
  importedDomIdToRawId.clear();

  // Stat blocks
  const usedMonsterTitles = new Set();
  const siteMonsterKeys = new Set(site.monsters.keys());
  const siteSpellKeys = new Set(site.spells.keys());
  const monsterChildren = sortedImportedEntries(importedCreatures).map((row) => {
    const sb = row.item || {};
    const name = String(sb.Name || row.rawId);
    const domId = importedMonsterDomId(row.rawId);
    importedDomIdToRawId.set(domId, row.rawId);
    return {
      id: domId,
      title: escapeHtml(uniqueImportedTitle(name, String(sb.Source || '').trim(), usedMonsterTitles, siteMonsterKeys)),
      html: statBlockToHtml(sb),
      lazy: true,
      combatName: name
    };
  });
  renderImportedSection(
    'monstersContainer',
    IMPORTED_MONSTERS_ID,
    buildImportedParentEntry(IMPORTED_MONSTERS_ID, 'monsters', 'stat blocks', monsterChildren)
  );

  // Spells
  const usedSpellTitles = new Set();
  const spellChildren = sortedImportedEntries(importedSpells).map((row) => {
    const sp = row.item || {};
    const name = String(sp.Name || row.rawId);
    const domId = importedSpellDomId(row.rawId);
    importedDomIdToRawId.set(domId, row.rawId);
    return {
      id: domId,
      title: escapeHtml(uniqueImportedTitle(name, String(sp.Source || '').trim(), usedSpellTitles, siteSpellKeys)),
      html:
        spellToHtml(sp) +
        '<div class="imported-actions"><button type="button" class="btn-danger" data-imported-action="delete-spell" data-imported-id="' +
        escapeHtml(row.rawId) + '">Delete this imported spell</button></div>',
      lazy: true
    };
  });
  renderImportedSection(
    'spellsContainer',
    IMPORTED_SPELLS_ID,
    buildImportedParentEntry(IMPORTED_SPELLS_ID, 'spells', 'spells', spellChildren)
  );

  // Anything that was worked out from spell or stat block names has to be worked out again.
  statRefIndex = null;
  counterSpellIndex = null;
  counterGroupCache.clear();
}

function buildImportedParentEntry(id, kind, noun, children) {
  const count = children.length;
  const html =
    count === 0
      ? '<p class="saved-empty">Nothing imported yet. Use the Import button at the top of the page.</p>'
      : '<div class="imported-actions"><button type="button" class="btn-danger" data-imported-action="delete-all-' + kind +
      '">Delete all imported ' + noun + '</button></div>';
  return {
    id: id,
    title: 'Imported' + (count > 0 ? ' <span class="saved-encounter-count">(' + count + ')</span>' : ''),
    html: html,
    children: children
  };
}

// Which imported stat blocks are in use: Improved Initiative id -> the names of the encounters that use it.
function importedStatBlockUsers() {
  const users = new Map();
  allCombatantLists(savedEncounters).forEach((list) => {
    (list.combatants || []).forEach((c) => {
      const rawId = c && c.statBlockId ? importedDomIdToRawId.get(c.statBlockId) : undefined;
      if (rawId === undefined) return;
      if (!users.has(rawId)) users.set(rawId, new Set());
      users.get(rawId).add(list.name);
    });
  });
  return users;
}

async function deleteImportedItems(kind, rawId) {
  const isMonster = kind === 'monster' || kind === 'monsters';
  const map = isMonster ? importedCreatures : importedSpells;
  const prefix = isMonster ? 'Creatures.' : 'Spells.';
  const noun = isMonster ? 'stat block' : 'spell';
  let ids = rawId === null ? Array.from(map.keys()) : [rawId];
  if (ids.length === 0) return;

  // Stat blocks that saved encounters or the turn order need are kept by "Delete all"; deleting one by itself asks first.
  const usedBy = isMonster ? importedStatBlockUsers() : new Map();
  const all = ids.length;
  if (rawId === null) ids = ids.filter((id) => !usedBy.has(id));
  const kept = all - ids.length;
  if (ids.length === 0) {
    showToast('Nothing deleted: every imported stat block is used in a saved encounter or the turn order', 5000);
    return;
  }

  let question;
  if (rawId === null) {
    question = 'Delete ' + (kept > 0 ? '' : 'all ') + ids.length + ' imported ' + noun + (ids.length === 1 ? '' : 's') + '?';
    if (kept > 0) question += ' The other ' + kept + (kept === 1 ? ' is' : ' are') + ' kept, because saved encounters or the turn order use ' + (kept === 1 ? 'it.' : 'them.');
  } else {
    question = 'Delete the imported ' + noun + ' "' + String((map.get(rawId) && map.get(rawId).Name) || rawId) + '"?';
    if (usedBy.has(rawId)) question += ' These will lose their stat block: ' + limitedLines(Array.from(usedBy.get(rawId)), 5).join(', ') + '.';
  }
  const confirmed = await confirmAction(question, 'Delete');
  if (!confirmed) return;

  try {
    await idbWrite({ deletes: ids.map((id) => prefix + id) });
  } catch (err) {
    showToast('Could not delete: ' + (err && err.message ? err.message : err), 6000);
    return;
  }
  ids.forEach((id) => map.delete(id));
  renderImportedLibrary();
  combatStatBlockKey = '';
  renderCombatStatBlocks();
  refreshMonsterRows();
  showToast(ids.length === 1 ? 'Deleted' : 'Deleted ' + ids.length + ' imported ' + noun + 's');
}

// ---- READING FILES ----

class ImportProblem extends Error {
  constructor(message, details) {
    super(message);
    this.details = details || [];
  }
}

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    if (typeof file.text === 'function') {
      file.text().then(resolve, reject);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('The file could not be read.'));
    reader.readAsText(file);
  });
}

function parseJsonText(text) {
  try {
    return JSON.parse(text);
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    const details = ['The text could not be parsed as JSON.', 'Message from the browser: ' + message];
    let index = -1;
    const posMatch = /position\s+(\d+)/i.exec(message);
    const lineMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(message);
    if (posMatch) {
      index = parseInt(posMatch[1], 10);
      const before = text.slice(0, index);
      details.push('Location: line ' + before.split('\n').length + ', column ' + (index - before.lastIndexOf('\n')) + '.');
    } else if (lineMatch) {
      details.push('Location: line ' + lineMatch[1] + ', column ' + lineMatch[2] + '.');
      const lines = text.split('\n');
      index = lines.slice(0, parseInt(lineMatch[1], 10) - 1).reduce((sum, l) => sum + l.length + 1, 0) + parseInt(lineMatch[2], 10) - 1;
    }
    if (index >= 0) {
      details.push('Text around that spot: ' + text.slice(Math.max(0, index - 40), index + 40).replace(/\s+/g, ' '));
    }
    if (/^\s*</.test(text)) details.push('The file starts with "<", so it may be an XML or HTML file saved with a .json name.');
    else if (/^\s*[A-Za-z]/.test(text) && !/^\s*(true|false|null)/.test(text)) {
      details.push('The file starts with plain text, so it may not be a JSON file at all.');
    }
    throw new ImportProblem('This file is not valid JSON.', details);
  }
}

function newPayload(fileName) {
  return { file: fileName, creatures: [], spells: [], characters: [], encounters: [], backup: null, skipped: [], ignoredKeys: 0 };
}

function looksLikeStatBlock(o) {
  return !!o && typeof o === 'object' && !Array.isArray(o) && (typeof o.Abilities === 'object' || typeof o.HP === 'object' || typeof o.AC === 'object');
}

function looksLikeSpell(o) {
  return !!o && typeof o === 'object' && !Array.isArray(o) && o.Abilities === undefined && o.Level !== undefined && (o.School !== undefined || o.CastingTime !== undefined);
}

function addCreatureToPayload(payload, id, sb, origin) {
  const name = String(sb.Name == null || sb.Name === '' ? id : sb.Name);
  if (sb.Player) {
    payload.characters.push({ name: name, statBlock: sb, currentHp: null, origin: origin });
    return;
  }
  payload.creatures.push({ id: String(id), sb: Object.assign({}, sb, { Name: name }), origin: origin });
}

function parseImportFile(fileName, rawText) {
  const text = rawText.replace(/^\uFEFF/, '').trim();
  if (!text) throw new ImportProblem('The file is empty.', ['The file contains no text at all.']);
  if (/\.xml$/i.test(fileName) || text.charAt(0) === '<') return parseXmlImport(text, fileName);
  return interpretJson(parseJsonText(text), fileName);
}

const II_ITEM_KEY = /^(?:ImprovedInitiative\.)?(Creatures|Spells|SavedEncounters|PersistentCharacters)\.(.+)$/;

function interpretJson(data, fileName) {
  const out = newPayload(fileName);

  if (Array.isArray(data)) {
    data.forEach((item, index) => {
      if (looksLikeStatBlock(item)) addCreatureToPayload(out, item.Id || makeIIId(item.Name || 'Creature ' + (index + 1)), item, 'item ' + (index + 1));
      else if (looksLikeSpell(item)) out.spells.push({ id: String(item.Id || makeIIId(item.Name)), sp: item, origin: 'item ' + (index + 1) });
      else out.skipped.push('Item ' + (index + 1) + ' of the list is not a stat block or a spell, so it was left out.');
    });
    if (out.creatures.length + out.spells.length + out.characters.length === 0) {
      throw new ImportProblem('This list does not contain any stat blocks or spells.', [
        'The file is a JSON list with ' + data.length + ' item(s), but none of them looks like an Improved Initiative stat block (a stat block needs an "Abilities", "HP" or "AC" part) or spell.'
      ].concat(out.skipped.slice(0, REPORT_DETAIL_LIMIT)));
    }
    return out;
  }

  if (!data || typeof data !== 'object') {
    throw new ImportProblem('This JSON file does not contain anything that can be imported.', [
      'The file holds a single ' + (data === null ? 'null' : typeof data) + ' value, not an object or a list.'
    ]);
  }

  if (Object.prototype.hasOwnProperty.call(data, BACKUP_MARKER_KEY)) {
    out.backup = data;
    return out;
  }

  Object.keys(data).forEach((key) => {
    const match = II_ITEM_KEY.exec(key);
    if (match) {
      const list = match[1];
      let rest = match[2];
      // Some files have the list name twice ("Creatures.Creatures.abc123"); Improved Initiative uses the last part.
      while (rest.indexOf(list + '.') === 0) rest = rest.slice(list.length + 1);
      let value = data[key];
      if (typeof value === 'string') {
        try {
          value = JSON.parse(value);
        } catch (err) {
          out.skipped.push(key + ': the stored text is not valid JSON (' + (err && err.message ? err.message : err) + ').');
          return;
        }
      }
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        out.skipped.push(key + ': this entry is not an object.');
        return;
      }
      const id = rest || String(value.Id || '');
      if (!id) {
        out.skipped.push(key + ': this entry has no id.');
        return;
      }
      if (list === 'Creatures') {
        addCreatureToPayload(out, id, value, key);
      } else if (list === 'Spells') {
        out.spells.push({ id: id, sp: Object.assign({}, value, { Name: value.Name == null || value.Name === '' ? id : value.Name }), origin: key });
      } else if (list === 'PersistentCharacters') {
        const sb = value.StatBlock || value.Statblock;
        if (!sb || typeof sb !== 'object') out.skipped.push(key + ': this character has no stat block.');
        else out.characters.push({ name: String(value.Name || sb.Name || id), statBlock: sb, currentHp: value.CurrentHP, origin: key });
      } else {
        const combatants = Array.isArray(value.Combatants) ? value.Combatants : Array.isArray(value.Creatures) ? value.Creatures : null;
        if (!combatants) out.skipped.push(key + ': this saved encounter has no combatants.');
        else out.encounters.push({ name: String(value.Name || id), path: String(value.Path || ''), combatants: combatants, origin: key, kind: 'saved' });
      }
      return;
    }

    if (key === 'ImprovedInitiative.AutoSavedEncounters.default' || key === 'AutoSavedEncounters.default') {
      let state = data[key];
      if (typeof state === 'string') {
        try {
          state = JSON.parse(state);
        } catch (err) {
          out.skipped.push(key + ': the autosaved encounter is not valid JSON (' + (err && err.message ? err.message : err) + ').');
          return;
        }
      }
      const combatants = state && (Array.isArray(state.Combatants) ? state.Combatants : Array.isArray(state.Creatures) ? state.Creatures : null);
      if (combatants && combatants.length > 0) {
        out.encounters.push({ name: 'Imported autosave', path: '', combatants: combatants, origin: key, kind: 'autosave' });
      }
      return;
    }
    out.ignoredKeys += 1;
  });

  if (out.creatures.length + out.spells.length + out.characters.length + out.encounters.length === 0) {
    if (looksLikeStatBlock(data)) {
      addCreatureToPayload(out, data.Id || makeIIId(data.Name || 'Creature'), data, 'the file');
      return out;
    }
    if (looksLikeSpell(data)) {
      out.spells.push({ id: String(data.Id || makeIIId(data.Name)), sp: data, origin: 'the file' });
      return out;
    }
    const keys = Object.keys(data);
    throw new ImportProblem('This file does not contain any data this site can import.', [
      'It is valid JSON with ' + keys.length + ' top-level entr' + (keys.length === 1 ? 'y' : 'ies') + ', but none of them is an Improved Initiative library item (a name like "Creatures.<id>", "Spells.<id>", "SavedEncounters.<id>" or "PersistentCharacters.<id>"), a single stat block, a list of stat blocks, or a DM Screen backup.',
      'The first entries are: ' + (keys.slice(0, 8).join(', ') || '(none)') + (keys.length > 8 ? ', ...' : '')
    ]);
  }
  return out;
}

// ---- DnDAppFile XML (a port of Improved Initiative's own XML importer) ----

function parseXmlImport(xmlText, fileName) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const errorEl = doc.getElementsByTagName('parsererror')[0];
  if (errorEl) {
    const lines = errorEl.textContent.trim().split('\n').map((l) => l.trim()).filter(Boolean);
    throw new ImportProblem('This file is not valid XML.', [
      'The XML could not be read.',
      'Message from the browser: ' + (lines[0] || 'unknown error'),
      lines[1] ? 'More: ' + lines[1] : ''
    ].filter(Boolean));
  }

  const out = newPayload(fileName);
  const monsters = Array.from(doc.getElementsByTagName('monster'));
  const spells = Array.from(doc.getElementsByTagName('spell'));
  if (monsters.length + spells.length === 0) {
    throw new ImportProblem('No stat blocks or spells were found in this XML file.', [
      'The file is valid XML, but it has no <monster> or <spell> elements. Improved Initiative reports the same problem as "Could not retrieve any statblocks or spells".',
      'The file\'s main element is <' + (doc.documentElement ? doc.documentElement.nodeName : '?') + '>.'
    ]);
  }

  monsters.forEach((el, index) => {
    try {
      const sb = xmlMonsterToStatBlock(el);
      addCreatureToPayload(out, makeIIId(sb.Name), sb, 'monster ' + (index + 1));
    } catch (err) {
      out.skipped.push('Monster ' + (index + 1) + ' of the XML file could not be read: ' + (err && err.message ? err.message : err));
    }
  });
  spells.forEach((el, index) => {
    try {
      const sp = xmlSpellToSpell(el);
      out.spells.push({ id: makeIIId(sp.Name), sp: sp, origin: 'spell ' + (index + 1) });
    } catch (err) {
      out.skipped.push('Spell ' + (index + 1) + ' of the XML file could not be read: ' + (err && err.message ? err.message : err));
    }
  });
  return out;
}

function xmlText(el, selector) {
  const node = el.querySelector(selector);
  return node ? node.textContent : '';
}

function xmlValueAndNotes(raw) {
  const match = /([\d]+) ?(.*)/.exec(raw || '');
  if (!match) return { Value: 0, Notes: '' };
  return { Value: parseInt(match[1], 10), Notes: match[2] };
}

function xmlCommaList(raw) {
  return String(raw || '').split(', ').filter((s) => s.length > 0);
}

function xmlModifiers(raw) {
  return xmlCommaList(raw).map((entry) => {
    const parts = entry.split(' ');
    const modifier = parseInt(parts[parts.length - 1], 10);
    return { Name: parts.slice(0, -1).join(' '), Modifier: isNaN(modifier) ? 0 : modifier };
  });
}

function xmlPowers(el, tag) {
  return Array.from(el.querySelectorAll(tag)).map((node) => ({
    Name: xmlText(node, 'name'),
    Content: Array.from(node.querySelectorAll('text')).map((t) => t.textContent).join('\n'),
    Usage: ''
  }));
}

const XML_SIZES = { T: 'Tiny', S: 'Small', M: 'Medium', L: 'Large', H: 'Huge', G: 'Gargantuan' };
const XML_SCHOOLS = { A: 'Abjuration', C: 'Conjuration', D: 'Divination', EN: 'Enchantment', EV: 'Evocation', I: 'Illusion', N: 'Necromancy', T: 'Transmutation' };

function xmlMonsterToStatBlock(el) {
  const name = xmlText(el, 'name');
  if (!name) throw new Error('it has no <name>.');
  const typeParts = xmlText(el, 'type').split(',');
  const size = XML_SIZES[xmlText(el, 'size')] || xmlText(el, 'size');
  const alignment = xmlText(el, 'alignment');
  const description = xmlText(el, 'description');
  const sourceInDescription = /Source: (.*)/.exec(description);
  const source = sourceInDescription ? sourceInDescription[1].split(',')[0].trim() : typeParts.length > 1 ? typeParts[typeParts.length - 1].trim() : '';
  const typeText = typeParts.length > 1 ? typeParts.slice(0, -1).join(',') : typeParts[0];
  return {
    Id: makeIIId(name),
    Name: name,
    Path: '',
    Source: source,
    Type: (size ? size + ' ' : '') + typeText.trim() + (alignment ? ', ' + alignment : ''),
    HP: xmlValueAndNotes(xmlText(el, 'hp')),
    AC: xmlValueAndNotes(xmlText(el, 'ac')),
    Challenge: xmlText(el, 'cr'),
    Speed: xmlCommaList(xmlText(el, 'speed')),
    Abilities: {
      Str: toNumber(xmlText(el, 'str'), 10), Dex: toNumber(xmlText(el, 'dex'), 10), Con: toNumber(xmlText(el, 'con'), 10),
      Int: toNumber(xmlText(el, 'int'), 10), Wis: toNumber(xmlText(el, 'wis'), 10), Cha: toNumber(xmlText(el, 'cha'), 10)
    },
    Saves: xmlModifiers(xmlText(el, 'save')),
    Skills: xmlModifiers(xmlText(el, 'skill')),
    DamageResistances: xmlCommaList(xmlText(el, 'resist')),
    DamageImmunities: xmlCommaList(xmlText(el, 'immune')),
    DamageVulnerabilities: xmlCommaList(xmlText(el, 'vulnerable')),
    ConditionImmunities: xmlCommaList(xmlText(el, 'conditionImmune')),
    Senses: xmlCommaList(xmlText(el, 'senses')),
    Languages: xmlCommaList(xmlText(el, 'languages')),
    Traits: xmlPowers(el, 'trait'),
    Actions: xmlPowers(el, 'action'),
    BonusActions: xmlPowers(el, 'bonus'),
    Reactions: xmlPowers(el, 'reaction'),
    LegendaryActions: xmlPowers(el, 'legendary'),
    MythicActions: xmlPowers(el, 'mythic'),
    Description: description,
    Player: ''
  };
}

function xmlSpellToSpell(el) {
  const name = xmlText(el, 'name');
  if (!name) throw new Error('it has no <name>.');
  const description = Array.from(el.querySelectorAll('text')).map((t) => t.textContent).join('\n');
  const sourceInDescription = /Source: (.*)/.exec(description);
  return {
    Id: makeIIId(name),
    Name: name,
    Path: '',
    Source: sourceInDescription ? sourceInDescription[1].split(',')[0].trim() : '',
    Level: toNumber(xmlText(el, 'level'), 0),
    School: XML_SCHOOLS[xmlText(el, 'school')] || xmlText(el, 'school'),
    CastingTime: xmlText(el, 'time'),
    Range: xmlText(el, 'range'),
    Components: xmlText(el, 'components'),
    Duration: xmlText(el, 'duration'),
    Classes: xmlCommaList(xmlText(el, 'classes')),
    Description: description,
    Ritual: xmlText(el, 'ritual') === 'YES'
  };
}

function problemFromError(fileName, err) {
  if (err instanceof ImportProblem) return { file: fileName, message: err.message, details: err.details };
  return {
    file: fileName,
    message: 'An unexpected error stopped the import of this file.',
    details: ['Message from the browser: ' + (err && err.message ? err.message : String(err))]
  };
}

// ---- COUNTER NOTES -> CHECKBOXES ----
// Improved Initiative keeps limited uses as text in a combatant's notes ("Legendary Resistance [2/3]": 2 of 3
// uses are LEFT). This site keeps them as checkboxes (a ticked box is a USED one). So the number of ticked
// boxes is max - current. A counter at full (nothing used) needs no ticks. When a line cannot be matched with
// certainty to exactly one checkbox row, it is NOT guessed: it is reported instead.

function tickedStateForGroup(group, used) {
  const state = getCounterDefaultState(group);
  const baseCount = group.count - (group.usedByDefault || 0);
  const ticks = Math.min(used, baseCount);
  for (let i = 0; i < baseCount; i++) state[i] = i < ticks;
  return state;
}

// The spell rows of the "Innate Spellcasting" trait, grouped like Improved Initiative's "N/day" counters:
// every N/day list of spells is one run.
function computeInnateRuns(groups) {
  const runs = [];
  let previous = null;
  groups.forEach((g) => {
    if (g.kind !== 'spell' || g.section !== 'Traits' || !/^innate spellcasting$/i.test(String(g.owner || '').trim())) return;
    if (previous && previous.block === g.block && previous.tag === g.tag) runs[runs.length - 1].push(g);
    else runs.push([g]);
    previous = g;
  });
  return runs;
}

// The note a combatant from Improved Initiative gets on its row in the turn order: whatever was written in its
// notes, and the text of its tags. Counter lines ("Web [1/1]") and the headings Improved Initiative writes above
// them are left out, because those become checkboxes.
function importedNoteText(state) {
  const parts = String(state.CurrentNotes == null ? '' : state.CurrentNotes)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/\[\s*\d+\s*\/\s*\d+\s*\]$/.test(line) && !/^(innate )?spellcasting slots$/i.test(line));
  (Array.isArray(state.Tags) ? state.Tags : []).forEach((tag) => {
    const text = String((tag && typeof tag === 'object' ? tag.Text : tag) || '').trim();
    if (text) parts.push(text);
  });
  return parts.join('; ');
}

// The names the combatants of an Improved Initiative encounter get on this site, in the same order.
function importedCombatantNames(states) {
  const baseNames = states.map((c) => String((c.StatBlock || c.Statblock).Name || 'Combatant'));
  const seen = {};
  return states.map((c, i) => {
    const baseName = baseNames[i];
    seen[baseName] = (seen[baseName] || 0) + 1;
    if (c.Alias) return String(c.Alias);
    if (baseNames.filter((n) => n === baseName).length > 1) return baseName + ' ' + (c.IndexLabel ? c.IndexLabel : seen[baseName]);
    return baseName;
  });
}

// Gives the combatants of an encounter that is already saved the notes from the file. Only combatants that never
// had a note get one, so a note that was changed or removed on this site stays that way. Returns a changed copy
// and the number of notes added.
function addImportedNotes(encounter, states) {
  const combatantsCopy = (encounter.combatants || []).slice();
  const names = importedCombatantNames(states);
  const used = new Set();
  let added = 0;
  states.forEach((c, i) => {
    const wanted = names[i].trim().toLowerCase();
    const index = combatantsCopy.findIndex((x, n) => !used.has(n) && String(x.name).trim().toLowerCase() === wanted);
    if (index === -1) return;
    used.add(index);
    const note = importedNoteText(c);
    if (!note || combatantsCopy[index].note !== undefined) return;
    combatantsCopy[index] = Object.assign({}, combatantsCopy[index], { note: note });
    added += 1;
  });
  return { encounter: Object.assign({}, encounter, { combatants: combatantsCopy }), added: added };
}

function convertIINotesToCounters(groups, notes, reactionsSpent) {
  const counters = {};
  const unmatched = [];
  let converted = 0;

  const spent = toNumber(reactionsSpent, 0);
  if (spent > 0) {
    const reactionGroup = groups.find((g) => g.key === 'reactions');
    if (reactionGroup) {
      const state = getCounterDefaultState(reactionGroup);
      for (let i = 0; i < Math.min(spent, state.length); i++) state[i] = true;
      counters[reactionGroup.key] = state;
      converted += 1;
    }
  }

  const text = notes == null ? '' : String(notes);
  if (text.trim()) {
    const lines = text.split(/\r?\n/);
    const bareLine = /^\s*\[\s*\d+\s*\/\s*\d+\s*\]\s*$/;
    const bareCount = lines.filter((l) => bareLine.test(l)).length;
    const innateRuns = computeInnateRuns(groups);
    let bareIndex = 0;

    lines.forEach((rawLine) => {
      const line = rawLine.trim();
      const m = /^(.*?)\s*\[\s*(\d+)\s*\/\s*(\d+)\s*\]\s*$/.exec(line);
      if (!m) return;
      const label = m[1].trim();
      const current = parseInt(m[2], 10);
      const max = parseInt(m[3], 10);
      const used = Math.max(0, max - current);
      let position = -1;
      if (label === '') {
        position = bareIndex;
        bareIndex += 1;
      }
      if (used === 0) return; // nothing used: the boxes start unticked anyway

      let target = null;
      let reason = '';
      if (label === '') {
        // A bare "[3/3]" is one "N/day" list of the Innate Spellcasting trait, in the order they appear.
        if (innateRuns.length === bareCount && innateRuns[position]) {
          const run = innateRuns[position];
          if (run.length === 1) target = run[0];
          else reason = 'it covers ' + run.length + ' spells and the notes do not say which one was used';
        } else {
          const candidates = groups.filter((g) => g.kind === 'spell' && g.count === max);
          if (candidates.length === 1) target = candidates[0];
          else reason = 'the notes do not say which spell it belongs to';
        }
      } else if (/^legendary actions$/i.test(label)) {
        target = groups.find((g) => g.key === 'legendary-actions') || null;
        if (!target) reason = 'this stat block has no legendary actions';
      } else {
        const slot = /^(\d+)(st|nd|rd|th) level$/i.exec(label);
        if (slot) {
          target = groups.find((g) => g.kind === 'slots' && g.key === 'slots:' + slot[1] + slot[2].toLowerCase()) || null;
          if (!target) reason = 'this stat block has no ' + slot[1] + slot[2].toLowerCase() + '-level spell slots';
        } else {
          const wanted = counterBaseName(label);
          const candidates = groups.filter((g) => g.kind !== 'reaction' && g.kind !== 'legendary' && counterBaseName(g.label) === wanted);
          if (candidates.length === 1) target = candidates[0];
          else reason = candidates.length > 1 ? 'several abilities on the stat block have that name' : 'no ability with that name on the stat block';
        }
      }

      if (target) {
        counters[target.key] = tickedStateForGroup(target, used);
        converted += 1;
      } else {
        unmatched.push({ line: line, reason: reason });
      }
    });
  }
  return { counters: converted > 0 ? counters : null, converted: converted, unmatched: unmatched };
}

// ---- RECONNECTING COMBATANTS TO THEIR STAT BLOCKS ----
// A combatant only remembers the id of its stat block. When that stat block is gone (an imported one that was
// deleted), the combatant is left without one. An Improved Initiative file has a full copy of the stat block
// inside every combatant, so importing the file again can repair this, also in encounters that are not imported
// again. A stat block is only used when its name, its old id or the encounter shows that it is the right one.

function findCombatantsWithoutStatBlock(lists) {
  const found = [];
  lists.forEach((list) => {
    (list.combatants || []).forEach((c) => {
      if (c && c.statBlockId && !lazyEntryHtml.has(c.statBlockId)) found.push({ list: list.name, combatant: c });
    });
  });
  return found;
}

function allCombatantLists(encounters) {
  return [{ name: 'Turn order', combatants: combatants }].concat(encounters);
}

// "Goblin 3" and "Goblin" are the same creature.
function combatantNameKeys(name) {
  const full = normalizeNameKey(name);
  const base = normalizeNameKey(String(name == null ? '' : name).replace(/\s+\d+$/, ''));
  return base && base !== full ? [full, base] : [full];
}

// Every stat block in the import files that a combatant could have been using.
function collectStatBlockSources(plan) {
  const sources = [];
  const add = (sb, id, names, encounter, maxHp) => {
    if (!sb || typeof sb !== 'object' || sb.Player) return;
    const hash = statBlockContentHash(sb);
    const keys = new Set();
    names.forEach((n) => {
      if (n) combatantNameKeys(n).forEach((k) => keys.add(k));
    });
    keys.delete('');
    // The ids this stat block can have been given by an earlier import.
    const ids = [importedMonsterDomId(id), importedMonsterDomId(id + '_' + hash)];
    sources.push({ sb: sb, hash: hash, names: keys, ids: ids, encounter: encounter, maxHp: maxHp });
  };
  plan.encounters.forEach((enc) => {
    enc.combatants.forEach((c) => {
      if (!c || typeof c !== 'object' || c.PersistentCharacterId) return;
      const sb = c.StatBlock || c.Statblock;
      if (!sb || typeof sb !== 'object') return;
      const maxHp = toNumber(c.MaxHP !== undefined ? c.MaxHP : sb.HP && sb.HP.Value, null);
      add(sb, String(sb.Id || makeIIId(sb.Name)), [sb.Name, c.Alias], encounterFinalName(enc).trim().toLowerCase(), maxHp);
    });
  });
  plan.creatures.forEach((c) => add(c.sb, c.id, [c.sb.Name], null, toNumber(c.sb.HP && c.sb.HP.Value, null)));
  return sources;
}

// The stat block that belongs to this combatant, or null when it is not certain which one it is.
function findStatBlockSourceFor(combatant, encounterName, sources) {
  const nameKeys = combatantNameKeys(combatant.name);
  const sameName = (s) => nameKeys.some((k) => s.names.has(k));
  const sameId = (s) => s.ids.indexOf(combatant.statBlockId) !== -1;
  const enc = String(encounterName).trim().toLowerCase();
  const sameEncounter = (s) => s.encounter !== null && (s.encounter === enc || s.encounter === enc.replace(/ \(\d+\)$/, ''));
  const sameHp = (s) => s.maxHp === combatant.maxHp;
  const only = (list) => (list.length > 0 && list.every((s) => s.hash === list[0].hash) ? list[0] : null);
  const pick = (list) => only(list) || only(list.filter(sameEncounter)) || only(list.filter(sameHp)) || only(list.filter((s) => sameEncounter(s) && sameHp(s)));
  return (
    only(sources.filter((s) => s.ids[1] === combatant.statBlockId)) || // the old id names this exact version
    pick(sources.filter((s) => sameId(s) && sameName(s))) ||
    pick(sources.filter((s) => sameEncounter(s) && sameName(s))) ||
    pick(sources.filter(sameName)) ||
    pick(sources.filter(sameId))
  );
}

// ---- THE IMPORT PLAN ----

function combinePayloads(payloads) {
  const plan = { creatures: new Map(), spells: new Map(), characters: [], encounters: [], skipped: [], ignoredKeys: 0, files: [] };
  payloads.forEach((p) => {
    plan.files.push(p.file);
    p.creatures.forEach((c) => plan.creatures.set(c.id, c)); // the same id again replaces the earlier one, like Improved Initiative
    p.spells.forEach((s) => plan.spells.set(s.id, s));
    p.characters.forEach((c) => plan.characters.push(c));
    p.encounters.forEach((e) => plan.encounters.push(e));
    p.skipped.forEach((line) => plan.skipped.push(p.file + ': ' + line));
    plan.ignoredKeys += p.ignoredKeys;
  });
  // Encounters with the same name (capitals do not count) inside the files are all kept: the second one gets a number.
  const used = new Set();
  plan.encounters.forEach((enc) => {
    const base = encounterFinalName(enc).trim() || 'Imported encounter';
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = base + ' (' + n + ')';
    used.add(name.toLowerCase());
    enc.uniqueName = name;
  });
  return plan;
}

function encounterFinalName(enc) {
  return enc.uniqueName || (enc.path ? enc.path + ' / ' + enc.name : enc.name);
}

function analyseConflicts(plan) {
  const site = getSiteNameIndex();
  const conflicts = { creatures: [], spells: [], encounters: [], any: false };
  plan.creatures.forEach((c) => {
    if (isAlreadyOnSite(c.sb)) conflicts.creatures.push(c.sb.Name);
  });
  plan.spells.forEach((s) => {
    if (site.spells.has(normalizeNameKey(s.sp.Name))) conflicts.spells.push(s.sp.Name);
  });
  const existing = new Set(savedEncounters.map((e) => e.name.trim().toLowerCase()));
  plan.encounters.forEach((enc) => {
    if (existing.has(encounterFinalName(enc).trim().toLowerCase())) conflicts.encounters.push(encounterFinalName(enc));
  });
  conflicts.any = conflicts.creatures.length + conflicts.spells.length + conflicts.encounters.length > 0;
  return conflicts;
}

function statBlockContentHash(sb) {
  const copy = Object.assign({}, sb);
  delete copy.Id;
  delete copy.Path;
  delete copy.Version;
  delete copy.LastUpdateMs;
  return shortHash(JSON.stringify(copy));
}

// A stat block with nothing in it (what Improved Initiative's "Quick Add" makes) is not worth a library entry.
function isTrivialStatBlock(sb) {
  const has = (v) => Array.isArray(v) && v.length > 0;
  if (has(sb.Traits) || has(sb.Actions) || has(sb.BonusActions) || has(sb.Reactions) || has(sb.LegendaryActions) || has(sb.MythicActions) || has(sb.CustomFields)) return false;
  if (String(sb.Type || '').trim() || String(sb.Description || '').trim()) return false;
  if (has(sb.Saves) || has(sb.Skills) || has(sb.Senses) || has(sb.Languages)) return false;
  const abilities = sb.Abilities && typeof sb.Abilities === 'object' ? sb.Abilities : {};
  return ['Str', 'Dex', 'Con', 'Int', 'Wis', 'Cha'].every((k) => toNumber(abilities[k], 10) === 10);
}

function newCombatantId() {
  idCounter += 1;
  return 'c-' + Date.now() + '-' + idCounter;
}

async function applyImportPlan(plan, decisions) {
  const site = getSiteNameIndex();
  const result = {
    creaturesAdded: [], creaturesUpdated: [], creaturesSkipped: 0,
    spellsAdded: [], spellsUpdated: [], spellsSkipped: 0,
    embeddedAdded: [],
    reconnected: [], stillWithoutStatBlock: [],
    encountersAdded: [], encountersSkipped: [], encountersEmpty: [],
    players: [],
    notesAdded: 0, countersConverted: 0, countersUnmatched: [],
    warnings: []
  };

  // Looked up before anything is added: a new stat block could get the id of a deleted one.
  const withoutStatBlock = new Set(findCombatantsWithoutStatBlock(allCombatantLists(savedEncounters)).map((x) => x.combatant));

  const newCreatures = new Map(importedCreatures);
  const newSpells = new Map(importedSpells);
  const puts = [];
  const stamp = Date.now();

  // 1. library stat blocks and spells
  plan.creatures.forEach((c) => {
    const conflicts = isAlreadyOnSite(c.sb);
    if (conflicts && decisions.creatures !== 'add') {
      result.creaturesSkipped += 1;
      return;
    }
    // The id may already belong to a differently named stat block that came from a saved encounter: keep both.
    const holder = newCreatures.get(c.id);
    const id = holder && normalizeNameKey(holder.Name) !== normalizeNameKey(c.sb.Name) ? c.id + '_' + statBlockContentHash(c.sb) : c.id;
    const record = Object.assign({}, c.sb, { Id: id, Name: c.sb.Name, LastUpdateMs: stamp });
    if (newCreatures.has(id)) result.creaturesUpdated.push(c.sb.Name);
    else result.creaturesAdded.push(c.sb.Name);
    newCreatures.set(id, record);
    puts.push({ key: 'Creatures.' + id, value: record });
  });
  plan.spells.forEach((s) => {
    const conflicts = site.spells.has(normalizeNameKey(s.sp.Name));
    if (conflicts && decisions.spells !== 'add') {
      result.spellsSkipped += 1;
      return;
    }
    const record = Object.assign({}, s.sp, { Id: s.id, Name: s.sp.Name, LastUpdateMs: stamp });
    if (newSpells.has(s.id)) result.spellsUpdated.push(s.sp.Name);
    else result.spellsAdded.push(s.sp.Name);
    newSpells.set(s.id, record);
    puts.push({ key: 'Spells.' + s.id, value: record });
  });

  // 2. player characters -> remembered AC and max HP
  const newProfiles = Object.assign({}, playerProfiles);
  const rememberPlayer = (name, statBlock, overwrite) => {
    const key = String(name).trim().toLowerCase();
    if (!key) return;
    const ac = toNumber(statBlock && statBlock.AC && statBlock.AC.Value, null);
    const maxHp = toNumber(statBlock && statBlock.HP && statBlock.HP.Value, null);
    if (ac === null && maxHp === null) return;
    if (newProfiles[key] && !overwrite) return;
    const profile = {};
    if (ac !== null) profile.ac = ac;
    if (maxHp !== null) profile.maxHp = maxHp;
    newProfiles[key] = profile;
    if (result.players.indexOf(name) === -1) result.players.push(name);
  };
  plan.characters.forEach((c) => rememberPlayer(c.name, c.statBlock, true));

  // 3. saved encounters (and the autosaved encounter)
  const hashToId = new Map();
  newCreatures.forEach((record, id) => hashToId.set(statBlockContentHash(record), id));
  const groupCache = new Map();
  const groupsFor = (statBlockId, html) => {
    if (!groupCache.has(statBlockId)) groupCache.set(statBlockId, computeCounterGroups(html));
    return groupCache.get(statBlockId);
  };

  // Which stat block does a combatant use? A site monster of the same name, else an imported one (made from
  // the copy of the stat block saved inside the encounter), else none.
  const resolveStatBlock = (sb) => {
    const name = String(sb.Name || '').trim();
    // Same name and source, or (a combatant saved in an encounter) the very same creature under another source name.
    const siteId = findSiteMonsterId(name, sb.Source) || findEquivalentSiteMonsterId(sb);
    if (siteId) return { id: siteId, html: lazyEntryHtml.get(siteId) || '' };
    if (isTrivialStatBlock(sb)) return null;
    const hash = statBlockContentHash(sb);
    let id = hashToId.get(hash);
    if (!id) {
      let candidate = String(sb.Id || makeIIId(name));
      if (newCreatures.has(candidate) || plan.creatures.has(candidate)) candidate = candidate + '_' + hash;
      id = candidate;
      const record = Object.assign({}, sb, { Id: id, Name: name || id, LastUpdateMs: stamp });
      newCreatures.set(id, record);
      hashToId.set(hash, id);
      puts.push({ key: 'Creatures.' + id, value: record });
      result.embeddedAdded.push(record.Name);
    }
    return { id: importedMonsterDomId(id), html: statBlockToHtml(newCreatures.get(id)) };
  };

  const existingNames = new Set(savedEncounters.map((e) => e.name.trim().toLowerCase()));
  const newEncounters = savedEncounters.slice();
  const skippedEncounters = []; // already saved here: only notes are added to them
  plan.encounters.forEach((enc) => {
    let name = encounterFinalName(enc).trim() || 'Imported encounter';
    const clash = existingNames.has(name.toLowerCase());
    if (clash && decisions.encounters === 'skip') {
      result.encountersSkipped.push(name);
      skippedEncounters.push({ name: name, states: enc.combatants.filter((c) => c && typeof c === 'object' && typeof (c.StatBlock || c.Statblock) === 'object') });
      return;
    }

    const sources = enc.combatants.filter((c) => c && typeof c === 'object').map((c) => ({ state: c, sb: c.StatBlock || c.Statblock }));
    const valid = sources.filter((x) => x.sb && typeof x.sb === 'object');
    if (valid.length < sources.length) result.warnings.push('"' + name + '": ' + (sources.length - valid.length) + ' combatant(s) had no stat block and were left out.');
    if (valid.length === 0) {
      result.encountersEmpty.push(name);
      return;
    }

    const names = importedCombatantNames(valid.map((x) => x.state));
    const converted = valid.map((x, i) => {
      const sb = x.sb;
      const c = x.state;
      const displayName = names[i];

      const maxHp = toNumber(c.MaxHP !== undefined ? c.MaxHP : sb.HP && sb.HP.Value, null);
      const hp = toNumber(c.CurrentHP, maxHp);
      const combatant = {
        id: newCombatantId(),
        name: displayName,
        initiative: toNumber(c.Initiative, 0),
        isHidden: !!c.Hidden,
        ac: toNumber(sb.AC && sb.AC.Value, null),
        hp: hp,
        maxHp: maxHp
      };
      const note = importedNoteText(c);
      if (note) {
        combatant.note = note;
        result.notesAdded += 1;
      }

      const isPlayer = !!(sb.Player || c.PersistentCharacterId);
      if (isPlayer) {
        rememberPlayer(displayName, sb, false);
        return combatant;
      }
      const resolved = resolveStatBlock(sb);
      if (resolved) {
        combatant.statBlockId = resolved.id;
        const conversion = convertIINotesToCounters(groupsFor(resolved.id, resolved.html), c.CurrentNotes, c.ReactionsSpent);
        if (conversion.counters) combatant.counters = conversion.counters;
        result.countersConverted += conversion.converted;
        conversion.unmatched.forEach((u) => result.countersUnmatched.push(displayName + ': "' + u.line + '" (' + u.reason + ')'));
      }
      return combatant;
    });

    if (clash && decisions.encounters === 'both') {
      let n = 2;
      while (existingNames.has((name + ' (' + n + ')').toLowerCase())) n += 1;
      name = name + ' (' + n + ')';
    } else if (clash && decisions.encounters === 'replace') {
      const index = newEncounters.findIndex((e) => e.name.trim().toLowerCase() === name.toLowerCase());
      if (index !== -1) newEncounters.splice(index, 1);
    }
    existingNames.add(name.toLowerCase());
    encounterIdCounter += 1;
    newEncounters.push({ id: 'enc-' + Date.now() + '-' + encounterIdCounter, name: name, savedAt: Date.now(), imported: true, combatants: converted });
    result.encountersAdded.push(name);
  });

  // Combatants whose stat block is gone get it back. Copies are changed, so nothing happens if storing fails.
  const statBlockSources = withoutStatBlock.size > 0 ? collectStatBlockSources(plan) : [];
  const reconnect = (list, listName) =>
    (list || []).map((c) => {
      if (!withoutStatBlock.has(c)) return c;
      const source = findStatBlockSourceFor(c, listName, statBlockSources);
      const resolved = source ? resolveStatBlock(source.sb) : null;
      if (!resolved) {
        result.stillWithoutStatBlock.push(listName + ': ' + c.name);
        return c;
      }
      result.reconnected.push(listName + ': ' + c.name);
      return Object.assign({}, c, { statBlockId: resolved.id });
    });
  if (withoutStatBlock.size > 0) {
    newEncounters.forEach((enc, index) => {
      if ((enc.combatants || []).some((c) => withoutStatBlock.has(c))) {
        newEncounters[index] = Object.assign({}, enc, { combatants: reconnect(enc.combatants, enc.name) });
      }
    });
  }
  const newCombatants = reconnect(combatants, 'Turn order');
  skippedEncounters.forEach((skipped) => {
    const index = newEncounters.findIndex((e) => e.name.trim().toLowerCase() === skipped.name.toLowerCase());
    if (index === -1) return;
    const withNotes = addImportedNotes(newEncounters[index], skipped.states);
    if (withNotes.added === 0) return;
    newEncounters[index] = withNotes.encounter;
    result.notesAdded += withNotes.added;
  });

  // 4. store everything. The library goes first, in a single transaction: if it fails, nothing has changed yet.
  if (puts.length > 0) {
    try {
      await idbWrite({ puts: puts });
    } catch (err) {
      throw new ImportProblem('The browser could not store the imported stat blocks and spells.', [
        'Message from the browser: ' + (err && err.message ? err.message : String(err)),
        'Nothing was changed. The usual cause is that the browser\'s storage is full or blocked (for example in a private window).'
      ]);
    }
  }
  importedCreatures = newCreatures;
  importedSpells = newSpells;
  playerProfiles = newProfiles;
  savedEncounters = newEncounters;
  combatants = newCombatants;
  if (result.encountersAdded.length > 0) lastEncounterName = result.encountersAdded[result.encountersAdded.length - 1];
  if (result.encountersAdded.length > 0 || result.reconnected.length > 0 || result.notesAdded > 0) {
    if (!persistSavedEncounters(true)) {
      result.warnings.push('The saved encounters could not be stored in the browser (its storage is full or blocked). They are available until this page is closed.');
    }
  }
  try {
    save();
  } catch (err) {
    result.warnings.push('The remembered player values could not be stored in the browser (' + (err && err.message ? err.message : err) + ').');
  }
  renderImportedLibrary();
  renderSavedEncounters();
  combatStatBlockKey = '';
  render();
  return result;
}

// ---- BACKUP: restore ----

function describeBackup(data) {
  const info = { combatants: 0, encounters: 0, creatures: 0, spells: 0, players: 0, timers: 0, noteWords: 0, hasNotes: false };
  Object.keys(data).forEach((key) => {
    if (key.indexOf('Creatures.') === 0) info.creatures += 1;
    else if (key.indexOf('Spells.') === 0) info.spells += 1;
  });
  const state = data[LOCAL_STORAGE_PREFIX + 'InitiativeState'];
  if (state && typeof state === 'object') {
    info.combatants = Array.isArray(state.combatants) ? state.combatants.length : 0;
    info.players = state.players && typeof state.players === 'object' ? Object.keys(state.players).length : 0;
  }
  const encs = data[SAVED_ENCOUNTERS_KEY];
  if (encs && typeof encs === 'object') info.encounters = Array.isArray(encs.encounters) ? encs.encounters.length : 0;
  const timerData = data[TIMERS_KEY];
  if (timerData && typeof timerData === 'object') info.timers = Array.isArray(timerData.timers) ? timerData.timers.length : 0;
  const notes = data[SESSION_NOTES_KEY];
  if (notes && typeof notes === 'object' && typeof notes.text === 'string') {
    info.hasNotes = true;
    info.noteWords = countWords(notes.text);
  }
  return info;
}

async function restoreBackup(data) {
  const libraryRows = [];
  const localEntries = [];
  Object.keys(data).forEach((key) => {
    if (key === BACKUP_MARKER_KEY) return;
    const value = data[key];
    if (key.indexOf('Creatures.') === 0 || key.indexOf('Spells.') === 0) {
      if (value && typeof value === 'object') libraryRows.push({ key: key, value: value });
    } else if (key.indexOf(LOCAL_STORAGE_PREFIX) === 0) {
      localEntries.push([key, typeof value === 'string' ? value : JSON.stringify(value)]);
    }
  });

  // A backup made before the session notes existed has none in it: the current notes are then kept.
  if (!describeBackup(data).hasNotes) {
    saveSessionNotes();
    const currentNotes = localStorage.getItem(SESSION_NOTES_KEY);
    const position = localEntries.findIndex((pair) => pair[0] === SESSION_NOTES_KEY);
    if (position !== -1) localEntries.splice(position, 1);
    if (currentNotes !== null) localEntries.push([SESSION_NOTES_KEY, currentNotes]);
  }

  // Remember what is there now, so a failure half-way can put it back.
  const previous = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && key.indexOf(LOCAL_STORAGE_PREFIX) === 0) previous.push([key, localStorage.getItem(key)]);
  }
  const putPreviousBack = () => {
    try {
      previous.forEach((pair) => localStorage.setItem(pair[0], pair[1]));
    } catch (ignore) {
      /* nothing more can be done */
    }
  };

  suspendSaving = true;
  try {
    previous.forEach((pair) => localStorage.removeItem(pair[0]));
    localEntries.forEach((pair) => localStorage.setItem(pair[0], pair[1]));
  } catch (err) {
    previous.forEach((pair) => localStorage.removeItem(pair[0]));
    putPreviousBack();
    suspendSaving = false;
    throw new ImportProblem('The browser could not store the restored data.', [
      'Message from the browser: ' + (err && err.message ? err.message : String(err)),
      'Nothing was changed. The browser\'s storage may be full.'
    ]);
  }

  try {
    await idbWrite({ clear: true, puts: libraryRows });
  } catch (err) {
    localEntries.forEach((pair) => localStorage.removeItem(pair[0]));
    putPreviousBack();
    suspendSaving = false;
    throw new ImportProblem('The browser could not store the imported stat blocks and spells from the backup.', [
      'Message from the browser: ' + (err && err.message ? err.message : String(err)),
      'Nothing was changed.'
    ]);
  }
  return describeBackup(data);
}

// ---- THE ONE POP-UP ----
// Every import happens in this single window. Showing a new screen replaces the contents of the same window.

function getImportModalParts() {
  const overlay = document.getElementById('modalOverlay');
  return {
    overlay: overlay,
    box: overlay.querySelector('.modal-box'),
    title: document.getElementById('modalMessage'),
    details: document.getElementById('modalDetails'),
    buttons: document.getElementById('modalButtons')
  };
}

function closeImportScreen() {
  const p = getImportModalParts();
  p.overlay.classList.add('hidden');
  p.title.classList.remove('modal-title');
  p.box.classList.remove('modal-wide');
  p.details.classList.add('hidden');
  p.details.innerHTML = '';
  p.buttons.innerHTML = '';
}

// spec: { title, blocks: [...], buttons: [{ label, value, className }] }
// block types: { type: 'text', text } { type: 'lines', heading, lines: [text | { text, code }], kind: 'ok' | 'warn' | 'error' }
//              { type: 'choice', name, title, options: [{ value, label }], value }
// Resolves with { value, choices } when a button is pressed. With no buttons it just shows the screen.
function showImportScreen(spec) {
  const p = getImportModalParts();
  p.title.textContent = spec.title || '';
  p.title.classList.add('modal-title');
  p.box.classList.add('modal-wide');
  p.details.classList.remove('hidden');
  p.details.innerHTML = '';
  p.buttons.innerHTML = '';

  const radioGroups = [];
  (spec.blocks || []).forEach((block) => {
    const wrap = document.createElement('div');
    wrap.className = 'report-block';
    if (block.type === 'text') {
      const para = document.createElement('p');
      para.className = 'report-text';
      para.textContent = block.text;
      wrap.appendChild(para);
    } else if (block.type === 'lines') {
      if (block.heading) {
        const h = document.createElement('div');
        h.className = 'report-heading report-' + (block.kind || 'ok');
        h.textContent = block.heading;
        wrap.appendChild(h);
      }
      const ul = document.createElement('ul');
      ul.className = 'report-lines';
      block.lines.forEach((line) => {
        const li = document.createElement('li');
        const text = typeof line === 'string' ? line : line.text;
        if (typeof line !== 'string' && line.code) li.className = 'report-code';
        li.textContent = text;
        ul.appendChild(li);
      });
      wrap.appendChild(ul);
    } else if (block.type === 'choice') {
      const title = document.createElement('div');
      title.className = 'report-heading report-warn';
      title.textContent = block.title;
      wrap.appendChild(title);
      if (block.lines && block.lines.length) {
        const ul = document.createElement('ul');
        ul.className = 'report-lines';
        block.lines.forEach((line) => {
          const li = document.createElement('li');
          li.textContent = line;
          ul.appendChild(li);
        });
        wrap.appendChild(ul);
      }
      block.options.forEach((option) => {
        const label = document.createElement('label');
        label.className = 'report-radio';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'import-choice-' + block.name;
        input.value = option.value;
        input.checked = option.value === block.value;
        label.appendChild(input);
        label.appendChild(document.createTextNode(' ' + option.label));
        wrap.appendChild(label);
      });
      radioGroups.push(block.name);
    }
    p.details.appendChild(wrap);
  });

  p.overlay.classList.remove('hidden');
  p.details.scrollTop = 0;

  return new Promise((resolve) => {
    (spec.buttons || []).forEach((buttonInfo) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = buttonInfo.label;
      btn.className = buttonInfo.className || 'btn-secondary';
      btn.addEventListener('click', () => {
        const choices = {};
        radioGroups.forEach((name) => {
          const checked = p.details.querySelector('input[name="import-choice-' + name + '"]:checked');
          choices[name] = checked ? checked.value : '';
        });
        resolve({ value: buttonInfo.value, choices: choices });
      });
      p.buttons.appendChild(btn);
    });
  });
}

function showImportBusy(text) {
  showImportScreen({ title: text, blocks: [], buttons: [] });
}

function limitedLines(lines, limit) {
  if (lines.length <= limit) return lines;
  return lines.slice(0, limit).concat(['... and ' + (lines.length - limit) + ' more']);
}

function nameLines(names, oneLine, manyLine) {
  // oneLine(name) makes the line for a single item; manyLine(count) the single line used when there are many.
  if (names.length === 0) return [];
  if (names.length <= REPORT_LIST_LIMIT) return names.map(oneLine);
  return [manyLine(names.length)];
}

function problemBlocks(problems) {
  return problems.map((pr) => ({
    type: 'lines',
    heading: 'Could not import "' + pr.file + '"',
    kind: 'error',
    lines: ['What failed: ' + pr.message].concat(pr.details || []).concat(['Nothing from this file was imported.'])
  }));
}

function buildResultSpec(result, problems, plan) {
  const lines = [];
  nameLines(result.creaturesAdded, (n) => n + ' stat block imported', (c) => c + ' stat blocks imported').forEach((l) => lines.push(l));
  nameLines(result.creaturesUpdated, (n) => n + ' stat block updated (it was already imported)', (c) => c + ' stat blocks updated (they were already imported)').forEach((l) => lines.push(l));
  nameLines(result.spellsAdded, (n) => n + ' spell imported', (c) => c + ' spells imported').forEach((l) => lines.push(l));
  nameLines(result.spellsUpdated, (n) => n + ' spell updated (it was already imported)', (c) => c + ' spells updated (they were already imported)').forEach((l) => lines.push(l));
  nameLines(result.encountersAdded, (n) => '"' + n + '" saved encounter imported', (c) => c + ' saved encounters imported').forEach((l) => lines.push(l));
  nameLines(result.embeddedAdded, (n) => n + ' stat block created from a saved encounter', (c) => c + ' stat blocks created from saved encounters').forEach((l) => lines.push(l));
  nameLines(result.reconnected, (n) => n + ' has its stat block again', (c) => c + ' combatants have their stat block again').forEach((l) => lines.push(l));
  if (result.notesAdded > 0) lines.push(plural(result.notesAdded, 'combatant note', 'combatant notes') + ' imported');
  nameLines(result.players, (n) => n + ': AC and max HP remembered', (c) => c + ' players: AC and max HP remembered').forEach((l) => lines.push(l));

  const notes = [];
  if (result.creaturesSkipped > 0) notes.push(plural(result.creaturesSkipped, 'stat block', 'stat blocks') + ' skipped (already on the site)');
  if (result.spellsSkipped > 0) notes.push(plural(result.spellsSkipped, 'spell', 'spells') + ' skipped (the name already exists on the site)');
  if (result.encountersSkipped.length > 0) notes.push(plural(result.encountersSkipped.length, 'saved encounter', 'saved encounters') + ' skipped (the name already exists)');
  if (result.encountersEmpty.length > 0) notes.push(plural(result.encountersEmpty.length, 'saved encounter', 'saved encounters') + ' skipped (no usable combatants): ' + limitedLines(result.encountersEmpty, 3).join(', '));
  if (result.countersConverted > 0) notes.push(plural(result.countersConverted, 'counter', 'counters') + ' from the notes converted to checkboxes');
  if (plan.ignoredKeys > 0) notes.push('Ignored ' + plural(plan.ignoredKeys, 'entry', 'entries') + ' this site does not use (such as Improved Initiative settings and key bindings)');

  const blocks = [];
  if (lines.length === 0 && problems.length === 0 && result.warnings.length === 0) {
    lines.push('Nothing new was imported.');
  }
  if (lines.length > 0) blocks.push({ type: 'lines', heading: problems.length > 0 ? 'Imported' : '', kind: 'ok', lines: lines });
  if (notes.length > 0) blocks.push({ type: 'lines', heading: 'Notes', kind: 'warn', lines: notes });

  const attention = [];
  result.warnings.forEach((w) => attention.push(w));
  if (result.countersUnmatched.length > 0) {
    attention.push(
      plural(result.countersUnmatched.length, 'counter note could not be matched with certainty and was left unticked', 'counter notes could not be matched with certainty and were left unticked') + ':'
    );
    limitedLines(result.countersUnmatched, REPORT_DETAIL_LIMIT).forEach((l) => attention.push('   ' + l));
  }
  if (result.stillWithoutStatBlock.length > 0) {
    attention.push(plural(result.stillWithoutStatBlock.length, 'combatant still has', 'combatants still have') + ' no stat block:');
    limitedLines(result.stillWithoutStatBlock, REPORT_DETAIL_LIMIT).forEach((l) => attention.push('   ' + l));
  }
  if (plan.skipped.length > 0) {
    attention.push(plural(plan.skipped.length, 'entry was', 'entries were') + ' left out because ' + (plan.skipped.length === 1 ? 'it' : 'they') + ' could not be read:');
    limitedLines(plan.skipped, REPORT_DETAIL_LIMIT).forEach((l) => attention.push('   ' + l));
  }
  if (attention.length > 0) blocks.push({ type: 'lines', heading: 'Needs attention', kind: 'error', lines: attention });

  problemBlocks(problems).forEach((b) => blocks.push(b));

  const title = problems.length > 0 || attention.length > 0 ? 'Import finished with problems' : 'Import complete';
  return { title: title, blocks: blocks, buttons: [{ label: 'OK', value: 'ok', className: 'btn-primary' }] };
}

function buildFailureSpec(problems, extraText) {
  const blocks = [];
  if (extraText) blocks.push({ type: 'text', text: extraText });
  problemBlocks(problems).forEach((b) => blocks.push(b));
  return { title: 'Import failed', blocks: blocks, buttons: [{ label: 'OK', value: 'ok', className: 'btn-primary' }] };
}

function buildPreviewSpec(plan, conflicts, problems) {
  const found = [];
  if (plan.creatures.size > 0) found.push(plural(plan.creatures.size, 'stat block', 'stat blocks'));
  if (plan.spells.size > 0) found.push(plural(plan.spells.size, 'spell', 'spells'));
  if (plan.encounters.length > 0) found.push(plural(plan.encounters.length, 'saved encounter', 'saved encounters'));
  if (plan.characters.length > 0) found.push(plural(plan.characters.length, 'player character', 'player characters'));

  const blocks = [{ type: 'text', text: 'Found: ' + found.join(', ') + '. Choose what to do about the items below, then press Import.' }];
  if (conflicts.creatures.length > 0) {
    blocks.push({
      type: 'choice',
      name: 'creatures',
      title: plural(conflicts.creatures.length, 'stat block already exists', 'stat blocks already exist') + ' on the site (same name, and the same source or the same stats)',
      lines: conflicts.creatures.length <= REPORT_LIST_LIMIT ? conflicts.creatures : [],
      options: [
        { value: 'skip', label: 'Skip them' },
        { value: 'add', label: 'Add them anyway, as separate entries in Imported' }
      ],
      value: 'skip'
    });
  }
  if (conflicts.spells.length > 0) {
    blocks.push({
      type: 'choice',
      name: 'spells',
      title: plural(conflicts.spells.length, 'spell already exists', 'spells already exist') + ' on the site under the same name',
      lines: conflicts.spells.length <= REPORT_LIST_LIMIT ? conflicts.spells : [],
      options: [
        { value: 'skip', label: 'Skip them' },
        { value: 'add', label: 'Add them anyway, as separate entries in Imported' }
      ],
      value: 'skip'
    });
  }
  if (conflicts.encounters.length > 0) {
    blocks.push({
      type: 'choice',
      name: 'encounters',
      title: plural(conflicts.encounters.length, 'saved encounter has', 'saved encounters have') + ' the same name as one you already have',
      lines: conflicts.encounters.length <= REPORT_LIST_LIMIT ? conflicts.encounters : [],
      options: [
        { value: 'skip', label: 'Skip the new ones' },
        { value: 'replace', label: 'Replace the existing ones' },
        { value: 'both', label: 'Keep both (the new one gets a number)' }
      ],
      value: 'skip'
    });
  }
  problemBlocks(problems).forEach((b) => blocks.push(b));
  return {
    title: 'Review before importing',
    blocks: blocks,
    buttons: [
      { label: 'Import', value: 'import', className: 'btn-primary' },
      { label: 'Cancel', value: 'cancel', className: 'btn-secondary' }
    ]
  };
}

// ---- THE IMPORT, FROM THE FILES TO THE RESULT ----

async function runImport(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;
  if (importInProgress) {
    showToast('An import is already in progress');
    return;
  }
  importInProgress = true;
  try {
    showImportBusy('Reading ' + plural(files.length, 'file', 'files') + '...');
    // Let the window appear before the (possibly long) reading starts.
    await new Promise((resolve) => setTimeout(resolve, 30));

    const payloads = [];
    const problems = [];
    for (const file of files) {
      try {
        payloads.push(parseImportFile(file.name, await readFileAsText(file)));
      } catch (err) {
        problems.push(problemFromError(file.name, err));
      }
    }

    const backups = payloads.filter((p) => p.backup);
    if (backups.length > 0) {
      await runBackupRestore(backups, payloads, problems);
      return;
    }

    const plan = combinePayloads(payloads);
    const importable = plan.creatures.size + plan.spells.size + plan.characters.length + plan.encounters.length;
    if (importable === 0) {
      if (problems.length === 0) {
        const lines = ['The files were readable but contained nothing that can be imported.'].concat(limitedLines(plan.skipped, REPORT_DETAIL_LIMIT));
        problems.push({ file: files.map((f) => f.name).join(', '), message: 'Nothing to import.', details: lines });
      }
      await showImportScreen(buildFailureSpec(problems));
      closeImportScreen();
      return;
    }

    let decisions = { creatures: 'skip', spells: 'skip', encounters: 'skip' };
    const conflicts = analyseConflicts(plan);
    if (conflicts.any) {
      const answer = await showImportScreen(buildPreviewSpec(plan, conflicts, problems));
      if (answer.value !== 'import') {
        closeImportScreen();
        return;
      }
      decisions = Object.assign(decisions, answer.choices);
    }

    showImportBusy('Importing...');
    await new Promise((resolve) => setTimeout(resolve, 30));
    let result;
    try {
      result = await applyImportPlan(plan, decisions);
    } catch (err) {
      const problem = problemFromError(files.map((f) => f.name).join(', '), err);
      await showImportScreen(buildFailureSpec(problems.concat([problem])));
      closeImportScreen();
      return;
    }
    await showImportScreen(buildResultSpec(result, problems, plan));
    closeImportScreen();
  } catch (err) {
    console.error(err);
    try {
      await showImportScreen(buildFailureSpec([problemFromError('(import)', err)]));
    } finally {
      closeImportScreen();
    }
  } finally {
    importInProgress = false;
  }
}

async function runBackupRestore(backups, payloads, problems) {
  const backup = backups[0];
  const marker = backup.backup[BACKUP_MARKER_KEY];
  const version = marker && typeof marker === 'object' ? toNumber(marker.Version, 1) : 1;
  const extra = [];
  if (backups.length > 1) extra.push('Only one backup can be restored at a time, so "' + backups[0].file + '" is the one that will be used. Import the other backup separately.');
  const others = payloads.filter((p) => !p.backup);
  if (others.length > 0) extra.push(plural(others.length, 'other file was', 'other files were') + ' not imported, because restoring a backup replaces everything. Import them separately afterwards.');

  if (version > BACKUP_VERSION) {
    problems.push({
      file: backup.file,
      message: 'This backup was made by a newer version of the DM Screen.',
      details: ['The backup has version ' + version + ', but this page only understands versions up to ' + BACKUP_VERSION + '.', 'Update the website files first, then try again.']
    });
    await showImportScreen(buildFailureSpec(problems));
    closeImportScreen();
    return;
  }

  const info = describeBackup(backup.backup);
  const exported = marker && marker.ExportedAt ? ' made on ' + String(marker.ExportedAt).slice(0, 10) : '';
  const contents = [
    plural(info.combatants, 'combatant', 'combatants') + ' in the turn order',
    plural(info.encounters, 'saved encounter', 'saved encounters'),
    plural(info.creatures, 'imported stat block', 'imported stat blocks'),
    plural(info.spells, 'imported spell', 'imported spells'),
    plural(info.players, 'remembered player', 'remembered players'),
    plural(info.timers, 'timer', 'timers')
  ];
  if (info.hasNotes) contents.push('session notes (' + plural(info.noteWords, 'word', 'words') + ')');
  contents.push('the round counter, the time and the date');
  if (!info.hasNotes) extra.push('This backup has no session notes in it, so your current session notes are kept.');
  const warnBlocks = [{ type: 'lines', heading: 'Warning', kind: 'error', lines: ['This replaces EVERYTHING this site has saved in the browser (turn order, saved encounters, imported stat blocks and spells, time and date, timers, remembered players' + (info.hasNotes ? ', session notes' : '') + ') with the contents of the backup. This cannot be undone.'] }];
  if (extra.length > 0) warnBlocks.push({ type: 'lines', heading: 'Notes', kind: 'warn', lines: extra });
  const answer = await showImportScreen({
    title: 'Restore this backup?',
    blocks: [{ type: 'text', text: '"' + backup.file + '" is a DM Screen backup' + exported + '. It contains:' }, { type: 'lines', heading: '', kind: 'ok', lines: contents }].concat(warnBlocks).concat(problemBlocks(problems)),
    buttons: [
      { label: 'Replace everything', value: 'restore', className: 'btn-danger' },
      { label: 'Cancel', value: 'cancel', className: 'btn-secondary' }
    ]
  });
  if (answer.value !== 'restore') {
    closeImportScreen();
    return;
  }

  showImportBusy('Restoring the backup...');
  await new Promise((resolve) => setTimeout(resolve, 30));
  try {
    await restoreBackup(backup.backup);
  } catch (err) {
    await showImportScreen(buildFailureSpec(problems.concat([problemFromError(backup.file, err)])));
    closeImportScreen();
    return;
  }
  await showImportScreen({
    title: 'Backup restored',
    blocks: [{ type: 'lines', heading: '', kind: 'ok', lines: contents.map((c) => c + ' restored') }, { type: 'text', text: 'The page will now reload to show the restored data.' }],
    buttons: [{ label: 'OK', value: 'ok', className: 'btn-primary' }]
  });
  window.location.reload();
}

// ---- EXPORT ----

function downloadTextFile(filename, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function exportBackup() {
  if (importInProgress) {
    showToast('Wait for the import to finish first');
    return;
  }
  try {
    save(); // make sure what is on screen is what is stored
    if (!saveSessionNotes()) throw new Error('the session notes could not be saved');
    const out = {};
    out[BACKUP_MARKER_KEY] = { Version: BACKUP_VERSION, App: 'DM Screen', ExportedAt: new Date().toISOString() };

    const localKeys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.indexOf(LOCAL_STORAGE_PREFIX) === 0) localKeys.push(key);
    }
    localKeys.sort().forEach((key) => {
      const raw = localStorage.getItem(key);
      try {
        out[key] = JSON.parse(raw);
      } catch (err) {
        out[key] = raw;
      }
    });

    let rows;
    try {
      rows = await idbReadAll();
    } catch (err) {
      rows = [];
      importedCreatures.forEach((value, id) => rows.push({ key: 'Creatures.' + id, value: value }));
      importedSpells.forEach((value, id) => rows.push({ key: 'Spells.' + id, value: value }));
    }
    rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).forEach((row) => {
      out[row.key] = row.value;
    });

    const text = '{\n' + Object.keys(out).map((key) => JSON.stringify(key) + ': ' + JSON.stringify(out[key])).join(',\n') + '\n}\n';
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const filename = 'dm-screen-backup-' + now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + '.json';
    downloadTextFile(filename, text);
    const missing = findCombatantsWithoutStatBlock(allCombatantLists(savedEncounters)).length;
    showToast(
      'Backup downloaded: ' + filename + (missing > 0 ? ' (' + plural(missing, 'combatant in it has', 'combatants in it have') + ' lost their stat block)' : ''),
      missing > 0 ? 8000 : 4000
    );
  } catch (err) {
    showToast('Could not create the backup: ' + (err && err.message ? err.message : err), 6000);
  }
}

// ---- IMPORT / EXPORT: BUTTONS AND DRAG AND DROP ----

function setupImportExport() {
  const importBtn = document.getElementById('importBtn');
  const exportBtn = document.getElementById('exportBtn');
  const fileInput = document.getElementById('importFileInput');
  if (exportBtn) exportBtn.addEventListener('click', exportBackup);
  if (importBtn && fileInput) {
    importBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const files = Array.from(fileInput.files || []);
      fileInput.value = '';
      runImport(files);
    });
  }

  // Drag and drop: dropping files anywhere on the page imports them.
  const overlay = document.getElementById('dropOverlay');
  let dragDepth = 0;
  const hasFiles = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') !== -1);
  const hide = () => {
    dragDepth = 0;
    if (overlay) overlay.classList.add('hidden');
  };
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth += 1;
    if (overlay) overlay.classList.remove('hidden');
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) hide();
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    hide();
    runImport(Array.from(e.dataTransfer.files || []));
  });

  // Delete buttons inside the two "Imported" dropdowns.
  document.addEventListener('click', (e) => {
    const btn = e.target.closest ? e.target.closest('[data-imported-action]') : null;
    if (!btn) return;
    e.preventDefault();
    const action = btn.dataset.importedAction;
    if (action === 'delete-monster') deleteImportedItems('monster', btn.dataset.importedId);
    else if (action === 'delete-spell') deleteImportedItems('spell', btn.dataset.importedId);
    else if (action === 'delete-all-monsters') deleteImportedItems('monster', null);
    else if (action === 'delete-all-spells') deleteImportedItems('spell', null);
  });
}


// ====================================================================
// TIMERS ON THE IN-WORLD CLOCK
// ====================================================================
// Small timers in the top bar (a torch, a spell, a rest). Each one stores the in-world moment it ends, so
// every change of the clock or the date moves all of them, forward or back. save() calls syncTimers, and
// every change of the clock or the date ends with save().

const TIMERS_KEY = 'dmScreenTimers';
const TIMER_RED_PART = 0.2; // the bar turns red when this part of the time (or less) is left

let timers = []; // list of { id, name, source, start, end }, start and end in in-world minutes (see getClockMoment)
let timersReady = false;
let timersMoment = null; // the in-world moment the timers were last drawn for
const timerAlertShownAt = new Map(); // timer id -> when its pop-up appeared (real time), so a redraw doesn't start the fading over
let editedTimerId = null; // the timer that is open in the small window, or null for a new one

// The current in-world date and time as one number of minutes, counted from a fixed day.
function getClockMoment() {
  const year = dateState.year - (dateState.month <= 2 ? 1 : 0);
  const monthFromMarch = (dateState.month + 9) % 12;
  const days =
    365 * year + Math.floor(year / 4) - Math.floor(year / 100) + Math.floor(year / 400) +
    Math.floor((153 * monthFromMarch + 2) / 5) + dateState.day;
  const startMinutes = parseTimeToMinutes(timeState.startTime);
  const minutes = (startMinutes === null ? 0 : startMinutes) + timeState.durHours * 60 + timeState.durMinutes;
  return days * 1440 + (((minutes % 1440) + 1440) % 1440);
}

// 50 = "50m", 110 = "1h 50m", 480 = "8h", 3000 = "2d 2h"
function formatTimerLength(totalMinutes) {
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts = [];
  if (days > 0) parts.push(days + 'd');
  if (hours > 0) parts.push(hours + 'h');
  if (minutes > 0) parts.push(minutes + 'm');
  return parts.slice(0, 2).join(' ') || '0m';
}

function loadTimers() {
  try {
    const data = JSON.parse(localStorage.getItem(TIMERS_KEY));
    const list = data && Array.isArray(data.timers) ? data.timers : [];
    timers = list
      .filter((t) => t && Number.isFinite(t.start) && Number.isFinite(t.end) && t.end > t.start)
      .map((t) => ({ id: String(t.id), name: String(t.name || 'Timer'), source: String(t.source || ''), start: t.start, end: t.end }));
  } catch (err) {
    console.warn('Could not load the timers:', err);
  }
}

function saveTimers() {
  if (suspendSaving) return;
  try {
    localStorage.setItem(TIMERS_KEY, JSON.stringify({ timers }));
  } catch (err) {
    showToast('The timers could not be saved: ' + (err && err.message ? err.message : err), 6000);
  }
}

// Called by save(): redraws the timers, but only when the in-world clock or date has changed.
function syncTimers() {
  if (!timersReady || getClockMoment() === timersMoment) return;
  renderTimers();
}

function changeTimers(newTimers) {
  timers = newTimers;
  saveTimers();
  renderTimers();
}

function removeTimer(id) {
  changeTimers(timers.filter((t) => t.id !== id));
}

// "Again" in the pop-up: the same timer, started over from the current in-world time.
function restartTimer(id) {
  const now = getClockMoment();
  changeTimers(timers.map((t) => (t.id === id ? Object.assign({}, t, { start: now, end: now + (t.end - t.start) }) : t)));
}

function renderTimers() {
  const list = document.getElementById('timerList');
  const addBtn = document.getElementById('timerAddBtn');
  if (!list || !addBtn) return;
  const now = getClockMoment();
  timersMoment = now;
  timers.sort((a, b) => a.end - b.end);

  // A timer that has ended is only shown in its pop-up.
  const running = timers.filter((t) => t.end > now);
  addBtn.classList.toggle('has-timers', running.length > 0);
  list.classList.toggle('two-columns', running.length > 3);
  list.innerHTML = running
    .map((t) => {
      const left = t.end - now;
      const partLeft = Math.min(1, Math.max(0, left / (t.end - t.start)));
      const state = partLeft <= TIMER_RED_PART ? ' ending' : '';
      const title = t.name + (t.source ? ' (' + t.source + ')' : '') + ': ' + formatTimerLength(left) + ' left, ends ' + formatMinutesToTimeString(t.end);
      return (
        '<button type="button" class="timer-chip' + state + '" data-timer-id="' + escapeHtml(t.id) + '" title="' + escapeHtml(title) + '">' +
        '<span class="timer-name">' + escapeHtml(t.name) + (t.source ? ' <span class="timer-source">' + escapeHtml(t.source) + '</span>' : '') + '</span>' +
        '<span class="timer-left">' + formatTimerLength(left) + '</span>' +
        '<span class="timer-bar"><span style="width:' + Math.round((1 - partLeft) * 100) + '%"></span></span></button>'
      );
    })
    .join('');

  renderTimerAlerts(now);
}

// One small pop-up for each timer that has ended. It fades away and closes itself (see timer-alert-fade in
// styles.css for how long that takes), and then the timer is removed.
function renderTimerAlerts(now) {
  const box = document.getElementById('timerAlerts');
  if (!box) return;
  const ended = timers.filter((t) => t.end <= now);
  Array.from(timerAlertShownAt.keys()).forEach((id) => {
    if (!ended.some((t) => t.id === id)) timerAlertShownAt.delete(id);
  });
  ended.forEach((t) => {
    if (!timerAlertShownAt.has(t.id)) timerAlertShownAt.set(t.id, Date.now());
  });
  box.innerHTML =
    (ended.length > 1 ? '<button type="button" class="btn-secondary timer-alert-clear" data-timer-action="close-all">&times; Close all</button>' : '') +
    ended
      .map((t) =>
        '<div class="timer-alert" data-timer-id="' + escapeHtml(t.id) + '" style="animation-delay:-' + Math.max(0, Date.now() - timerAlertShownAt.get(t.id)) + 'ms">' +
        '<div class="timer-alert-text"><strong>' + escapeHtml(t.name) + '</strong> ended' +
        '<span class="timer-alert-info">' + (t.source ? escapeHtml(t.source) + ' &middot; ' : '') + formatTimerLength(t.end - t.start) + ' &middot; ' + formatMinutesToTimeString(t.end) + '</span></div>' +
        '<button type="button" class="btn-secondary" data-timer-action="again">Again</button>' +
        '<button type="button" class="timer-alert-close" data-timer-action="close" aria-label="Close">&times;</button></div>'
      )
      .join('');
}

// Names offered in the "Who" field: the players in the turn order and the remembered players.
function getTimerSourceNames() {
  const names = new Map();
  combatants.filter((c) => !c.statBlockId).forEach((c) => names.set(String(c.name).trim().toLowerCase(), String(c.name).trim()));
  Object.keys(playerProfiles).forEach((key) => {
    if (!names.has(key)) names.set(key, key.replace(/(^|[\s-])\S/g, (letter) => letter.toUpperCase()));
  });
  return Array.from(names.values()).filter(Boolean).sort((a, b) => a.localeCompare(b));
}

function setTimerFormLength(minutes) {
  document.getElementById('timerHoursInput').value = Math.floor(minutes / 60);
  document.getElementById('timerMinutesInput').value = minutes % 60;
}

function getTimerFormLength() {
  const read = (id) => Math.max(0, parseInt(document.getElementById(id).value, 10) || 0);
  return read('timerHoursInput') * 60 + read('timerMinutesInput');
}

function openTimerForm(id) {
  const timer = timers.find((t) => t.id === id) || null;
  editedTimerId = timer ? timer.id : null;
  document.getElementById('timerNameInput').value = timer ? timer.name : '';
  document.getElementById('timerSourceInput').value = timer ? timer.source : '';
  setTimerFormLength(timer ? Math.max(0, timer.end - getClockMoment()) : 60);
  document.getElementById('timerLengthLabel').textContent = timer ? 'Time left' : 'How long';
  document.getElementById('timerSaveBtn').textContent = timer ? 'Save' : 'Start';
  document.getElementById('timerDeleteBtn').classList.toggle('hidden', !timer);
  document.getElementById('timerSourceNames').innerHTML = getTimerSourceNames().map((name) => '<option value="' + escapeHtml(name) + '"></option>').join('');
  document.getElementById('timerForm').classList.remove('hidden');
  document.getElementById('timerNameInput').focus();
}

function closeTimerForm() {
  document.getElementById('timerForm').classList.add('hidden');
  editedTimerId = null;
}

function submitTimerForm() {
  const length = getTimerFormLength();
  if (length <= 0) {
    showToast('Enter how long the timer is');
    return;
  }
  const now = getClockMoment();
  const name = document.getElementById('timerNameInput').value.trim() || 'Timer';
  const source = document.getElementById('timerSourceInput').value.trim();
  const edited = timers.find((t) => t.id === editedTimerId);
  if (edited) {
    const changed = Object.assign({}, edited, { name: name, source: source });
    if (length !== Math.max(0, edited.end - now)) {
      // A longer time than the timer ever had (or an ended timer) starts a new, empty bar.
      if (edited.end <= now || length > edited.end - edited.start) changed.start = now;
      changed.end = now + length;
    }
    changeTimers(timers.map((t) => (t.id === edited.id ? changed : t)));
  } else {
    changeTimers(timers.concat([{ id: 't-' + Date.now() + '-' + Math.floor(Math.random() * 100000), name: name, source: source, start: now, end: now + length }]));
  }
  closeTimerForm();
}

function setupTimers() {
  const area = document.getElementById('timerArea');
  const form = document.getElementById('timerForm');
  const list = document.getElementById('timerList');
  if (!area || !form || !list) return;
  loadTimers();
  timersReady = true;
  renderTimers();

  document.getElementById('timerAddBtn').addEventListener('click', () => {
    if (form.classList.contains('hidden') || editedTimerId !== null) openTimerForm(null);
    else closeTimerForm();
  });
  list.addEventListener('click', (e) => {
    const chip = e.target.closest('.timer-chip');
    if (chip) openTimerForm(chip.dataset.timerId);
  });
  // With more timers than fit, the wheel scrolls the timers and not the panes below.
  list.addEventListener('wheel', (e) => {
    if (list.scrollHeight > list.clientHeight) e.stopPropagation();
  }, { passive: true });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitTimerForm();
  });
  form.addEventListener('click', (e) => {
    const preset = e.target.closest('[data-timer-minutes]');
    if (!preset) return;
    setTimerFormLength(parseInt(preset.dataset.timerMinutes, 10));
  });
  document.getElementById('timerDeleteBtn').addEventListener('click', () => {
    removeTimer(editedTimerId);
    closeTimerForm();
  });
  document.getElementById('timerCancelBtn').addEventListener('click', closeTimerForm);
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeTimerForm();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!form.classList.contains('hidden') && !area.contains(e.target)) closeTimerForm();
  });

  document.getElementById('timerAlerts').addEventListener('animationend', (e) => {
    if (e.target.classList.contains('timer-alert')) removeTimer(e.target.dataset.timerId);
  });
  document.getElementById('timerAlerts').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-timer-action]');
    if (!btn) return;
    if (btn.dataset.timerAction === 'close-all') {
      const now = getClockMoment();
      changeTimers(timers.filter((t) => t.end > now));
      return;
    }
    const id = btn.closest('.timer-alert').dataset.timerId;
    if (btn.dataset.timerAction === 'again') restartTimer(id);
    else removeTimer(id);
  });
}

// ====================================================================
// SESSION NOTES
// ====================================================================
// One running text box below Reference Information. It saves itself shortly after typing stops. The key
// starts with "dmScreen", so Export puts it in the backup and Import brings it back.

const SESSION_NOTES_KEY = 'dmScreenSessionNotes';

let sessionNotesTimeout = null;
let sessionNotesReady = false;

// Returns false if the browser could not store the notes.
function saveSessionNotes() {
  clearTimeout(sessionNotesTimeout);
  sessionNotesTimeout = null;
  if (suspendSaving || !sessionNotesReady) return true;
  try {
    localStorage.setItem(SESSION_NOTES_KEY, JSON.stringify({ text: document.getElementById('sessionNotesInput').value }));
    return true;
  } catch (err) {
    showToast('The session notes could not be saved: ' + (err && err.message ? err.message : err), 6000);
    return false;
  }
}

function countWords(text) {
  return (String(text || '').match(/\S+/g) || []).length;
}

function setupSessionNotes() {
  const box = document.getElementById('sessionNotes');
  const input = document.getElementById('sessionNotesInput');
  if (!box || !input) return;

  try {
    const data = JSON.parse(localStorage.getItem(SESSION_NOTES_KEY));
    if (data && typeof data.text === 'string') input.value = data.text;
  } catch (err) {
    console.warn('Could not load the session notes:', err);
  }
  sessionNotesReady = true;

  // The box is as tall as its text: an invisible copy of the text behind the field sets the height (see styles.css).
  const fitHeight = () => {
    box.dataset.text = input.value + ' ';
  };
  fitHeight();

  input.addEventListener('input', () => {
    fitHeight();
    clearTimeout(sessionNotesTimeout);
    sessionNotesTimeout = setTimeout(saveSessionNotes, 400);
  });
  input.addEventListener('blur', saveSessionNotes);
  window.addEventListener('pagehide', saveSessionNotes);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveSessionNotes();
  });
}

// ---- WIRING EVERYTHING UP ----

document.addEventListener('DOMContentLoaded', () => {
  renderDataDrivenReferenceSections();
  initDropdownSearchBars();
  enrichStatBlocks(document.querySelector('.lookup-panel'));

  // The header is pinned (position: sticky) to the top of the viewport;
  // its height varies with screen width and with its own content (it
  // grew when the Date fields were added), so it's measured here and
  // exposed as a CSS variable that the sticky reference columns offset
  // below. A ResizeObserver (rather than only a window resize
  // listener) catches every reason that height could change —
  // including web fonts finishing their async load after first paint,
  // which could otherwise leave the reference pane's sticky header
  // pinned a few pixels too high and peeking above the app header.
  const headerEl = document.querySelector('.app-header');
  const syncHeaderHeight = () => {
    if (!headerEl) return;
    setLayoutHeight('--header-h', headerEl.offsetHeight, '.columns-wrap, .lookup-header-mask, .lookup-sticky-top');
  };
  syncHeaderHeight();
  if (headerEl && typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(syncHeaderHeight).observe(headerEl);
  } else {
    window.addEventListener('resize', syncHeaderHeight);
  }
  window.addEventListener('resize', syncHeaderHeight);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(syncHeaderHeight);
  }

  // The mask that covers the gap above the Reference pane's own
  // sticky header (see .lookup-header-mask) needs its left/width kept
  // in sync with the Reference column's actual on-screen bounds,
  // since position:fixed elements don't automatically track a flex
  // sibling's dynamic width. A ResizeObserver on the lookup panel
  // itself catches width changes from window resizing, the
  // narrow/wide layout breakpoint, and pane maximize/minimize (which
  // is also handled explicitly in togglePaneMaximize for the exact
  // moment its animation completes).
  syncLookupHeaderMask();
  const lookupPanelEl = document.querySelector('.lookup-panel');
  if (lookupPanelEl && typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(syncLookupHeaderMask).observe(lookupPanelEl);
  }
  window.addEventListener('resize', syncLookupHeaderMask);

  load();
  render();
  renderRound();
  renderTimeControls();
  renderDateControls();
  toggleJumpDexVisibility();
  computeJump();
  computeCarryingEncumbrance();
  computeBuyMagicItemSearchBonus();
  computeResearchGoldBonus();
  loadSavedEncounters();
  renderSavedEncounters();
  setupCounterAndEncounterEvents();
  setupWeatherAndTableRollers();
  setupImportExport();
  setupTimers();
  setupSessionNotes();
  loadImportedLibrary();

  // Restore the Reference pane's open/closed dropdowns from this
  // browser session (if any), then start tracking further changes so
  // they're remembered across a page refresh.
  loadReferenceState();

  // One listener for the whole Reference pane (instead of one per dropdown).
  // "toggle" events don't bubble, so this listens in the capture phase.
  // Opening a dropdown fills in a monster's stat block immediately; the
  // slower work (saving which dropdowns are open, updating the scroll
  // button) is postponed until things have settled.
  const referencePanelEl = document.querySelector('.lookup-panel');
  if (referencePanelEl) {
    referencePanelEl.addEventListener(
      'toggle',
      (e) => {
        const el = e.target;
        if (!el || el.tagName !== 'DETAILS') return;
        if (el.open) {
          fillLazyEntry(el);
        }
        scheduleReferenceHousekeeping();
      },
      true
    );

    // Clicking a monster's title fills in its stat block at the moment of the
    // click, before the dropdown opens, so it can never open empty.
    referencePanelEl.addEventListener(
      'click',
      (e) => {
        const summary = e.target && e.target.closest ? e.target.closest('summary') : null;
        const details = summary ? summary.parentElement : null;
        if (details && details.dataset && details.dataset.lazy === '1') fillLazyEntry(details);
      },
      true
    );
  }
  window.addEventListener('pagehide', () => {
    if (referenceHousekeepingTimer !== null) {
      clearTimeout(referenceHousekeepingTimer);
      runReferenceHousekeeping();
    }
  });

  // Reference pane: main search box filters the whole pane live
  const referenceSearchInput = document.getElementById('referenceSearchInput');
  if (referenceSearchInput) {
    runSearchWhileTyping(referenceSearchInput, () => performReferenceSearch(referenceSearchInput.value));
  }

  // Reference pane: Partial word / Whole word dropdown re-runs the
  // current main search whenever it's changed.
  const referenceSearchModeSelect = document.getElementById('referenceSearchMode');
  if (referenceSearchModeSelect) {
    referenceSearchModeSelect.addEventListener('change', () => {
      performReferenceSearch(referenceSearchInput ? referenceSearchInput.value : '');
    });
  }

  // Reference pane: "Back" button, hidden until at least one gloss-ref
  // link has been followed.
  const referenceBackBtn = document.getElementById('referenceBackBtn');
  if (referenceBackBtn) {
    referenceBackBtn.addEventListener('click', goBackReference);
  }
  const referenceForwardBtn = document.getElementById('referenceForwardBtn');
  if (referenceForwardBtn) {
    referenceForwardBtn.addEventListener('click', goForwardReference);
  }

  // Reference pane: pane maximize/minimize buttons (Initiative, Dice,
  // and Reference Information all have one).
  document.querySelectorAll('.pane-maximize-btn').forEach((btn) => {
    btn.addEventListener('click', () => togglePaneMaximize(btn.dataset.column));
  });
  updatePaneMaximizeButtons();

  // Restore the mob attack calculator's inputs from the last session,
  // then recalculate "Automatic hits" so it's visible right away.
  if (savedMobState) {
    document.getElementById('mobAttacksInput').value = savedMobState.attacks || '';
    document.getElementById('mobBonusInput').value = savedMobState.bonus || '';
    document.getElementById('mobACInput').value = savedMobState.ac || '';
    document.getElementById('mobDmgInput').value = savedMobState.dmg || '';
    document.getElementById('mobAdvCheck').checked = !!savedMobState.adv;
    document.getElementById('mobDisCheck').checked = !!savedMobState.dis;
  }
  updateMobAutoResult();

  // Manual "Add a combatant" form
  document.getElementById('addForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nameInput = document.getElementById('nameInput');
    const iniInput = document.getElementById('iniInput');

    const name = nameInput.value.trim();
    const ini = parseFloat(iniInput.value);

    if (!name || isNaN(ini)) return;

    const wasAdded = await addOrReplaceCombatant(name, ini);
    if (wasAdded) {
      nameInput.value = '';
      iniInput.value = '';
      nameInput.focus();
    }
    render();
  });

  // "Parse & add" button for the pasted list
  document.getElementById('parseBtn').addEventListener('click', async () => {
    const textarea = document.getElementById('dumpInput');
    const parsed = parseDump(textarea.value);
    const entries = parsed.entries;
    const skipped = parsed.skipped;

    if (entries.length === 0 && skipped.length === 0) {
      showToast('No valid rolls found in the pasted text');
      return;
    }

    const addedCount = entries.length > 0 ? await processParsedEntries(entries) : 0;

    if (skipped.length > 0) {
      // Some "Initiative: roll" lines were spotted but couldn't be read.
      // Say so, and leave the pasted text in the box so it can be looked at.
      await showModal(
        'These initiative rolls were found in the pasted text but could not be read, so they were not added: ' +
        skipped.join(', ') + '. Please add them manually above. The pasted text has been left in the box.',
        [{ label: 'OK', value: 'ok', className: 'btn-primary' }]
      );
    } else {
      textarea.value = '';
    }

    if (addedCount > 0) {
      showToast(addedCount + (addedCount === 1 ? ' combatant added' : ' combatants added'));
    } else {
      showToast('No combatants were added');
    }
  });

  // "Add Initiative from Campaign" button: reads the recent initiative rolls from the D&D Beyond Game Log
  const ddbImportBtn = document.getElementById('ddbImportBtn');
  if (ddbImportBtn) ddbImportBtn.addEventListener('click', addInitiativeFromCampaign);

  // Clicks inside the turn-order list: remove, tie-arrows, eye toggle, or select a row
  document.getElementById('trackerList').addEventListener('click', (e) => {
    const removeBtn = e.target.closest('.remove-btn');
    if (removeBtn) {
      confirmRemove(removeBtn.dataset.id);
      return;
    }

    const visBtn = e.target.closest('.visibility-btn');
    if (visBtn) {
      toggleVisibility(visBtn.dataset.id);
      return;
    }

    const noteBtn = e.target.closest('.note-btn');
    if (noteBtn) {
      handleNoteButton(noteBtn);
      return;
    }

    const upBtn = e.target.closest('.tie-up');
    if (upBtn) {
      moveTieUp(upBtn.dataset.id);
      return;
    }

    const downBtn = e.target.closest('.tie-down');
    if (downBtn) {
      moveTieDown(downBtn.dataset.id);
      return;
    }

    const hpBtn = e.target.closest('.row-hp-btn');
    if (hpBtn) {
      openDamagePrompt(hpBtn.dataset.id);
      return;
    }

    // Clicking the max HP field of a combatant that has a stat block opens the roll / manual pop-up.
    const maxHpField = e.target.closest('.row-maxhp');
    if (maxHpField) {
      const hpCombatant = combatants.find((c) => c.id === maxHpField.dataset.id);
      if (combatantHasStatBlock(hpCombatant)) {
        e.preventDefault();
        maxHpField.blur();
        openMaxHpPrompt(hpCombatant.id);
      }
      return;
    }

    // Clicking the initiative field of a combatant that has a stat block opens the roll / manual pop-up.
    const iniField = e.target.closest('.row-ini');
    if (iniField) {
      const iniCombatant = combatants.find((c) => c.id === iniField.dataset.id);
      if (combatantHasStatBlock(iniCombatant)) {
        e.preventDefault();
        iniField.blur();
        openInitiativePrompt(iniCombatant.id);
      }
      return;
    }

    if (e.target.tagName === 'INPUT') return; // clicking a field edits it, doesn't select the row
    const row = e.target.closest('.tracker-row');
    if (row) toggleSelect(row.dataset.id);
  });

  // Keeps the note field focused while its own note button is pressed, so the button knows it was open
  document.getElementById('trackerList').addEventListener('mousedown', (e) => {
    if (e.target.closest('.note-btn')) e.preventDefault();
  });

  // Saving edits made to a name or initiative field once you click away
  document.getElementById('trackerList').addEventListener('focusout', (e) => {
    if (e.target.classList.contains('row-name')) commitNameEdit(e.target);
    else if (e.target.classList.contains('row-ini')) commitIniEdit(e.target);
    else if (e.target.classList.contains('row-stat')) commitStatEdit(e.target);
    else if (e.target.classList.contains('row-note')) commitNoteEdit(e.target);
  });

  // Pressing Enter in a name/initiative field also saves it
  document.getElementById('trackerList').addEventListener('keydown', (e) => {
    if (
      e.key === 'Enter' &&
      (e.target.classList.contains('row-name') ||
        e.target.classList.contains('row-ini') ||
        e.target.classList.contains('row-stat') ||
        e.target.classList.contains('row-note'))
    ) {
      e.target.blur();
    }
  });

  // Round +/- buttons and reset-round button
  document.getElementById('roundUp').addEventListener('click', incrementRound);
  document.getElementById('roundDown').addEventListener('click', decrementRound);
  document.getElementById('resetRoundBtn').addEventListener('click', resetRound);
  document.getElementById('nextCombatantBtn').addEventListener('click', selectNextCombatant);
  document.getElementById('nextMonsterBtn').addEventListener('click', selectNextMonster);

  // Date tracker: year/month/day fields (typing directly)
  document.getElementById('dateYearInput').addEventListener('focusout', commitDateYearInput);
  document.getElementById('dateYearInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.target.blur();
  });
  document.getElementById('dateMonthInput').addEventListener('keydown', (e) => {
    e.preventDefault();
  });
  document.getElementById('dateDayInput').addEventListener('focusout', commitDateDayInput);
  document.getElementById('dateDayInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.target.blur();
  });

  // Date tracker: +/- buttons (with rollover into the next/previous month/year)
  document.getElementById('dateYearUp').addEventListener('click', () => {
    adjustDateYear(1);
    renderDateControls();
    save();
  });
  document.getElementById('dateYearDown').addEventListener('click', () => {
    adjustDateYear(-1);
    renderDateControls();
    save();
  });
  document.getElementById('dateMonthUp').addEventListener('click', () => {
    adjustDateMonth(1);
    renderDateControls();
    save();
  });
  document.getElementById('dateMonthDown').addEventListener('click', () => {
    adjustDateMonth(-1);
    renderDateControls();
    save();
  });
  document.getElementById('dateDayUp').addEventListener('click', () => {
    incrementDateDay(1);
    renderDateControls();
    save();
  });
  document.getElementById('dateDayDown').addEventListener('click', () => {
    incrementDateDay(-1);
    renderDateControls();
    save();
  });

  // Time tracker: starting time field
  document.getElementById('startTimeInput').addEventListener('focusout', (e) => commitStartTimeInput(e.target));
  document.getElementById('startTimeInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.target.blur();
  });

  // Time tracker: current time field (typing a time directly recalculates duration)
  document.getElementById('currentTimeInput').addEventListener('focusout', (e) => commitCurrentTimeInput(e.target));
  document.getElementById('currentTimeInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.target.blur();
  });

  // Time tracker: duration fields (typing a number directly)
  document.getElementById('durHoursInput').addEventListener('focusout', commitDurationInputs);
  document.getElementById('durMinutesInput').addEventListener('focusout', commitDurationInputs);
  document.getElementById('durHoursInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.target.blur();
  });
  document.getElementById('durMinutesInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.target.blur();
  });

  // Time tracker: duration +/- buttons (hours by 1, minutes by 10)
  document.getElementById('durHoursUp').addEventListener('click', () => adjustDurationHours(1));
  document.getElementById('durHoursDown').addEventListener('click', () => adjustDurationHours(-1));
  document.getElementById('durMinutesUp').addEventListener('click', () => adjustDurationMinutes(10));
  document.getElementById('durMinutesDown').addEventListener('click', () => adjustDurationMinutes(-10));

  // Time tracker: "Next day" and "Sleep" buttons (each asks for confirmation first)
  document.getElementById('nextDayBtn').addEventListener('click', resetTime);
  document.getElementById('sleepBtn').addEventListener('click', sleepTime);

  // Bottom control bar
  document.getElementById('swapBtn').addEventListener('click', swapSelected);
  document.getElementById('rerollAllBtn').addEventListener('click', rerollAllInitiative);
  ['rerollAdvCheck', 'rerollDisCheck', 'rerollSpreadCheck'].forEach((id) => {
    document.getElementById(id).addEventListener('change', () => handleRerollCheckChange(id));
  });
  document.getElementById('undoBtn').addEventListener('click', undoLast);
  document.getElementById('copyBtn').addEventListener('click', copyList);
  document.getElementById('clearBtn').addEventListener('click', clearAll);

  // Anywhere on the page: clicking a gold rules-term link (e.g.
  // "AC" inside Cover, "Incapacitated" inside Stunned, or "Conditions
  // dropdown" inside a glossary entry) opens every dropdown it's
  // nested inside, then scrolls to and flashes the target. The
  // nearest enclosing <details> the link itself lives in is captured
  // here (not tracked via a "last opened" variable) so the Back
  // button can correctly flash that source section too, even on the
  // very last step of a chain (the first link ever clicked).
  document.addEventListener('click', (e) => {
    const ref = e.target.closest('.gloss-ref');
    if (!ref) return;
    e.preventDefault();
    if (ref.closest('#paneGroup') && isReferencePaneCollapsed()) {
      showReferencePopup(ref.dataset.ref);
      return;
    }
    const sourceDetails = ref.closest('details');
    const place = ref.dataset.focus
      ? { focusId: ref.dataset.focus }
      : ref.dataset.rollTable ? { table: parseInt(ref.dataset.rollTable, 10) } : null;
    openReference(ref.dataset.ref, sourceDetails ? sourceDetails.id : null, place);
  });

  // Clickable text inside stat blocks (dice rolls, spells, conditions).
  document.addEventListener('click', (e) => {
    const el = e.target.closest ? e.target.closest('.stat-click') : null;
    if (!el) return;
    e.preventDefault();
    handleStatClick(el);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target.closest ? e.target.closest('.stat-click') : null;
    if (!el) return;
    e.preventDefault();
    handleStatClick(el);
  });
  window.addEventListener('resize', () => {
    syncCombatSplit();
    syncRollDock();
    trimRollCards();
  });
  const rollCardsObserved = document.getElementById('rollCards');
  if (rollCardsObserved && typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(updateRollStrip).observe(rollCardsObserved);
  }
  const rollClearAllBtn = document.getElementById('rollDockClearAll');
  if (rollClearAllBtn) {
    rollClearAllBtn.addEventListener('click', () => {
      const cardsEl = document.getElementById('rollCards');
      if (cardsEl) cardsEl.innerHTML = '';
      updateRollDock();
    });
  }

  // Reference pane: Reset button
  document.getElementById('resetReferenceBtn').addEventListener('click', resetReferencePane);

  // Dice roller: +/- buttons for the dice count field
  document.getElementById('diceCountUp').addEventListener('click', () => {
    document.getElementById('diceCountInput').value = getDiceCount() + 1;
  });
  document.getElementById('diceCountDown').addEventListener('click', () => {
    document.getElementById('diceCountInput').value = Math.max(1, getDiceCount() - 1);
  });

  // Dice roller: die-type buttons
  document.querySelectorAll('.die-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sides = parseInt(btn.dataset.sides, 10);
      const count = getDiceCount();
      const rolls = rollDice(sides, count);
      renderDiceResult(sides, rolls);
    });
  });

  // Dice roller: typed rolls (Enter or the Roll button)
  document.getElementById('diceTypedForm').addEventListener('submit', (e) => {
    e.preventDefault();
    rollTypedDice();
  });
  document.getElementById('diceTypedInput').addEventListener('input', (e) => {
    e.target.classList.remove('input-error');
    setTypedRollActive(true);
  });
  document.getElementById('diceTypedInput').addEventListener('click', () => setTypedRollActive(true));
  document.querySelectorAll('.dice-count-row, .die-buttons').forEach((el) => {
    ['click', 'input'].forEach((type) => el.addEventListener(type, () => setTypedRollActive(false)));
  });

  // Dice roller and mob attack calculator: "+" in front of 0 and positive modifiers
  setUpSignedField(document.getElementById('modifierInput'));
  setUpSignedField(document.getElementById('mobBonusInput'));

  // Dice roller: clear button
  document.getElementById('diceClearBtn').addEventListener('click', clearDiceRoller);

  // Mob attack calculator: recalculate automatic hits whenever
  // attacks, bonus, or AC change
  document.getElementById('mobAttacksInput').addEventListener('input', updateMobAutoResult);
  document.getElementById('mobBonusInput').addEventListener('input', updateMobAutoResult);
  document.getElementById('mobACInput').addEventListener('input', updateMobAutoResult);
  document.getElementById('mobDmgInput').addEventListener('input', updateMobAutoResult);

  // Mob attack calculator: advantage / disadvantage checkboxes (mutually exclusive)
  document.getElementById('mobAdvCheck').addEventListener('change', () => handleMobAdvDisChange('adv'));
  document.getElementById('mobDisCheck').addEventListener('change', () => handleMobAdvDisChange('dis'));

  // Mob attack calculator: roll button and clear button
  document.getElementById('mobRollBtn').addEventListener('click', rollMobAttacks);
  document.getElementById('mobClearBtn').addEventListener('click', clearMobCalculator);

  // Jump calculator: ability scores and most modifier checkboxes just
  // trigger a recalculation.
  ['jumpEdition', 'jumpStr', 'jumpDex', 'jumpTiger', 'jumpChampion', 'jumpMonk', 'jumpSpell', 'jumpFeat', 'jumpBoots']
    .forEach((id) => {
      document.getElementById(id).addEventListener('input', computeJump);
      document.getElementById(id).addEventListener('change', computeJump);
    });

  // Jump calculator: Second-Story Work also shows/hides the Dexterity field
  document.getElementById('jumpRogue').addEventListener('change', () => {
    toggleJumpDexVisibility();
    computeJump();
  });

  // Jump calculator: height fields sync with each other (feet/inches <-> cm)
  document.getElementById('jumpFeet').addEventListener('input', syncHeightFromFeetInches);
  document.getElementById('jumpInches').addEventListener('input', syncHeightFromFeetInches);
  document.getElementById('jumpCm').addEventListener('input', syncHeightFromCm);

  // Carrying & Encumbrance calculator: Strength score and Size both
  // recalculate every result live, with no separate "calculate" button.
  document.getElementById('carryStr').addEventListener('input', computeCarryingEncumbrance);
  document.getElementById('carrySize').addEventListener('change', computeCarryingEncumbrance);

  // Downtime — Buy a Magic Item: the search bonus recalculates live as
  // money/time change; rolling the actual check is a button (it uses
  // real dice), same split as every other calculator on this page.
  document.getElementById('buyItemMoneySpent').addEventListener('input', computeBuyMagicItemSearchBonus);
  document.getElementById('buyItemTimeSpent').addEventListener('input', computeBuyMagicItemSearchBonus);
  document.getElementById('buyItemRollBtn').addEventListener('click', rollBuyMagicItemCheck);

  // Downtime — Carousing, Crime, Gambling, Pit Fighting: each is a
  // single "roll the checks" button (all involve real dice, so there's
  // nothing to precompute live the way search/gold bonuses are).
  document.getElementById('carouseRollBtn').addEventListener('click', rollCarousing);
  document.getElementById('crimeRollBtn').addEventListener('click', rollCrime);
  document.getElementById('gambleRollBtn').addEventListener('click', rollGambling);
  document.getElementById('pitRollBtn').addEventListener('click', rollPitFighting);

  // Downtime — Research: gold bonus recalculates live as gold spent
  // changes, same split as Buy a Magic Item's search bonus.
  document.getElementById('researchGoldSpent').addEventListener('input', computeResearchGoldBonus);
  document.getElementById('researchRollBtn').addEventListener('click', rollResearch);

  // NPC Reactions: monster reaction roller and humanoid attitude randomizer
  document.getElementById('monsterReactionBtn').addEventListener('click', rollMonsterReaction);
  document.getElementById('randomizeAttitudeBtn').addEventListener('click', randomizeAttitude);

  // Scroll nav: each pane has its own up and down arrow. Which arrows are
  // shown is recalculated on scroll, on resize, when a pane or its contents
  // change size, and in the functions that open and close things.
  const scrollNavs = document.querySelectorAll('.scroll-nav');
  if (scrollNavs.length > 0) {
    updateScrollNav();
    window.addEventListener('scroll', updateScrollNav, { passive: true });
    window.addEventListener('resize', updateScrollNav);
    ['paneGroup', 'paneInitiative', 'paneDice', 'paneLookup'].forEach((id) => {
      const pane = document.getElementById(id);
      if (pane) pane.addEventListener('scroll', updateScrollNav, { passive: true });
    });
    scrollNavs.forEach((nav) => {
      const paneId = nav.dataset.pane;
      nav.querySelector('.scroll-nav-up').addEventListener('click', () => scrollPaneToEnd(paneId, false));
      nav.querySelector('.scroll-nav-down').addEventListener('click', () => scrollPaneToEnd(paneId, true));
    });

    syncDiceColumn();
    window.addEventListener('resize', syncDiceColumn);
    window.addEventListener('scroll', syncDiceColumn, { passive: true });
    document.getElementById('paneGroup').addEventListener('scroll', syncDiceColumn, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
      const sizeWatcher = new ResizeObserver(() => {
        syncDiceColumn();
        updateScrollNav();
      });
      document.querySelectorAll(
        '.app-header, #paneGroup, #paneGroup > *, #paneInitiative > *, #paneDice, #paneDice > *, #combatReferencePopups, #paneLookup, .lookup-panel, #sessionNotes'
      ).forEach((el) => sizeWatcher.observe(el));
    }

    // Scroll wheel on a wide screen: over a pane, only that pane scrolls (the
    // browser does that by itself). Anywhere else (the gap between the panes,
    // the top bar, the page edges), BOTH panes scroll together.
    // While the pointer is over a pane this listener is taken away: the browser has to wait for a wheel listener
    // before it may scroll, which makes scrolling stutter on a busy computer.
    const scrollBothPanes = (e) => {
      if (e.ctrlKey || !isPaneScrollLayout()) return;
      const target = e.target;
      if (!target || !target.closest) return;
      if (target.closest('.modal-overlay:not(.hidden)')) return;

      let delta = e.deltaY;
      if (e.deltaMode === 1) delta *= 40;
      else if (e.deltaMode === 2) delta *= window.innerHeight;
      if (delta === 0) return;

      // The dice roll cards float over the Combat pane, so they count as it.
      if (!combatSplit && target.closest('#rollDock')) {
        const combat = document.getElementById('paneGroup');
        if (combat) {
          e.preventDefault();
          combat.scrollTop += delta;
        }
        return;
      }
      if (getPaneScrollers().some((pane) => pane.contains(target))) return;

      e.preventDefault();
      getPaneScrollers().forEach((pane) => {
        pane.scrollTop += delta;
      });
    };
    const listenForWheel = () => document.addEventListener('wheel', scrollBothPanes, { passive: false });
    const stopListeningForWheel = () => document.removeEventListener('wheel', scrollBothPanes);
    setWheelScrollsBothPanes = (on) => (on ? listenForWheel() : stopListeningForWheel());
    listenForWheel();
    ['paneGroup', 'paneInitiative', 'paneDice', 'paneLookup'].forEach((id) => {
      const pane = document.getElementById(id);
      if (!pane) return;
      // The two halves of the Combat pane only count while it is maximized, and the whole pane only while it isn't.
      const isScroller = () => (id === 'paneInitiative' || id === 'paneDice' ? combatSplit : !combatSplit || id === 'paneLookup');
      pane.addEventListener('pointerenter', () => {
        if (isScroller()) stopListeningForWheel();
      });
      pane.addEventListener('pointerleave', () => {
        if (isScroller()) listenForWheel();
      });
    });
  }

  prepareInAdvance();
});
