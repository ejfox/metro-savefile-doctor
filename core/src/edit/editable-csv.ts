/**
 * Editable CSV: the values worth changing by hand (names, fares, route
 * settings, owned trains), written as stacked tables in one CSV and read back.
 *
 * Reading is deliberately forgiving about what spreadsheet apps do to a file
 * (padding, separators, rounded numbers, TRUE/FALSE), and strict about values
 * that would break the save.
 */

import { csvCell, csvFile } from '../csv.js';
import type { MetroSaveData } from '../types.js';
import { syncStats } from './stats.js';

const READ_ONLY = ' [read only]';

interface Column {
  col: string;
  kind: 'text' | 'number' | 'int' | 'bool' | 'color' | 'enum';
  get: (item: any) => any;
  set: (item: any, value: any) => void;
  min?: number;
  allowed?: string[];
  /** A blank cell is normal, so don't warn about it */
  optional?: boolean;
  trim?: boolean;
  /** Returns a warning for a value that is allowed but suspicious */
  check?: (value: any) => string | null;
}

interface Table {
  name: string;
  items: { id: string; item: any; label: string }[];
  columns: Column[];
  readonly: { col: string; get: (item: any) => any }[];
}

export interface CsvChange {
  table: string;
  id: string;
  label: string;
  column: string;
  from: any;
  to: any;
}

export interface CsvImport {
  changes: CsvChange[];
  errors: string[];
  warnings: string[];
  rowsRead: number;
  /** Writes the changes into the save; returns how many. Throws if there are errors. */
  apply: () => number;
}

/** A column stored under a dotted path, such as `trainSchedule.highDemand` */
function field(path: string, kind: Column['kind'], extra: Partial<Column> = {}): Column {
  const keys = path.split('.');
  return {
    col: path,
    kind,
    get: (item) => keys.reduce((value, key) => value?.[key], item),
    set: (item, value) => {
      let holder = item;
      for (const key of keys.slice(0, -1)) {
        if (holder[key] === null || typeof holder[key] !== 'object') holder[key] = {};
        holder = holder[key];
      }
      holder[keys[keys.length - 1]] = value;
    },
    ...extra,
  };
}

const distinct = (values: any[]): string[] => [
  ...new Set(values.filter((v) => typeof v === 'string' && v !== '')),
];

function buildTables(save: MetroSaveData): Table[] {
  const data: any = save.data ?? {};
  const mainSave = save._bundle?.mainSave;
  const stations: any[] = data.stations ?? [];
  const stationGroups: any[] = data.stationGroups ?? [];
  const routes: any[] = data.routes ?? [];
  const fareGroups: any[] = data.fareGroups ?? [];
  const owned: Record<string, number> = data.ownedCarsByType ?? {};

  const stationNames = new Map(stations.map((s) => [s.id, s.name]));
  const routeNames = new Map(routes.map((r) => [r.id, r.bullet || r.fullName || r.id]));
  const listRoutes = (item: any) =>
    (item.routeIds ?? []).map((id: string) => routeNames.get(id) ?? id).join(' ');

  const stationTypes = new Set(['standard', ...distinct(stations.map((s) => s.stationType))]);
  const trainTypes = distinct([...Object.keys(owned), ...routes.map((r) => r.trainType)]);
  const shapes = distinct([
    'circle',
    'square',
    'rounded-square',
    'triangle',
    'diamond',
    ...routes.map((r) => r.shape),
  ]);
  // Only modes this save already uses are known to be valid
  const fareMode = (key: string) =>
    field(key, 'enum', { allowed: distinct(fareGroups.map((g) => g[key])) });
  const amount = (key: string) => field(key, 'number', { min: 0 });
  const wholeNumber = (key: string, min = 0) => field(key, 'int', { min });

  return [
    {
      name: 'save',
      items: [
        {
          id: 'save',
          label: 'save',
          item: { name: save.name, money: data.money, ownedTrainCount: data.ownedTrainCount },
        },
      ],
      columns: [
        {
          col: 'name',
          kind: 'text',
          get: (item) => item.name,
          set: (_, value) => {
            save.name = value;
            if (mainSave) mainSave.name = value;
          },
        },
        {
          col: 'money',
          kind: 'number',
          get: (item) => item.money,
          set: (_, value) => (data.money = value),
        },
        {
          col: 'ownedTrainCount',
          kind: 'int',
          min: 0,
          get: (item) => item.ownedTrainCount,
          set: (_, value) => (data.ownedTrainCount = value),
        },
      ],
      readonly: [],
    },
    {
      name: 'stations',
      items: stations.map((s) => ({ id: s.id, item: s, label: s.name || s.id })),
      columns: [
        field('name', 'text'),
        {
          col: 'stationType',
          kind: 'text',
          trim: true,
          get: (s) => s.stationType || 'standard',
          set: (s, value) => (s.stationType = value),
          check: (value) =>
            stationTypes.has(value)
              ? null
              : `"${value}" is not the vanilla type (standard) or a type already used in this save. Check the spelling: it only works if a mod registers a station type with exactly this id; without it the game treats the station as standard.`,
        },
      ],
      readonly: [
        { col: 'routes', get: listRoutes },
        { col: 'lng', get: (s) => s.coords?.[0] },
        { col: 'lat', get: (s) => s.coords?.[1] },
      ],
    },
    {
      name: 'stationGroups',
      items: stationGroups.map((g) => ({ id: g.id, item: g, label: g.name || g.id })),
      columns: [field('name', 'text')],
      readonly: [
        {
          col: 'stations',
          get: (g) =>
            (g.stationIds ?? []).map((id: string) => stationNames.get(id) ?? id).join(' / '),
        },
      ],
    },
    {
      name: 'routes',
      items: routes.map((r) => ({
        id: r.id,
        item: r,
        label: `${r.bullet ?? ''} ${r.fullName ?? ''}`.trim() || r.id,
      })),
      columns: [
        field('bullet', 'text'),
        field('fullName', 'text'),
        field('color', 'color'),
        field('textColor', 'color'),
        field('shape', 'enum', { allowed: shapes }),
        field('bordered', 'bool'),
        field('trainType', 'enum', { allowed: trainTypes }),
        wholeNumber('carsPerTrain', 1),
        wholeNumber('trainSchedule.highDemand'),
        wholeNumber('trainSchedule.mediumDemand'),
        wholeNumber('trainSchedule.lowDemand'),
        wholeNumber('trainSchedule.veryLowDemand'),
      ],
      readonly: [{ col: 'stops', get: (r) => (r.stNodes ?? []).length }],
    },
    {
      name: 'fareGroups',
      items: fareGroups.map((g) => ({ id: g.id, item: g, label: g.name || g.id })),
      columns: [
        field('name', 'text'),
        fareMode('fareSystem'),
        amount('flatFare'),
        amount('boardingCharge'),
        amount('perKmRate'),
        amount('fareCap'),
        fareMode('distanceMode'),
        fareMode('transferPolicy'),
        fareMode('zonePricingMode'),
        amount('zoneBaseFare'),
        amount('zonePerZoneFare'),
        field('offPeakFareMultiplier', 'number', { min: 0, optional: true }),
      ],
      readonly: [{ col: 'routes', get: listRoutes }],
    },
    {
      name: 'ownedByTrainType',
      items: Object.keys(owned).map((type) => ({
        id: type,
        item: { trainType: type, owned: owned[type] },
        label: type,
      })),
      columns: [
        {
          col: 'owned',
          kind: 'int',
          min: 0,
          get: (item) => item.owned,
          set: (item, value) => (owned[item.trainType] = value),
        },
      ],
      readonly: [],
    },
  ];
}

export function toEditableCSV(save: MetroSaveData): string {
  const lines = [
    csvCell(
      `# Metro Savefile Doctor editable CSV for "${save.name ?? ''}". Edit values, keep the id column and the ## rows as they are, save as CSV (UTF-8), then use IMPORT CSV on the same save. Columns marked [read only] are for reference and ignored on import. Rows cannot be added or removed.`
    ),
    '',
  ];
  const row = (cells: any[]) => lines.push(cells.map(csvCell).join(','));
  for (const table of buildTables(save)) {
    row([`## ${table.name}`]);
    row([
      'id',
      ...table.columns.map((c) => c.col),
      ...table.readonly.map((c) => c.col + READ_ONLY),
    ]);
    for (const { id, item } of table.items) {
      row([id, ...[...table.columns, ...table.readonly].map((c) => c.get(item))]);
    }
    lines.push('');
  }
  return csvFile(lines);
}

function parseCSV(text: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = '';
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === separator) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else cell += c;
  }
  if (cell !== '' || row.length) endRow();
  return rows;
}

/** Spreadsheet apps save with commas, semicolons or tabs: look at the first header row. */
function findSeparator(text: string): string {
  const lines = text.split(/\r\n|\r|\n/);
  const header = lines[lines.findIndex((line) => /^"?## /.test(line)) + 1] ?? '';
  const counts = [',', ';', '\t'].map((s) => ({ s, n: header.split(s).length - 1 }));
  counts.sort((a, b) => b.n - a.n);
  return counts[0].n > 0 ? counts[0].s : ',';
}

function parseNumber(text: string): number | null {
  let t = text.trim().replace(/\s/g, '');
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return null;
  const value = Number(t);
  return Number.isFinite(value) ? value : null;
}

/** True if the text is the original number, only rounded: 681812345678 shown as 6.81812E+11 */
function isRoundedCopy(original: number, text: string, value: number): boolean {
  if (value === original) return true;
  const digits = text
    .trim()
    .replace(/^[-+]/, '')
    .toLowerCase()
    .split('e')[0]
    .replace('.', '')
    .replace(/^0+/, '');
  const significant = Math.max(1, Math.min(17, digits.replace(/0+$/, '').length || 1));
  const rounded = Number(original.toPrecision(significant));
  return Math.abs(rounded - value) <= Math.abs(value) * 1e-12;
}

type Reading = { value: any } | { error: string } | 'unchanged';

/** Read one non-blank cell */
function readCell(column: Column, text: string, original: any): Reading {
  const trimmed = text.trim();
  switch (column.kind) {
    case 'text':
      return { value: column.trim ? trimmed : text };
    case 'number':
    case 'int': {
      const value = parseNumber(text);
      if (value === null) return { error: `"${text}" is not a number.` };
      if (typeof original === 'number' && isRoundedCopy(original, text, value)) return 'unchanged';
      if (column.kind === 'int' && !Number.isInteger(value)) {
        return { error: `"${text}" must be a whole number.` };
      }
      if (column.min !== undefined && value < column.min) {
        return { error: `${value} is below the minimum of ${column.min}.` };
      }
      return { value };
    }
    case 'bool': {
      const lower = trimmed.toLowerCase();
      if (lower !== 'true' && lower !== 'false') {
        return { error: `"${text}" must be TRUE or FALSE.` };
      }
      return { value: lower === 'true' };
    }
    case 'color':
      if (!/^#[0-9a-f]{6}$/i.test(trimmed)) {
        return { error: `"${text}" must be a colour like #1A2B3C.` };
      }
      if (typeof original === 'string' && original.toLowerCase() === trimmed.toLowerCase()) {
        return 'unchanged';
      }
      return { value: trimmed };
    case 'enum': {
      const allowed = column.allowed ?? [];
      if (!allowed.includes(trimmed)) {
        return { error: `"${text}" is not one of ${allowed.join(', ')}.` };
      }
      return { value: trimmed };
    }
  }
}

/** Compare an edited CSV with the save. Nothing changes until `apply()` is called. */
export function readEditableCSV(save: MetroSaveData, csv: string): CsvImport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const pending: (CsvChange & { write: () => void })[] = [];

  const text = csv.replace(/^\uFEFF/, '');
  if (text.includes('\uFFFD')) {
    warnings.push(
      'The file has characters that could not be read. Save it from your spreadsheet as CSV (UTF-8).'
    );
  }
  const rows = parseCSV(text, findSeparator(text)).map((row) => {
    let end = row.length;
    while (end && row[end - 1].trim() === '') end--;
    return row.slice(0, end);
  });

  const tables = new Map(buildTables(save).map((table) => [table.name, table]));
  let table: Table | null = null;
  let header: string[] | null = null;
  let rowsRead = 0;
  const seen = new Set<string>();

  rows.forEach((row, index) => {
    const line = `Line ${index + 1}`;
    if (!row.length) {
      table = null;
      header = null;
      return;
    }
    const start = row[0].trim();
    if (start.startsWith('## ')) {
      const name = start.slice(3).trim();
      table = tables.get(name) ?? null;
      header = null;
      if (!table) errors.push(`${line}: unknown table "${name}".`);
      return;
    }
    if (start.startsWith('#') || !table) return;
    const current: Table = table;
    if (!header) {
      header = row.map((cell) => cell.trim());
      if (header[0] !== 'id') {
        errors.push(`${line}: the ${current.name} table's first column must be "id".`);
        table = null;
      }
      return;
    }

    rowsRead++;
    const entry = current.items.find((item) => item.id === start);
    if (!entry) {
      errors.push(
        `${line}: no ${current.name} item with id "${start}" in this save (rows cannot be added).`
      );
      return;
    }
    const key = `${current.name}|${start}`;
    if (seen.has(key)) {
      errors.push(`${line}: ${current.name} "${entry.label}" appears twice.`);
      return;
    }
    seen.add(key);

    header.forEach((name, i) => {
      if (i === 0 || name === '' || name.endsWith(READ_ONLY)) return;
      const column = current.columns.find((c) => c.col === name);
      if (!column) {
        const message = `Column "${name}" in ${current.name} is not editable and was ignored.`;
        if (!warnings.includes(message)) warnings.push(message);
        return;
      }
      const cell = row[i] ?? '';
      const original = column.get(entry.item);
      const where = `${line}, ${current.name} "${entry.label}", ${name}`;
      if (cell.trim() === '') {
        const hadValue = original !== null && original !== undefined && original !== '';
        if (hadValue && !column.optional)
          warnings.push(`${where}: left blank, kept "${original}".`);
        return;
      }
      const reading = readCell(column, cell, original);
      if (reading === 'unchanged') return;
      if ('error' in reading) {
        errors.push(`${where}: ${reading.error}`);
        return;
      }
      const { value } = reading;
      if (value === original) return;
      const warning = column.check?.(value);
      if (warning) warnings.push(`${where}: ${warning}`);
      pending.push({
        table: current.name,
        id: start,
        label: entry.label,
        column: name,
        from: original,
        to: value,
        write: () => column.set(entry.item, value),
      });
    });
  });

  if (!rowsRead) {
    errors.push('No data rows found. Is this an editable CSV exported by Metro Savefile Doctor?');
  }
  return {
    changes: pending.map(({ write, ...change }) => change),
    errors,
    warnings,
    rowsRead,
    apply: () => {
      if (errors.length) throw new Error('The CSV has errors; nothing was changed.');
      for (const change of pending) change.write();
      syncStats(save);
      return pending.length;
    },
  };
}
