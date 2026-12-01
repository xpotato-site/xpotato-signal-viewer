import { InputError, limits, parseCsv, numberCell, defaults, series, derivedCsv, makeDemo } from './model.mjs';

const $ = id => document.getElementById(id);
const chart = $('chart');
const ctx = chart.getContext('2d');
const root = document.querySelector('.signals');
const fmt = new Intl.NumberFormat('ja-JP', {maximumSignificantDigits: 5});
const displayed = n => n === null ? '—' : String(n);
const short = n => n === 0 ? '0' : Math.abs(n) >= 1e6 || (n !== 0 && Math.abs(n) < .001) ? n.toExponential(2) : fmt.format(n);
const demoSource = makeDemo();
const messages = {
  invalid_time: '時刻を読めない',
  missing_value: '値が空欄',
  invalid_value: '値を読めない',
  time_not_increasing: '時刻が進まないため線を分けた',
  time_gap: '指定した時刻差を超えたため線を分けた'
};
let opened = null, view = null, controls = null, selected = 0, zoom = null, drawArea = null, loadSeq = 0;

function install(data, file, isDemo) {
  opened = {data, file, isDemo};
  const base = defaults(data);
  const labels = data.header.map(name => name.trim().replace(/\s+/g, ' ').slice(0, 120));
  const values = labels.map((name, i) => new Option(
    name && labels.indexOf(name) === labels.lastIndexOf(name)
      ? name
      : `${name || '無題'}（${i + 1}列目）`, String(i)));
  $('time').replaceChildren(new Option('データ行番号', '-1'), ...values.map(value => value.cloneNode(true)));
  $('value').replaceChildren(...values);
  $('time').value = String(base.time);
  $('value').value = String(base.value);
  $('time-mode').value = base.timeMode;
  $('median').value = isDemo ? '5' : '1';
  $('gap').value = isDemo ? '.3' : '';
  $('source').textContent = `${isDemo ? '合成サンプル' : file.name} · ${data.rows.length.toLocaleString('ja-JP')}行 · ${data.header.length}列`;
  $('problem').hidden = true;
  update(true);
}

function showDemo() {
  loadSeq += 1;
  install(parseCsv(demoSource), new File([demoSource], 'signal-sample.csv', {type:'text/csv;charset=utf-8'}), true);
}

async function loadFile(file) {
  const seq = ++loadSeq;
  const encoding = $('encoding').value;
  if (!file) return;
  try {
    if (file.size > limits.bytes) throw new InputError('2 MiB以下のCSVを開いてください。');
    const bytes = await file.arrayBuffer();
    if (seq !== loadSeq) return;
    let text;
    try { text = new TextDecoder(encoding, {fatal:true}).decode(bytes); }
    catch { throw new InputError('文字コードが合いません。「文字コード」で選び直してから、同じファイルを開いてください。'); }
    install(parseCsv(text), file, false);
  } catch (error) {
    if (seq !== loadSeq) return;
    $('problem').textContent = (error instanceof InputError ? error.message : 'ファイルを読み込めませんでした。') + ' 現在の表示は変更していません。';
    $('problem').hidden = false;
  }
}

function update(reset) {
  const time = Number($('time').value), timeMode = $('time-mode').value;
  const window = Number($('median').value), value = Number($('value').value);
  const hasTime = time !== -1;
  $('time-mode').disabled = $('gap').disabled = !hasTime;
  $('gap-label').textContent = timeMode === 'iso' ? '線を切る時刻差（秒）' : '線を切る時刻差';
  if (hasTime) $('gap-help').textContent = timeMode === 'number'
    ? '時刻列と同じ単位。指定値を超える間隔や、空欄・読めない行では線を切ります。'
    : '指定した秒数を超える間隔や、空欄・読めない行では線を切ります。';
  else $('gap-help').textContent = '時刻差で線を切るには横軸に時刻列を選びます。空欄や読めない行は常に線を切ります。';
  const gapText = $('gap').value.trim();
  const gapValue = numberCell(gapText);
  const badGap = hasTime && gapText !== '' && (gapValue === null || gapValue <= 0);
  $('gap-error').hidden = !badGap;
  $('gap-error').textContent = '0より大きな数値を入力してください。この値はまだ使っていません。';
  $('gap').setAttribute('aria-invalid', String(badGap));
  const gap = hasTime && gapValue > 0 ? gapValue * (timeMode === 'iso' ? 1000 : 1) : null;
  controls = {time,timeMode,window,value,gap};
  view = series(opened.data, controls);
  if (reset) {
    selected = Math.max(0, view.points.findIndex(p => p.status === 'ok'));
    zoom = null;
  }
  const {plotted, missing, invalid, badTime, nonIncreasing, longGap} = view.counts;
  $('chart-summary').textContent = [
    `${plotted.toLocaleString('ja-JP')}点`, missing && `値の空欄 ${missing}`, invalid && `読めない値 ${invalid}`,
    badTime && `読めない時刻 ${badTime}`, nonIncreasing && `時刻が進まない ${nonIncreasing}`, longGap && `時刻差で切断 ${longGap}`
  ].filter(Boolean).join(' · ');
  const axis = time === -1 ? 'データ行番号' : opened.data.header[time].trim().slice(0, 100);
  $('x-label').textContent = hasTime && timeMode === 'iso' ? `${axis || '日時'}（最も早い時刻を0秒）` : axis || '時刻';
  $('median-key').hidden = window === 1;
  $('empty').hidden = view.extent !== null;
  $('derived-download').disabled = badGap;
  $('derived-download').title = badGap ? '時刻差を修正または空欄にしてから書き出してください。' : '';
  redraw();
}

function bounds(min, max) {
  if (min !== max) return [min,max];
  const pad = Math.max(1e-8, Math.abs(min) * .05, 1);
  return [min - pad,max + pad];
}

function redraw() {
  if (!view) return;
  const point = view.points[selected];
  const describeTime = x => x === null ? '—' : controls.time !== -1 && controls.timeMode === 'iso' ? new Date(x).toISOString() : displayed(x);
  $('selected').textContent = [
    `記録 ${point.row} / ${view.points.length}`, `横軸 ${describeTime(point.x)}`,
    `生値 ${displayed(point.y)}`, controls.window !== 1 ? `中央値 ${displayed(point.median)}` : '',
    messages[point.status], messages[point.gapBefore],
  ].filter(Boolean).join(' · ');
  $('prev').disabled = selected === 0;
  $('next').disabled = selected >= view.points.length - 1;
  $('zoom').disabled = point.x === null || !view.extent || view.extent.xmin === view.extent.xmax;
  $('reset').disabled = !zoom;
  $('range-label').textContent = zoom ? '拡大表示中' : '全記録';
  paint();
}

function ticks(min,max,target) {
  const increment=(max-min)/target, magnitude=10**Math.floor(Math.log10(increment));
  const step=([1,2,2.5,5,10].find(n=>n*magnitude>=increment) ?? 10)*magnitude;
  if (!Number.isFinite(step) || step <= 0) return [min,max];
  const start=Math.ceil(min/step), end=Math.floor(max/step), result=[];
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return [min,max];
  for(let i=start;i<=end && result.length<=target+2;i+=1) result.push(i*step);
  return result.length>1 ? result : [min,max];
}

function paint() {
  drawArea = null;
  if (!ctx || !view) return;
  const width = chart.clientWidth, height = chart.clientHeight;
  if (width < 1 || height < 1) return;
  const dpi = Math.min(window.devicePixelRatio || 1, 3);
  const bw = Math.round(width * dpi), bh = Math.round(height * dpi);
  if (chart.width !== bw) chart.width = bw;
  if (chart.height !== bh) chart.height = bh;
  ctx.setTransform(dpi,0,0,dpi,0,0);
  ctx.clearRect(0,0,width,height);
  if (!view.extent) return;
  const styles = getComputedStyle(root);
  const col = key => styles.getPropertyValue(key).trim();
  const {xmin, xmax} = view.extent;
  const [left,right] = zoom ?? bounds(xmin,xmax);
  const {ymin:fullYmin,ymax:fullYmax} = view.extent;
  let ymin = Infinity, ymax = -Infinity;
  if (zoom) for (const p of view.points) {
    if (p.status !== 'ok' || p.x < left || p.x > right) continue;
    ymin = Math.min(ymin,p.y); ymax = Math.max(ymax,p.y);
    if (p.median !== null) { ymin = Math.min(ymin,p.median); ymax = Math.max(ymax,p.median); }
  }
  if (!Number.isFinite(ymin)) { ymin = fullYmin; ymax = fullYmax; }
  [ymin,ymax] = bounds(ymin,ymax);
  const padding = (ymax - ymin) * .08;
  ymin -= padding; ymax += padding;
  const leftPx = width < 400 ? 48 : 66, rightPx = width - (width < 400 ? 24 : 36);
  const topPx = 16, endPx = height - 27;
  const x = v => leftPx + (v-left) / (right-left) * (rightPx-leftPx);
  const y = v => endPx - (v-ymin) / (ymax-ymin) * (endPx-topPx);
  drawArea = {left,right,leftPx,rightPx};
  ctx.font = '11px system-ui,sans-serif'; ctx.textBaseline = 'middle';
  ctx.fillStyle = col('--sub');
  ctx.strokeStyle = col('--line');
  ctx.lineWidth = 1;
  for (const val of ticks(ymin,ymax,5)) {
    const pos = y(val);
    ctx.beginPath(); ctx.moveTo(leftPx,pos); ctx.lineTo(rightPx,pos); ctx.stroke();
    ctx.save();
    ctx.beginPath();ctx.rect(0,pos-8,leftPx-3,16);ctx.clip();
    ctx.textAlign = 'right'; ctx.fillText(short(val),leftPx-5,pos);
    ctx.restore();
  }
  const isIso = controls.time !== -1 && controls.timeMode==='iso';
  const asTick = v => isIso ? (v-xmin)/1000 : v;
  for (const val of ticks(asTick(left),asTick(right),width < 480 ? 3 : 6)) {
    const pos = x(isIso ? xmin+val*1000 : val);
    ctx.beginPath(); ctx.moveTo(pos,topPx); ctx.lineTo(pos,endPx+4); ctx.stroke();
    ctx.textAlign = pos > width-36 ? 'right' : 'center';
    ctx.fillText(short(val),Math.min(pos,width-3),endPx+15);
  }
  ctx.save();
  ctx.beginPath(); ctx.rect(leftPx,topPx,rightPx-leftPx,endPx-topPx); ctx.clip();
  ctx.fillStyle = col('--sub'); ctx.globalAlpha = .10;
  for (const [start,end] of view.breaks) {
    const a = Math.max(start,left), b = Math.min(end,right);
    if (a < b) ctx.fillRect(x(a),topPx,x(b)-x(a),endPx-topPx);
  }
  ctx.globalAlpha = 1;
  function stroke(key,color,dashed) {
    ctx.strokeStyle = ctx.fillStyle = color; ctx.lineWidth = dashed ? 2 : 1.65;
    ctx.setLineDash(dashed ? [5,3] : []);
    const solos = [];
    ctx.beginPath();
    for (const segment of view.segments) {
      let count = 0, only = null;
      // Include the nearest neighboring point outside the viewport for clipping.
      for (let i=0;i<segment.length;i+=1) {
        const p = segment[i];
        if (p[key] === null) continue;
        if ((p.x < left && (segment[i+1]?.x ?? -Infinity) < left) ||
            (p.x > right && (segment[i-1]?.x ?? Infinity) > right)) continue;
        if (count === 0) { ctx.moveTo(x(p.x),y(p[key])); only=p; }
        else ctx.lineTo(x(p.x),y(p[key]));
        count+=1;
      }
      if (count===1 && only.x>=left && only.x<=right) solos.push(only);
    }
    ctx.stroke(); ctx.setLineDash([]);
    ctx.beginPath();
    for (const p of solos) { ctx.moveTo(x(p.x)+2.5,y(p[key])); ctx.arc(x(p.x),y(p[key]),2.5,0,2*Math.PI); }
    ctx.fill();
  }
  stroke('y',col('--raw'),false);
  if (controls.window !== 1) stroke('median',col('--median'),true);
  const p = view.points[selected];
  if (p.x !== null && p.x>=left && p.x<=right) {
    ctx.strokeStyle = col('--sub'); ctx.lineWidth = 1; ctx.setLineDash([3,3]);
    ctx.beginPath(); ctx.moveTo(x(p.x),topPx); ctx.lineTo(x(p.x),endPx); ctx.stroke();
    ctx.setLineDash([]);
    if (p.status === 'ok') {
      ctx.fillStyle=col('--raw');
      ctx.beginPath(); ctx.arc(x(p.x),y(p.y),3,0,2*Math.PI); ctx.fill();
    }
  }
  ctx.restore();
}

function selectNearest(event) {
  if (!drawArea) return;
  const {left,right,leftPx,rightPx} = drawArea;
  const cursor = event.clientX - chart.getBoundingClientRect().left;
  const wanted = left + Math.min(1, Math.max(0,(cursor-leftPx)/(rightPx-leftPx)))*(right-left);
  let best = Infinity;
  for (const [i,p] of view.points.entries()) {
    if (p.x === null || p.x < left || p.x > right) continue;
    const d = Math.abs(p.x-wanted);
    if (d < best) { best=d; selected=i; }
  }
  redraw();
}

function download(blob,name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href=url; a.download=name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

$('file').addEventListener('change', event => {
  void loadFile(event.currentTarget.files[0]);
  event.currentTarget.value='';
});
$('demo').addEventListener('click', showDemo);
for (const field of ['time','value','time-mode','median','gap']) {
  $(field).addEventListener(field==='gap' ? 'input' : 'change', () => update(['time','value','time-mode'].includes(field)));
}
function step(delta) {
  selected += delta;
  if (zoom && view.points[selected].x !== null) {
    const x = view.points[selected].x;
    const {xmin,xmax}=view.extent;
    const width=zoom[1]-zoom[0];
    if (x < zoom[0] || x > zoom[1]) {
      const min = Math.max(xmin, Math.min(x-width/2,xmax-width));
      zoom = [min,min+width];
    }
  }
  redraw();
}
$('prev').addEventListener('click', () => step(-1));
$('next').addEventListener('click', () => step(1));
$('reset').addEventListener('click', () => { zoom=null; redraw(); });
$('zoom').addEventListener('click', () => {
  const t=view.points[selected].x, {xmin,xmax}=view.extent;
  const width=(xmax-xmin)*.2;
  zoom=[Math.max(t-width,xmin),Math.min(t+width,xmax)];
  if (zoom[0] === zoom[1]) zoom = null;
  redraw();
});
chart.addEventListener('click', selectNearest);
$('raw-download').addEventListener('click', () => download(opened.file,opened.file.name));
$('derived-download').addEventListener('click', () => download(new Blob([derivedCsv(view,controls)],{type:'text/csv;charset=utf-8'}),'signal-view.csv'));
new ResizeObserver(paint).observe(chart);
showDemo();
