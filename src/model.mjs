export const limits = Object.freeze({bytes: 2 * 1024 * 1024, rows: 30000, columns: 64});
export class InputError extends Error {}
const fail = message => { throw new InputError(message); };

export function parseCsv(input) {
  if (input.length > limits.bytes) fail('2 MiB以下のCSVを開いてください。');
  const source = input.replace(/^\uFEFF/, '');
  const records = [];
  let row = [], cell = '', status = 0, started = false;
  function field() {
    if (row.length === limits.columns) fail('CSVは64列まで開けます。');
    row.push(cell); cell = ''; status = 0;
  }
  function record() {
    if (records.length > limits.rows) fail('CSVはデータ30,000行まで開けます。');
    field(); records.push(row); row = []; started = false;
  }
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i]; started = true;
    if (status === 1) {
      if (c === '"' && source[i + 1] === '"') { cell += '"'; i += 1; }
      else if (c === '"') status = 2;
      else cell += c;
    } else if (c === ',') field();
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && source[i + 1] === '\n') i += 1;
      record();
    } else if (status === 2) fail(`レコード ${records.length + 1}：閉じ引用符のあとに区切りがありません。`);
    else if (c === '"' && !cell) status = 1;
    else if (c === '"') fail(`レコード ${records.length + 1}：引用符の位置を確認してください。`);
    else cell += c;
  }
  if (status === 1) fail(`レコード ${records.length + 1}：引用符が閉じていません。`);
  if (started) record();
  if (records.length < 2) fail('見出しと、1行以上のデータが必要です。');
  const [header, ...rows] = records;
  if (!header.some(name => name.trim())) fail('1行目に列名を入れてください。');
  const tooWide = rows.findIndex(row => row.length > header.length);
  if (tooWide !== -1) fail(`レコード ${tooWide + 2}：見出しより列が多い行です。`);
  return {header, rows};
}

const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
export function numberCell(s) {
  if (typeof s !== 'string' || !decimal.test(s.trim())) return null;
  const n = Number(s);
  return Number.isFinite(n) && Math.abs(n) <= 1e100 ? n : null;
}

const iso = /^(\d{4})-(\d\d)-(\d\d)[Tt](\d\d):(\d\d):(\d\d)(?:\.(\d{1,3}))?([Zz]|[+-]\d\d:\d\d)$/;
export function timeCell(s) {
  const parts = iso.exec((s ?? '').trim());
  if (!parts) return null;
  const [, y, m, d, hh, mm, ss, , zone] = parts;
  if (+m < 1 || +m > 12 || +d < 1 || +hh > 23 || +mm > 59 || +ss > 59) return null;
  const leap = +y % 4 === 0 && (+y % 100 !== 0 || +y % 400 === 0);
  if (+d > [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][+m - 1]) return null;
  if (zone.length > 1 && (+zone.slice(1, 3) > 23 || +zone.slice(4) > 59)) return null;
  const ms = Date.parse(s.trim());
  return Number.isFinite(ms) ? ms : null;
}

export function defaults(data) {
  const time = data.header.findIndex(label => /(?:^|[^a-z])(?:time|timestamp|datetime|elapsed)(?:[^a-z]|$)|時刻|時間/i.test(label));
  const sampled = data.rows.slice(0, 100);
  const value = data.header.findIndex((_, i) => i !== time && sampled.some(row => numberCell(row[i]) !== null));
  const timeMode = time >= 0 && sampled.some(row => timeCell(row[time]) !== null)
    && !sampled.some(row => numberCell(row[time]) !== null) ? 'iso' : 'number';
  return {time, value: value < 0 ? Math.max(0, data.header.findIndex((_, i) => i !== time)) : value, timeMode};
}

export function series(data, settings) {
  const {time, value, timeMode, gap = null, window = 1} = settings;
  const radius = [3, 5, 7, 9, 11].includes(window) ? (window - 1) / 2 : 0;
  const points = [], segments = [], breaks = [];
  const counts = {missing: 0, invalid: 0, badTime: 0, nonIncreasing: 0, longGap: 0, plotted: 0};
  let current = [], previous = null;
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  function flush() { if (current.length) segments.push(current); current = []; }
  for (const [i, row] of data.rows.entries()) {
    const raw = row[value] ?? '';
    const x = time === -1 ? i + 1 : (timeMode === 'iso' ? timeCell : numberCell)(row[time]);
    const y = numberCell(raw);
    const status = x === null ? 'invalid_time' : y !== null ? 'ok' : raw.trim() === '' ? 'missing_value' : 'invalid_value';
    let gapBefore = '';
    if (!Number.isFinite(x)) counts.badTime += 1;
    else {
      xmin = Math.min(xmin, x); xmax = Math.max(xmax, x);
      if (previous !== null && x <= previous) {
        counts.nonIncreasing += 1; gapBefore = 'time_not_increasing';
      } else if (previous !== null && gap !== null && x - previous > gap) {
        counts.longGap += 1; gapBefore = 'time_gap';
      }
      if (gapBefore === 'time_gap') breaks.push([previous, x]);
    }
    if (y === null) counts[raw.trim() === '' ? 'missing' : 'invalid'] += 1;
    if (gapBefore || status !== 'ok') flush();
    const point = {row: i + 1, x, y, median: null, status, gapBefore, segment: null};
    points.push(point);
    if (status === 'ok') {
      counts.plotted += 1;
      ymin = Math.min(ymin, y); ymax = Math.max(ymax, y);
      point.segment = segments.length + 1;
      current.push(point);
    }
    previous = x;
  }
  flush();
  if (radius) {
    for (const segment of segments) {
      // Full, centered window only; edges and any breaks intentionally have no median.
      for (let i = radius; i < segment.length - radius; i += 1) {
        const values = segment.slice(i - radius, i + radius + 1).map(p => p.y);
        values.sort((a, b) => a - b);
        segment[i].median = values[radius];
      }
    }
  }
  return {points, segments, breaks, counts, extent: Number.isFinite(xmin) && Number.isFinite(ymin) ? {xmin, xmax, ymin, ymax} : null};
}

export function derivedCsv(view, settings) {
  const timeHeader = settings.time === -1 ? 'sample_index' : settings.timeMode === 'iso' ? 'time_epoch_ms' : 'time';
  const header = `data_row,${timeHeader},raw_numeric,median_${settings.window === 1 ? 'off' : settings.window},segment,status,gap_before`;
  return [header, ...view.points.map(p => [p.row, p.x, p.y, p.median, p.segment, p.status, p.gapBefore].join(',')), ''].join('\r\n');
}

export function makeDemo() {
  const rows = ['時間 (s),荷重 (相対値),補助入力'];
  for (let i = 0; i < 95; i += 1) {
    const t = (i + (i >= 73 ? 7 : 0)) / 10;
    let raw = Math.sin(i * 2.1) * .08;
    if (i >= 25 && i <= 51) raw += Math.min((i - 24) * .34, 2.15, (52 - i) * .35);
    if (i === 13 || i === 57) raw += i === 13 ? 2.9 : -1.25;
    rows.push(`${t.toFixed(1)},${i >= 64 && i <= 67 ? '' : raw.toFixed(3)},${Math.cos(i / 6).toFixed(3)}`);
  }
  return rows.join('\r\n') + '\r\n';
}
