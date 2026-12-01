const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const http = require('node:http');
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const files = {'/':'index.html','/app.mjs':'app.mjs','/model.mjs':'model.mjs','/style.css':'style.css'};
const srv=http.createServer(async(req,res)=>{
  const name=files[req.url];
  if(!name){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',name.endsWith('mjs')?'text/javascript':name.endsWith('css')?'text/css':'text/html; charset=utf-8');
  res.end(await fs.readFile(path.join(__dirname,'../dist',name)));
});
const fixture = 'time (s),force (相対値),channel alternate name with long repeated words ' + 'A'.repeat(150) + '\r\n0,1,7\r\n1,1,8\r\n2,,9\r\n3,1,10\r\n4,1,11\r\n8,1,12\r\n9,1,13\r\n';
const named = (name,buffer) => ({name,mimeType:'text/csv',buffer:Buffer.isBuffer(buffer)?buffer:Buffer.from(buffer)});
async function run(){
  await new Promise(resolve=>srv.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+srv.address().port;
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,args:['--no-sandbox']});
  try {
    for(const width of [320,390,1200]){
      const c=await browser.newContext({viewport:{width,height:845},hasTouch:width<500,acceptDownloads:true});
      const page=await c.newPage();page.setDefaultTimeout(6500);
      const requestUrls=[],errors=[];
      page.on('request',req=>requestUrls.push(req.url()));
      page.on('pageerror',e=>errors.push(e.message));
      await page.goto(base);
      const el=id=>page.locator('#'+id), get=id=>el(id).textContent();
      const geom=()=>page.locator('#time,#value,#median,#chart').evaluateAll(els=>els.map(e=>e.getBoundingClientRect().toJSON()));
      assert.match(await get('source'),/合成サンプル · 95行/);
      assert.match(await get('chart-summary'),/91点 · 値の空欄 4 · 時刻差で切断 1/);
      assert.equal(await el('median-key').isVisible(),true);
      const before=await geom();
      await el('median').selectOption('1');assert.equal(await el('median-key').isVisible(),false);
      await el('median').selectOption('7');assert.deepEqual(await geom(),before);
      await el('chart').click({position:{x:(width<400?80:92),y:74}});
      await el('zoom').click();assert.match(await get('range-label'),/拡大表示中/);
      await el('reset').click();assert.equal(await get('range-label'),'全記録');

      await el('file').setInputFiles(named('record.csv',fixture));
      await page.waitForFunction(()=>document.getElementById('source').textContent.startsWith('record.csv'));
      assert.match(await get('chart-summary'),/^6点 · 値の空欄 1$/);
      assert.equal(await el('median').inputValue(),'1');
      const drawn=()=>el('chart').evaluate(canvas=>{
        const ctx=canvas.getContext('2d'), w=canvas.clientWidth,h=canvas.clientHeight;
        const left=w<400?48:66,right=w-(w<400?24:36),yc=(16+h-27)/2;
        const test=t=>{
          const x=Math.round(left+t/9*(right-left));
          const bytes=ctx.getImageData(x,Math.floor(yc)-2,1,4).data;
          return Array.from({length:4},(_,i)=>{const o=i*4;return bytes[o+2]>bytes[o+1] && bytes[o+1]>bytes[o]+24 && bytes[o+3]>100}).some(Boolean);
        };
        return [.52,2,3.5,6,8.5].map(test);
      });
      assert.deepEqual(await drawn(),[true,false,true,true,true],'blank value has visible break; unspecified time interval connects');
      await page.getByText('時刻と欠測の設定',{exact:true}).click();
      await el('gap').fill('2');
      assert.match(await get('chart-summary'),/時刻差で切断 1/);
      assert.deepEqual(await drawn(),[true,false,true,false,true],'explicit time gap is visibly disconnected');
      await el('gap').fill('0');
      assert.equal(await el('gap-error').isVisible(),true);
      await page.getByText('書き出し・使い方',{exact:true}).click();
      assert.equal(await el('derived-download').isDisabled(),true);
      await el('gap').fill('2');await el('median').selectOption('3');
      const download = async id => {
        const pending=page.waitForEvent('download');await el(id).click();
        const data=await pending;return fs.readFile(await data.path());
      };
      assert.deepEqual(await download('raw-download'),Buffer.from(fixture));
      const exported=(await download('derived-download')).toString();
      assert.match(exported,/data_row,time,raw_numeric,median_3,segment,status,gap_before/);
      assert.match(exported,/3,2,,,,missing_value/);
      assert.match(exported,/6,8,1,,3,ok,time_gap/);
      assert.equal(exported.trim().split('\r\n').length,8);
      await el('value').selectOption('2');assert.match(await get('chart-summary'),/^7点/);
      await el('next').focus();await page.keyboard.press('Enter');
      assert.match(await get('selected'),/記録 2 .*生値 8/);

      await el('file').setInputFiles(named('malformed.csv','time,v\r\n1,2,3'));
      await page.waitForSelector('#problem:visible');
      assert.match(await get('problem'),/表示は変更していません/);
      assert.match(await get('source'),/^record.csv/);
      await el('file').setInputFiles(named('unsafe-filename.csv','"<img src=https://example.invalid/test>",v\n0,1\n1,2'));
      await page.waitForFunction(()=>document.getElementById('source').textContent.startsWith('unsafe-filename.csv'));
      assert.equal(await page.locator('img').count(),0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);

      const cp932=Buffer.from([0x8e,0x9e,0x8d,0x8f,44,0x92,0x6c,13,10,48,44,49,13,10]);
      await el('file').setInputFiles(named('legacy.csv',cp932));
      await page.waitForSelector('#problem:visible');
      assert.match(await get('problem'),/文字コード/);
      await page.getByText('文字コード',{exact:true}).click();
      await el('encoding').selectOption('shift_jis');
      await el('file').setInputFiles(named('legacy.csv',cp932));
      await page.waitForFunction(()=>document.getElementById('source').textContent.startsWith('legacy.csv'));
      assert.equal(await el('time').inputValue(),'0');

      await el('encoding').selectOption('utf-8');
      await el('file').setInputFiles(named('dated.csv','timestamp,signal\n2026-01-01T09:00:01.003+09:00,1\n2026-01-01T09:00:13.006+09:00,2'));
      await page.waitForFunction(()=>document.getElementById('source').textContent.startsWith('dated.csv'));
      assert.equal(await el('time-mode').inputValue(),'iso');assert.match(await get('selected'),/2026-01-01T00:00:01.003Z/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      await el('demo').click();
      assert.match(await get('source'),/合成サンプル/);
      assert.deepEqual(errors,[]);
      assert.deepEqual(requestUrls.filter(url=>!url.startsWith(base+'/')),[]);
      if (process.env.SIGNAL_QA_SCREENSHOT && width===390) {
        await page.evaluate(()=>document.querySelectorAll('details').forEach(detail=>{detail.open=false;}));
        await page.mouse.move(380,20);
        await page.screenshot({path:process.env.SIGNAL_QA_SCREENSHOT,fullPage:true});
      }
      console.log(width+'px: plot, actual line breaks, original/derived downloads, keyboard, encoding, no HTTP outside origin, and layout pass');
      await c.close();
    }
  } finally {await browser.close();srv.close();}
}
run().catch(e=>{console.error(e);srv.close();process.exitCode=1;});
