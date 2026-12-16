(function () {
  'use strict';

  // ---- Configuration ------------------------------------------------------

  // months = length of one unit in months (average calendar values).
  const UNITS = {
    day:   { label: 'Day',   plural: 'days',   months: 12 / 365.25 },
    week:  { label: 'Week',  plural: 'weeks',  months: 12 / 52 },
    month: { label: 'Month', plural: 'months', months: 1 },
    year:  { label: 'Year',  plural: 'years',  months: 12 },
  };

  // Files saved by the first version used named frequencies; convert them.
  const LEGACY_FREQUENCIES = {
    weekly:     [1, 'week'],
    biweekly:   [2, 'week'],
    monthly:    [1, 'month'],
    bimonthly:  [2, 'month'],
    quarterly:  [3, 'month'],
    semiannual: [6, 'month'],
    yearly:     [1, 'year'],
  };

  const DEFAULT_CATEGORIES = ['Car', 'Entertainment', 'Groceries', 'Utilities', 'House'];
  const UNCATEGORIZED = 'Uncategorized';
  const APP_ID = 'monthly-expenses';
  const JSON_TYPES = [{ description: 'Expenses JSON', accept: { 'application/json': ['.json'] } }];
  const money = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });

  // ---- State --------------------------------------------------------------

  let data = freshData();
  let fileName = null;   // name of the JSON file last opened or saved
  let fileHandle = null; // handle to that file, so Save can overwrite it (Chromium/Edge only)
  let unsaved = false;   // changes since the last open/save
  let editingId = null;
  let renamingCategory = null; // category currently being renamed in the list

  // ---- Helpers ------------------------------------------------------------

  const $ = (id) => document.getElementById(id);

  function freshData() {
    return { app: APP_ID, version: 2, categories: [...DEFAULT_CATEGORIES], expenses: [] };
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function today() {
    return new Date().toISOString().slice(0, 10);
  }

  // How many times the amount applies in an average month.
  function perMonth(e) {
    return e.amount / (e.every * UNITS[e.unit].months);
  }

  function frequencyLabel(e) {
    const n = Number(e.every.toFixed(2));
    return n === 1 ? `Every ${UNITS[e.unit].label.toLowerCase()}` : `Every ${n} ${UNITS[e.unit].plural}`;
  }

  function sameName(a, b) {
    return a.toLowerCase() === b.toLowerCase();
  }

  // Small DOM builder: h('td', { class: 'num', text: '…' }, child, …)
  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'text') node.textContent = value;
      else if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value);
    }
    node.append(...children.filter((c) => c !== undefined && c !== null && c !== false));
    return node;
  }

  function fillSelect(select, values, selected, allLabel) {
    const options = [];
    if (allLabel) options.push(h('option', { value: '' }, allLabel));
    for (const v of values) options.push(h('option', { value: v }, v));
    select.replaceChildren(...options);
    const exists = [...select.options].some((o) => o.value === selected);
    select.value = exists ? selected : (select.options[0] ? select.options[0].value : '');
  }

  // ---- Validation and file handling ---------------------------------------

  // Validates a parsed JSON object and returns a clean copy of the data.
  function normalize(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.expenses)) {
      throw new Error('This is not a monthly expenses file.');
    }

    const categories = [];
    const addCategory = (name) => {
      const clean = String(name).trim();
      if (clean && !categories.some((c) => sameName(c, clean))) categories.push(clean);
      return categories.find((c) => sameName(c, clean));
    };

    if (Array.isArray(raw.categories)) raw.categories.forEach(addCategory);

    const expenses = raw.expenses.map((e, i) => {
      if (!e || typeof e !== 'object') throw new Error(`Expense #${i + 1} is invalid.`);

      const amount = e.amount === null || e.amount === '' ? NaN : Number(e.amount);
      if (!Number.isFinite(amount) || amount < 0) {
        throw new Error(`Expense #${i + 1} has an invalid amount.`);
      }

      // Current format: every + unit. Older format: a named frequency.
      let every;
      let unit;
      if (e.every !== undefined) {
        every = e.every === null || e.every === '' ? NaN : Number(e.every);
        unit = e.unit;
      } else if (Object.prototype.hasOwnProperty.call(LEGACY_FREQUENCIES, e.frequency)) {
        [every, unit] = LEGACY_FREQUENCIES[e.frequency];
      }
      if (!Number.isFinite(every) || every <= 0) {
        throw new Error(`Expense #${i + 1} has an invalid repeat number.`);
      }
      if (!Object.prototype.hasOwnProperty.call(UNITS, unit)) {
        throw new Error(`Expense #${i + 1} has an unknown unit "${unit}".`);
      }

      return {
        id: String(e.id || uid()),
        name: String(e.name || '').trim() || `Expense ${i + 1}`,
        amount,
        every,
        unit,
        category: addCategory(e.category || UNCATEGORIZED),
      };
    });

    return { app: APP_ID, version: 2, categories, expenses };
  }

  function serialize() {
    return JSON.stringify(data, null, 2) + '\n';
  }

  async function writeToHandle(handle, text) {
    const writable = await handle.createWritable();
    await writable.write(text);
    await writable.close();
  }

  function downloadText(text, name) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const link = h('a', { href: url, download: name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Save to the file we opened or saved before (overwrites it).
  async function save() {
    if (!fileHandle) return saveAs();
    try {
      await writeToHandle(fileHandle, serialize());
      unsaved = false;
      render();
    } catch (err) {
      alert(`Could not save "${fileName}": ${err.message}`);
    }
  }

  // Ask for a new file name/location and save there.
  async function saveAs() {
    const text = serialize();
    const suggested = fileName || `expenses-${today()}.json`;

    if (window.showSaveFilePicker) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: suggested, types: JSON_TYPES });
        await writeToHandle(handle, text);
        fileHandle = handle;
        fileName = handle.name;
        unsaved = false;
        render();
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return; // user cancelled
        // Anything else: fall back to a plain download below.
      }
    }

    // Browsers without the file picker can only download a copy.
    downloadText(text, suggested);
    fileHandle = null;
    fileName = suggested;
    unsaved = false;
    render();
  }

  function confirmDiscard(message) {
    return !unsaved || confirm(message);
  }

  // Open a JSON file: uses the file picker (keeps a handle for Save) where supported.
  async function openFile() {
    if (!confirmDiscard('You have unsaved changes. Replace them by opening a file?')) return;

    if (window.showOpenFilePicker) {
      try {
        const [handle] = await window.showOpenFilePicker({ types: JSON_TYPES, multiple: false });
        await loadFile(await handle.getFile(), handle);
      } catch (err) {
        if (!err || err.name !== 'AbortError') alert(`Could not open the file: ${err.message}`);
      }
      return;
    }

    $('open-input').click();
  }

  async function loadFile(file, handle) {
    try {
      data = normalize(JSON.parse(await file.text()));
      fileName = file.name;
      fileHandle = handle || null;
      unsaved = false;
      resetForm();
      render();
    } catch (err) {
      alert('Could not open this file: ' + err.message);
    }
  }

  function onNew() {
    if (!confirmDiscard('Start a new list? Changes not saved to a JSON file will be lost.')) return;
    data = freshData();
    fileName = null;
    fileHandle = null;
    unsaved = false;
    resetForm();
    render();
  }

  // Any change to the data: mark as unsaved and re-render.
  function commit() {
    unsaved = true;
    render();
  }

  // ---- Expenses -----------------------------------------------------------

  function onSubmitExpense(ev) {
    ev.preventDefault();

    const name = $('f-name').value.trim();
    const rawAmount = $('f-amount').value;
    const amount = rawAmount === '' ? NaN : Number(rawAmount);
    const rawEvery = $('f-every').value;
    const every = rawEvery === '' ? NaN : Number(rawEvery);
    const unit = $('f-unit').value;
    const category = $('f-category').value;

    if (!name) return alert('Please enter a name.');
    if (!Number.isFinite(amount) || amount < 0) return alert('Please enter a valid amount.');
    if (!Number.isFinite(every) || every <= 0) return alert('Please enter a repeat number greater than 0.');
    if (!category) return alert('Add a category first (see Categories below).');

    if (editingId) {
      const existing = data.expenses.find((x) => x.id === editingId);
      if (existing) Object.assign(existing, { name, amount, every, unit, category });
    } else {
      data.expenses.push({ id: uid(), name, amount, every, unit, category });
    }

    resetForm();
    commit();
  }

  function resetForm() {
    editingId = null;
    $('expense-form').reset();
    $('f-every').value = '1';
    $('f-unit').value = 'month';
    $('form-title').textContent = 'Add expense';
    $('submit-btn').textContent = 'Add expense';
    $('cancel-btn').classList.add('hidden');
  }

  function startEdit(id) {
    const e = data.expenses.find((x) => x.id === id);
    if (!e) return;
    editingId = id;
    $('f-name').value = e.name;
    $('f-amount').value = e.amount;
    $('f-every').value = e.every;
    $('f-unit').value = e.unit;
    $('f-category').value = e.category;
    $('form-title').textContent = 'Edit expense';
    $('submit-btn').textContent = 'Save changes';
    $('cancel-btn').classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    $('f-name').focus();
    renderExpenses();
  }

  function deleteExpense(id) {
    const e = data.expenses.find((x) => x.id === id);
    if (!e || !confirm(`Delete "${e.name}"?`)) return;
    data.expenses = data.expenses.filter((x) => x.id !== id);
    if (editingId === id) resetForm();
    commit();
  }

  // ---- Categories ---------------------------------------------------------

  function onAddCategory(ev) {
    ev.preventDefault();
    const input = $('new-category');
    const name = input.value.trim().replace(/\s+/g, ' ');
    if (!name) return;
    if (data.categories.some((c) => sameName(c, name))) {
      return alert(`"${name}" already exists.`);
    }
    data.categories.push(name);
    input.value = '';
    commit();
  }

  function removeCategory(name) {
    const count = data.expenses.filter((e) => e.category === name).length;

    if (name === UNCATEGORIZED && count) {
      return alert('"Uncategorized" holds expenses. Move them to another category first.');
    }

    const message = count
      ? `Remove "${name}"? Its ${count} expense(s) will move to "${UNCATEGORIZED}".`
      : `Remove "${name}"?`;
    if (!confirm(message)) return;

    if (count) {
      if (!data.categories.includes(UNCATEGORIZED)) data.categories.push(UNCATEGORIZED);
      for (const e of data.expenses) {
        if (e.category === name) e.category = UNCATEGORIZED;
      }
    }
    data.categories = data.categories.filter((c) => c !== name);
    commit();
  }

  function startRenameCategory(name) {
    renamingCategory = name;
    render();
    const input = $('category-list').querySelector('.chip-input');
    if (input) {
      input.focus();
      input.select();
    }
  }

  function cancelRenameCategory() {
    renamingCategory = null;
    render();
  }

  function finishRenameCategory(oldName, rawName) {
    const newName = rawName.trim().replace(/\s+/g, ' ');
    if (!newName) return alert('Please enter a name.');

    // Allow changing only the capitalisation of the same name.
    if (data.categories.some((c) => c !== oldName && sameName(c, newName))) {
      return alert(`"${newName}" already exists.`);
    }

    renamingCategory = null;
    if (newName === oldName) return render();

    data.categories = data.categories.map((c) => (c === oldName ? newName : c));
    for (const e of data.expenses) {
      if (e.category === oldName) e.category = newName;
    }
    commit();
  }

  // ---- Rendering ----------------------------------------------------------

  function render() {
    renderCategoryOptions();
    renderSummary();
    renderBreakdown();
    renderExpenses();
    renderCategoryManager();
    renderStatus();
  }

  function renderCategoryOptions() {
    fillSelect($('f-category'), data.categories, $('f-category').value);
    fillSelect($('filter-category'), data.categories, $('filter-category').value, 'All categories');
  }

  function renderStatus() {
    const el = $('status');
    el.classList.toggle('warn', unsaved);

    if (fileName) {
      el.textContent = unsaved
        ? `Unsaved changes in "${fileName}"`
        : `Saved to "${fileName}"`;
    } else {
      el.textContent = unsaved
        ? 'New list · not saved to a file yet'
        : 'New list · empty';
    }

    // Save stands out while there is something to save.
    $('btn-save').classList.toggle('attention', unsaved);
  }

  function renderSummary() {
    const monthly = data.expenses.reduce((sum, e) => sum + perMonth(e), 0);
    $('sum-monthly').textContent = money.format(monthly);
    $('sum-yearly').textContent = money.format(monthly * 12);
    $('sum-count').textContent = String(data.expenses.length);
  }

  function categoryTotals() {
    const totals = new Map(data.categories.map((c) => [c, 0]));
    for (const e of data.expenses) {
      totals.set(e.category, (totals.get(e.category) || 0) + perMonth(e));
    }
    return [...totals.entries()].sort((a, b) => b[1] - a[1]);
  }

  function renderBreakdown() {
    const box = $('breakdown');
    const totals = categoryTotals();
    const total = totals.reduce((sum, [, value]) => sum + value, 0);

    if (!total) {
      box.replaceChildren(h('p', { class: 'muted', text: 'Add expenses to see the breakdown.' }));
      return;
    }

    box.replaceChildren(...totals.map(([name, value]) => {
      const pct = (value / total) * 100;
      return h('div', { class: 'bar-row' },
        h('div', { class: 'bar-label' },
          h('span', { text: name }),
          h('span', { text: `${money.format(value)} · ${pct.toFixed(0)}%` })
        ),
        h('div', { class: 'bar-track' },
          h('div', { class: 'bar-fill', style: `width: ${pct.toFixed(2)}%` })
        )
      );
    }));
  }

  function renderExpenses() {
    const filter = $('filter-category').value;
    const rows = data.expenses
      .filter((e) => !filter || e.category === filter)
      .slice()
      .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));

    const tbody = $('expense-rows');
    if (!rows.length) {
      tbody.replaceChildren(h('tr', null,
        h('td', { colspan: '7', class: 'muted', text: 'No expenses yet.' })
      ));
      return;
    }

    tbody.replaceChildren(...rows.map((e) => {
      const monthly = perMonth(e);
      return h('tr', { class: e.id === editingId ? 'editing' : null },
        h('td', { text: e.name }),
        h('td', null, h('span', { class: 'tag', text: e.category })),
        h('td', { class: 'num', text: money.format(e.amount) }),
        h('td', { text: frequencyLabel(e) }),
        h('td', { class: 'num', text: money.format(monthly) }),
        h('td', { class: 'num', text: money.format(monthly * 12) }),
        h('td', { class: 'actions' },
          h('button', { type: 'button', class: 'ghost', text: 'Edit', onclick: () => startEdit(e.id) }),
          h('button', { type: 'button', class: 'ghost danger', text: 'Delete', onclick: () => deleteExpense(e.id) })
        )
      );
    }));
  }

  function renderCategoryManager() {
    $('category-list').replaceChildren(...data.categories.map((c) => {
      if (c === renamingCategory) return renderRenameChip(c);

      const count = data.expenses.filter((e) => e.category === c).length;
      const items = [
        h('span', { text: c }),
        h('small', { class: 'muted', text: String(count) }),
      ];
      if (c !== UNCATEGORIZED) {
        items.push(h('button', {
          type: 'button',
          class: 'chip-x',
          title: `Rename ${c}`,
          'aria-label': `Rename ${c}`,
          text: '✎',
          onclick: () => startRenameCategory(c),
        }));
      }
      items.push(h('button', {
        type: 'button',
        class: 'chip-x',
        title: `Remove ${c}`,
        'aria-label': `Remove ${c}`,
        text: '×',
        onclick: () => removeCategory(c),
      }));
      return h('li', { class: 'chip' }, ...items);
    }));
  }

  // Chip shown while a category is being renamed.
  function renderRenameChip(oldName) {
    const input = h('input', {
      type: 'text',
      class: 'chip-input',
      maxlength: '40',
      value: oldName,
      'aria-label': `New name for ${oldName}`,
      onkeydown: (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          finishRenameCategory(oldName, input.value);
        } else if (ev.key === 'Escape') {
          cancelRenameCategory();
        }
      },
    });
    return h('li', { class: 'chip' },
      input,
      h('button', {
        type: 'button',
        class: 'chip-x ok',
        title: 'Save name',
        'aria-label': 'Save name',
        text: '✓',
        onclick: () => finishRenameCategory(oldName, input.value),
      }),
      h('button', {
        type: 'button',
        class: 'chip-x',
        title: 'Cancel',
        'aria-label': 'Cancel rename',
        text: '×',
        onclick: cancelRenameCategory,
      })
    );
  }

  // ---- Init ---------------------------------------------------------------

  function init() {
    $('f-unit').replaceChildren(...Object.entries(UNITS).map(([key, u]) =>
      h('option', { value: key }, u.label + 's')
    ));
    $('f-unit').value = 'month';
    $('f-every').value = '1';

    $('expense-form').addEventListener('submit', onSubmitExpense);
    $('cancel-btn').addEventListener('click', resetForm);
    $('filter-category').addEventListener('change', renderExpenses);
    $('category-form').addEventListener('submit', onAddCategory);
    $('btn-new').addEventListener('click', onNew);
    $('btn-open').addEventListener('click', openFile);
    $('open-input').addEventListener('change', async (ev) => {
      const input = ev.target;
      const file = input.files && input.files[0];
      input.value = '';
      if (file) await loadFile(file, null);
    });
    $('btn-save').addEventListener('click', save);
    $('btn-save-as').addEventListener('click', saveAs);

    // Warn before closing the page with unsaved changes.
    window.addEventListener('beforeunload', (ev) => {
      if (unsaved) {
        ev.preventDefault();
        ev.returnValue = '';
      }
    });

    render();
  }

  init();
})();
