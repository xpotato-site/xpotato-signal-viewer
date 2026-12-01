import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCsv,numberCell,timeCell,defaults,series,derivedCsv,makeDemo,limits} from '../src/model.mjs';

const settings = (partial={}) => ({time:0,value:1,timeMode:'number',window:3,gap:null,...partial});
const analyze = (records, partial={}) => series(parseCsv('time,v\n'+records),settings(partial));

test('BOM, CRLF, quoted delimiter/newline/doubled quote, empty column', () => {
  assert.deepEqual(parseCsv('\uFEFF"time,s","ch""1",x\r\n1,"2\r\n3",\r\n2,4,5'), {header:['time,s','ch"1','x'],rows:[['1','2\r\n3',''],['2','4','5']]});
});
test('LF, CR and blank records are retained, no extra final record', () => {
  assert.deepEqual(parseCsv('time,y\r0,1\n\n2,2\n').rows, [['0','1'],[''],['2','2']]);
});
test('malformed quotation, header, and excess columns are rejected', () => {
  for (const [s,re] of [['a\n"unterminated',/閉じていません/],['a\n"1"x',/あとに区切り/],['a\n1"2',/引用符の位置/],['',/1行以上/],['\n2',/列名/],['a,b\n1,2,3',/レコード 2/]]) {
    assert.throws(() => parseCsv(s),re);
  }
});
test('at parser caps, comma in quoted cell does not inflate column count', () => {
  assert.equal(parseCsv(Array(limits.columns).fill('"列,名"').join(',')+'\n1').header.length,limits.columns);
  assert.throws(() => parseCsv(Array(limits.columns+1).fill('a').join(',')+'\n1'),/64列/);
  assert.equal(parseCsv('a\n'+'0\n'.repeat(limits.rows)).rows.length,limits.rows);
  assert.throws(() => parseCsv('a\n'+'0\n'.repeat(limits.rows+1)),/30,000/);
  assert.throws(() => parseCsv('a\n'+'0'.repeat(limits.bytes)),/2 MiB/);
});
test('strict numeric values do not interpret blank, hex, Infinity, or formula', () => {
  for (const invalid of [undefined,'',' ','0x1','1,000','Infinity','NaN','-1e305','=1','4V','＋1']) assert.equal(numberCell(invalid),null);
  for (const [input,expected] of [[' -0.15e+2 ',-15],['+.5',.5],['1.',1],['0',0]]) assert.equal(numberCell(input),expected);
});
test('valid offset / fractional ISO timestamps and calendar validation', () => {
  assert.equal(timeCell('2024-02-29T09:00:00.12+09:00'),Date.UTC(2024,1,29,0,0,0,120));
  assert.equal(timeCell('2025-01-01T00:00:00Z'),Date.UTC(2025,0,1));
  for (const invalid of ['2023-02-29T00:00:00Z','2024-02-30T00:00:00Z','2025-01-01T00:00:00','2025-01-01','2025-13-01T00:00:00Z','2025-01-01T24:00:00Z','2025-01-01T00:00:01+09:60']) assert.equal(timeCell(invalid),null);
});
test('default picks plausible named time and distinct numeric channel; axes remain editable', () => {
  assert.deepEqual(defaults(parseCsv('label,時間 (s),荷重\nx,1,2')), {time:1,value:2,timeMode:'number'});
  assert.deepEqual(defaults(parseCsv('a,timestamp\n0,2025-01-01T00:00:00Z')), {time:1,value:0,timeMode:'iso'});
  assert.deepEqual(defaults(parseCsv('ch0,ch1\n0,1')), {time:-1,value:0,timeMode:'number'});
});
test('isolated spike appears unchanged while median retains the persistent level', () => {
  const a = analyze('0,0\n1,0\n2,100\n3,0\n4,0\n5,2\n6,2\n7,2\n8,0');
  assert.deepEqual(a.points.map(p=>p.y),[0,0,100,0,0,2,2,2,0]);
  assert.deepEqual(a.points.map(p=>p.median),[null,0,0,0,0,2,2,2,null]);
  assert.equal(a.extent.ymax,100);
});
test('empty values, nonnumeric values, and bad time all interrupt median and raw', () => {
  const a=analyze('0,0\n1,9\n2,\n3,1\nbad,7\n4,1\n5,q\n6,2\n7,2\n8,2');
  assert.deepEqual(a.segments.map(s=>s.map(p=>p.row)),[[1,2],[4],[6],[8,9,10]]);
  assert.deepEqual(a.points.map(p=>p.median),[null,null,null,null,null,null,null,null,2,null]);
  assert.deepEqual(a.counts,{missing:1,invalid:1,badTime:1,nonIncreasing:0,longGap:0,plotted:7});
});
test('manual time threshold (strictly greater), duplicate and decreasing times split segments', () => {
  const a=analyze('0,0\n1,0\n3,0\n6,0\n6,5\n5,2\n6,2',{gap:2});
  assert.deepEqual(a.segments.map(s=>s.length),[3,1,1,2]);
  assert.deepEqual(a.breaks,[[3,6]]);
  assert.deepEqual(a.points.map(p=>p.gapBefore),['','','','time_gap','time_not_increasing','time_not_increasing','']);
  assert.equal(a.counts.nonIncreasing,2);
});
test('time domain retains timestamp of trailing missing value', () => {
  const a=analyze('0,1\n9,');
  assert.deepEqual(a.extent,{xmin:0,xmax:9,ymin:1,ymax:1});
});
test('one row usable; empty numerical extent exposes status rather than fabricated zero', () => {
  assert.equal(analyze('0,9').points[0].median,null);
  assert.equal(analyze('q,9\n2,').extent,null);
});
test('write explicit derived CSV without echoing potentially formula-shaped file strings', () => {
  const data=parseCsv('time,=HYPERLINK\n0,1\nx,2\n2,=SUM(A1)\n3,4\n8,9');
  const opts=settings({gap:2});
  assert.equal(derivedCsv(series(data,opts),opts),[
    'data_row,time,raw_numeric,median_3,segment,status,gap_before',
    '1,0,1,,1,ok,','2,,2,,,invalid_time,','3,2,,,,invalid_value,',
    '4,3,4,,2,ok,','5,8,9,,3,ok,time_gap',''
  ].join('\r\n'));
});
test('row-number and ISO export units are explicit', () => {
  const data=parseCsv('timestamp,v\n2025-01-01T00:00:00Z,2');
  for (const [opts,col,out] of [[settings({time:-1}), 'sample_index',1],[settings({timeMode:'iso'}),'time_epoch_ms',Date.UTC(2025,0,1)]]) {
    assert.equal(derivedCsv(series(data,opts),opts).split('\r\n')[0].split(',')[1],col);
    assert.equal(series(data,opts).points[0].x,out);
  }
});
test('synthetic demo has isolated spike, sustained change, four blanks, and a known timestamp jump', () => {
  const a=series(parseCsv(makeDemo()),settings({gap:.3,window:5}));
  assert.equal(a.points.length,95);
  assert.equal(a.counts.missing,4);
  assert.equal(a.counts.longGap,1);
  assert.ok(a.points[13].y > 2.75 && a.points[13].median < .1);
  assert.ok(a.points[40].y > 2.0 && a.points[40].median > 2.0);
});
