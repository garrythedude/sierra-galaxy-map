/* Sharing edits through GitHub Issues. A versioned, compact set of changes between two maps, not a file
   patch. Only the schema describes the objects. No file names, URLs or repository instructions in the format.
   Browser: load after data.js. Node: require('./submission.js'). */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./data.js'));
  else root.MapSubmission = factory(root.MapData);
})(typeof self !== 'undefined' ? self : this, function (MD) {
  'use strict';

  const MARKER = '<!-- galaxy-map-edit:v1 -->';
  const DEFAULT_TAGS = ['bugfix', 'wip', 'tweak', 'soundadd', 'sounddel', 'rscdel', 'rscadd', 'imageadd', 'imagedel', 'maptweak', 'spellcheck', 'experiment', 'balance', 'admin'];
  DEFAULT_TAGS.defaults = ['fixed a few things', 'implemented wip things', 'tweaked a few things', 'added a new sound thingy', 'removed an old sound thingy',
    'removed old things', 'added new things', 'added some icons and images', 'deleted some icons and images', 'edited some maps',
    'fixed a few typos', 'implemented experiment things', 'rebalanced something', 'messed with admin stuff'];
  const CL_LIMITS = { author: 80, title: 200, text: 1000, lines: 200 };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const isSha = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
  const isId = s => typeof s === 'string' && s.length <= 40 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s);

  function check(ok, en, ru) {
    if (!ok) throw Object.assign(new Error(en), { ru });
  }
  function fields(obj, allowed) {
    check(isObject(obj) && Object.keys(obj).every(k => allowed.includes(k)),
      'Expected an object with only these fields: ' + allowed.join(', '), 'Допустимы только поля: ' + allowed.join(', '));
  }
  function checked(errors) {
    if (errors.length) check(false, MD.format(errors[0]), MD.format(errors[0], 'ru'));
  }

  function validateChangelog(cl, tags = DEFAULT_TAGS) {
    fields(cl, ['author', 'title', 'lines']);
    const known = new Set(Array.isArray(tags) ? tags : tags.tags);
    const defaults = new Set(tags.defaults || DEFAULT_TAGS.defaults);
    const line = (s, key, min) => {
      const max = CL_LIMITS[key];
      check(typeof s === 'string' && MD.len(s) >= min && MD.len(s) <= max && s === MD.cleanText(s),
        'Changelog ' + key + ' must be plain text (' + min + ' to ' + max + ' characters)',
        'Чейнджлог: ' + ({ author: 'ник', title: 'заголовок', text: 'текст строки' })[key] + ': от ' + min + ' до ' + max + ' символов');
      check(!/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069@<>\x60]|🆑|#\d|:\/\/|\bwww\.|\]\s*\(|^\//iu.test(s),
        'Use plain changelog text without links, commands, mentions or delimiters',
        'В чейнджлоге недопустимы ссылки, команды, упоминания и служебные символы');
    };
    line(cl.author, 'author', 1);
    line(cl.title, 'title', 0);
    check(Array.isArray(cl.lines) && cl.lines.length > 0 && cl.lines.length <= CL_LIMITS.lines,
      'Changelog needs 1 to 200 entries', 'В чейнджлоге нужно от 1 до 200 строк');
    for (const l of cl.lines) {
      fields(l, ['tag', 'text']);
      check(known.has(l.tag) && typeof l.tag === 'string' && /^[a-z0-9_-]+$/i.test(l.tag),
        'Unknown changelog tag', 'Неизвестный тег чейнджлога');
      line(l.text, 'text', 2);
    }
    check(cl.lines.some(l => !defaults.has(l.text)), 'Replace the sample changelog text', 'Замените пример текста в чейнджлоге');
  }

  // Check identity keys independently of the map. A gateway is undirected, a stub is keyed by its endpoint.
  function validKey(name, key, schema) {
    if (typeof key !== 'string' || key.length > 81) return false;
    if (name !== 'gateways' && name !== 'stubs') return isId(key);
    const parts = key.split('|');
    if (parts.length !== 2 || !isId(parts[0])) return false;
    if (name === 'gateways') return isId(parts[1]) && parts[0] < parts[1];
    const stub = { a: parts[0], to: parts[1].split(',').map(Number) };
    return !MD.validateFields(name, stub, schema, true).length && MD.keyOf(name, stub) === key;
  }

  // A change has one object per affected collection: add contains complete records, remove keys, and
  // change [key, changed fields] pairs. null explicitly deletes an optional field; it is never data.
  function validate(sub, schema, tags) {
    fields(sub, ['version', 'base', 'head', 'changes', 'changelog']);
    check(sub.version === 1 && isSha(sub.base) && (sub.head === null || isSha(sub.head)),
      'Expected format v1 and full commit SHAs', 'Нужны формат v1 и полные SHA коммитов');
    validateChangelog(sub.changelog, tags);
    fields(sub.changes, MD.COLLECTIONS);
    for (const [name, ops] of Object.entries(sub.changes)) {
      const spec = schema.files[name], seen = new Set();
      fields(ops, spec.order === 'file' ? ['add', 'remove', 'change', 'order'] : ['add', 'remove', 'change']);
      check(Object.keys(ops).length && Object.values(ops).every(v => Array.isArray(v) && v.length),
        'Expected non-empty operation lists', 'Ожидаются непустые списки правок');
      const unique = key => {
        check(validKey(name, key, schema) && !seen.has(key),
          'Invalid or duplicate key in ' + name, 'Неверный или повторный ключ в ' + name);
        seen.add(key);
      };
      for (const o of ops.add || []) {
        fields(o, Object.keys(spec.fields));
        checked(MD.validateFields(name, o, schema));
        unique(MD.keyOf(name, o));
      }
      for (const key of ops.remove || []) unique(key);
      for (const pair of ops.change || []) {
        check(Array.isArray(pair) && pair.length === 2, 'Expected [key, fields]', 'Ожидается пара [ключ, поля]');
        const [key, patch] = pair;
        unique(key);
        fields(patch, Object.keys(spec.fields));
        check(Object.keys(patch).length && !Object.hasOwn(patch, 'id'), 'Empty change or id edit', 'Пустая правка или смена id');
        const values = {};
        for (const [k, v] of Object.entries(patch)) {
          if (v !== null) values[k] = v;
          else check(!spec.fields[k].required, 'Cannot delete required field ' + k, 'Нельзя убрать обязательное поле ' + k);
        }
        checked(MD.validateFields(name, values, schema, true));
      }
      if (spec.order === 'file' && (ops.order || ops.add)) {
        check(ops.order && ops.order.every(isId) && new Set(ops.order).size === ops.order.length,
          'Expected a unique faction order', 'Нужен порядок фракций без повторов');
      }
    }
    return sub;
  }

  function create(base, col, baseSha, changelog, schema, headSha = null, tags = DEFAULT_TAGS) {
    checked(MD.validate(col, schema).errors);
    const changes = {};
    for (const e of MD.diff(base, col, schema)) {
      const ops = changes[e.name] ||= {};
      if (e.op === 'add') (ops.add ||= []).push(e.to);
      if (e.op === 'remove') (ops.remove ||= []).push(e.key);
      if (e.op === 'change') {
        const patch = Object.fromEntries(e.fields.map(f => [f.field, f.to === undefined ? null : f.to]));
        (ops.change ||= []).push([e.key, patch]);
      }
      // MapData.diff only reports "order" if *existing* factions changed their relative order.
      if (e.name === 'factions' && (e.op === 'order' || e.op === 'add')) ops.order = col.factions.map(f => f.id);
    }
    const clean = s => typeof s === 'string' ? MD.cleanText(s) : s;
    const cl = {
      author: clean(changelog.author), title: clean(changelog.title ?? ''),
      lines: changelog.lines.map(l => ({ tag: l.tag, text: clean(l.text) })),
    };
    return validate({ version: 1, base: baseSha, head: headSha, changes, changelog: cl }, schema, tags);
  }

  function index(name, list) {
    const m = new Map(list.map(o => [MD.keyOf(name, o), o]));
    check(m.size === list.length, 'Duplicate key in ' + name, 'Повторяющийся ключ в ' + name);
    return m;
  }

  function apply(base, sub, schema, tags = DEFAULT_TAGS) {
    validate(sub, schema, tags);
    const col = { ...base };
    for (const [name, ops] of Object.entries(sub.changes)) {
      const map = index(name, base[name]);
      for (const o of ops.add || []) {
        const key = MD.keyOf(name, o);
        check(!map.has(key), 'Object already exists: ' + key, 'Объект уже существует: ' + key);
        map.set(key, o);
      }
      for (const key of ops.remove || []) check(map.delete(key), 'Missing object: ' + key, 'Нет объекта: ' + key);
      for (const [key, patch] of ops.change || []) {
        check(map.has(key), 'Missing object: ' + key, 'Нет объекта: ' + key);
        const o = { ...map.get(key) };
        for (const [k, v] of Object.entries(patch)) {
          if (v === null) delete o[k];
          else o[k] = v;
        }
        check(MD.keyOf(name, o) === key, 'Cannot change object identity', 'Нельзя менять ключ объекта');
        map.set(key, o);
      }
      if (ops.order) {
        check(ops.order.length === map.size && ops.order.every(k => map.has(k)),
          'Order must include every faction exactly once', 'В списке должны быть все фракции по одному разу');
        col[name] = ops.order.map(k => map.get(k));
      } else col[name] = [...map.values()];
    }
    checked(MD.validate(col, schema).errors);
    return MD.canonical(col, schema);
  }

  // A single, compact line in a marked code fence. Ignore arbitrary human text outside. Require the exact
  // serialized JSON so that duplicate keys, alternate escapes or a second interpretation cannot slip through.
  const fence = '```';
  // A marker quoted literally in lore must never become another Issue marker.
  const serialize = sub => JSON.stringify(sub).replace(/</g, '\\u003c');
  function encode(sub) {
    return [MARKER, fence + 'json', serialize(sub), fence].join('\n');
  }
  function parse(body, schema, tags = DEFAULT_TAGS) {
    if (!body) return null;
    const text = body.replace(/\r\n/g, '\n');
    const markers = text.match(/<!--\s*galaxy-map-edit\b/gi);
    if (!markers) return null;
    check(MD.len(text) <= 65536 && markers.length === 1,
      'Expected one editor block in at most 65536 characters', 'Нужен один блок редактора, не больше 65536 символов');
    const lines = text.split('\n'), i = lines.indexOf(MARKER);
    check(i >= 0 && lines[i + 1] === fence + 'json' && lines[i + 3] === fence,
      'Malformed editor block', 'Неверный формат блока редактора');
    const line = lines[i + 2];
    let sub;
    try { sub = JSON.parse(line); } catch { check(false, 'Invalid editor JSON', 'Неверный JSON заявки'); }
    // JSON.parse does not recurse in JS; bound depth before any recursive operation (including stringify).
    function inspect(x, depth) {
      check(depth <= 12, 'Editor block is too deeply nested', 'Слишком глубокая вложенность заявки');
      if (x && typeof x === 'object') {
        for (const [k, v] of Object.entries(x)) {
          check(!['__proto__', 'prototype', 'constructor'].includes(k), 'Forbidden property', 'Запрещённое поле');
          inspect(v, depth + 1);
        }
      } else if (typeof x === 'string') {
        check(!/\p{Cs}/u.test(x), 'Invalid Unicode text', 'Неверная кодировка текста');
      }
    }
    inspect(sub, 0);
    check(serialize(sub) === line, 'Expected compact editor JSON', 'Нужен компактный JSON из редактора');
    return validate(sub, schema, tags);
  }

  // Three-way merge for legend order. For each pair, the side that moved them relative to each other
  // wins. A new faction has constraints only on the side(s) that introduced it. Independent insertions
  // can therefore coexist; contradictory placements or a cycle need an explicit choice.
  function mergeOrder(name, candidates, b, a, t, conflict) {
    const ids = [...candidates];
    const lists = [b, a, t].map(m => [...m.keys()].filter(k => candidates.has(k)));
    const [base, ours, theirs] = lists;
    if (same(ours, theirs)) return ours;
    if (same(base, theirs) && ours.length === ids.length) return ours;
    if (same(base, ours) && theirs.length === ids.length) return theirs;
    const pos = lists.map(l => new Map(l.map((id, i) => [id, i])));
    const after = ids.map(() => []), nBefore = ids.map(() => 0);
    // If a conflict needs resolving, keep the chosen order and insert the other author's additions
    // just before their next shared neighbour. Never drop an object to resolve an order conflict.
    function fallback() {
      const first = conflict(name, '', 'order', base, ours, theirs);
      const other = first === ours ? theirs : ours;
      const out = first.slice(), seen = new Set(first);
      let at = out.length;
      for (let k = other.length - 1; k >= 0; --k) {
        if (seen.has(other[k])) at = out.indexOf(other[k]);
        else out.splice(at, 0, other[k]);
      }
      return out;
    }
    for (let i = 0; i < ids.length; ++i) {
      for (let j = i + 1; j < ids.length; ++j) {
        const [orig, left, right] = pos.map(m => Math.sign(m.get(ids[i]) - m.get(ids[j])));
        if (left && right && !orig && left !== right) return fallback();
        const d = left && left !== orig ? left : right || left || orig;
        if (!d) continue; // two different additions the authors have never seen together
        const [from, to] = d < 0 ? [i, j] : [j, i];
        after[from].push(to);
        ++nBefore[to];
      }
    }
    const ready = [], result = [];
    nBefore.forEach((n, i) => { if (!n) ready.push(i); });
    for (const i of ready) {
      result.push(ids[i]);
      for (const j of after[i]) if (!--nBefore[j]) ready.push(j);
    }
    return result.length === ids.length ? result : fallback();
  }

  // Always list all conflicts, in the same order, even after choices. The preview keeps our values by
  // default. Callers must validate the entire result: individually valid edits can e.g. cross a border.
  function merge(base, ours, theirs, schema, resolutions = {}) {
    const [b, a, t] = [base, ours, theirs].map(col => MD.canonical(col, schema));
    const col = {}, conflicts = [];
    function conflict(name, key, field, base, ours, theirs) {
      const i = conflicts.push({ name, key, field, base, ours, theirs }) - 1;
      return resolutions[i] === 'theirs' ? theirs : ours;
    }
    function choose(name, key, field, x, y, z) {
      if (same(y, z) || same(x, z)) return y;
      if (same(x, y)) return z;
      return conflict(name, key, field, x, y, z);
    }
    for (const name of MD.COLLECTIONS) {
      const [m, l, r] = [b, a, t].map(c => index(name, c[name]));
      const keys = new Set([...m.keys(), ...l.keys(), ...r.keys()]), map = new Map();
      for (const key of keys) {
        const x = m.get(key), y = l.get(key), z = r.get(key);
        if (!x || !y || !z) {
          const obj = choose(name, key, 'object', x, y, z);
          if (obj) map.set(key, obj);
          continue;
        }
        const obj = {};
        for (const k of Object.keys(schema.files[name].fields)) {
          if (name === 'systems' && k === 'y') continue;
          if (name === 'systems' && k === 'x') {
            [obj.x, obj.y] = choose(name, key, 'position', [x.x, x.y], [y.x, y.y], [z.x, z.y]);
          } else {
            const v = choose(name, key, k, x[k], y[k], z[k]);
            if (v !== undefined) obj[k] = v;
          }
        }
        map.set(key, obj);
      }
      if (schema.files[name].order === 'file') {
        // Include both possible outcomes of delete/edit conflicts when finding order conflicts. Otherwise
        // choosing deletion might remove one conflict and shift the indices of every subsequent choice.
        const candidates = new Set([...keys].filter(k => {
          if (l.has(k) && r.has(k)) return true;
          const surviving = l.get(k) || r.get(k);
          return surviving && !same(m.get(k), surviving);
        }));
        const order = mergeOrder(name, candidates, m, l, r, conflict);
        col[name] = order.filter(k => map.has(k)).map(k => map.get(k));
      } else col[name] = [...map.values()];
    }
    return { col: MD.canonical(col, schema), conflicts };
  }

  return { MARKER, DEFAULT_TAGS, CL_LIMITS, validateChangelog, create, encode, parse, apply, merge };
});
