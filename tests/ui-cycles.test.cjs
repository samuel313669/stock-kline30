const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, allTimeframesFixture, stocks, dates, savedPreferences } = require('./ui-fixture.cjs');

function cycleFixture(req) {
  if (req.route === '/api/stock-comparison/query') return jsonResponse({ series: req.body.codes.map(key => ({ key, segments: [req.body.timeline.map((_, i) => [i, i])], count: req.body.timeline.length, missing: 0, lastAt: req.body.timeline.at(-1), lastPct: req.body.timeline.length - 1, sampled: false, meta: {} })), issues: [] });
  if (!/^\/api\/stocks\/\d{6}$/.test(req.route) || !req.url.includes('period=cycle')) return allTimeframesFixture(req);
  const params = new URL(req.url, 'http://localhost').searchParams, stock = stocks.find(row => row.key === req.route.split('/').at(-1));
  const at = index => dates[0] + ' ' + ['10:00','10:30','11:00','11:30'][index];
  const baseBars = [10,11,12,11].map((c,i) => [dates[0], at(i).slice(11),c,c+1,c-1,c,100,1000]);
  const intervals = [[0,0,1],[1,2,3],[3,3,null]], cycles={};
  const bars = intervals.map(([start,end,confirmation],i)=> {
    const group=baseBars.slice(start,end+1);
    cycles[at(end)]={start:at(start),labelStart:at(start),end:at(end),sourceCount:group.length,observedCount:group.length,missingCount:0,direction:i===0?null:i===1?1:-1,confirmedAt:confirmation===null?null:at(confirmation),forming:confirmation===null};
    return [dates[0],at(end).slice(11),group[0][2],Math.max(...group.map(row=>row[3])),Math.min(...group.map(row=>row[4])),group.at(-1)[5],group.length*100,group.length*1000];
  });
  return jsonResponse({...stock,bars,baseBars,cycles,cycleContext:{reference:params.get('reference')||stock.key,basePeriod:params.get('basePeriod'),basis:params.get('basis'),adjust:'none',signature:'same-day-cycles'},meta:{period:'cycle',basePeriod:params.get('basePeriod')}});
}

const saved = () => ({'kline30.page-preferences.v1': JSON.stringify({version:1,stock:'000001',period:'cycle',cycleBasePeriod:'30',cycleBasis:'close',adjustment:'none',windows:{cycle:3}})});

test('comparison basis changes retain the view and reload selected information instead of using unrelated cached segments', async t => {
 const fixture=req=>{
  const response=cycleFixture(req);
  if(!/^\/api\/stocks\/\d{6}$/.test(req.route) || !req.url.includes('period=cycle'))return response;
  return response.json().then(data=>{
   const offset=(data.key==='000002' && data.cycleContext.reference==='000001'?100:0)+(data.cycleContext.basis==='low'?200:0);
   for(const key of ['bars','baseBars'])data[key]=data[key].map(row=>row.map((value,i)=>i>=2 && i<=5?value+offset:value));
   return jsonResponse(data);
  });
 };
 const ui=setup(t,fixture,null,saved()),{$,window}=ui;
 window.HTMLCanvasElement.prototype.getContext=()=>new Proxy({}, {get:()=>()=>{}});
 await waitFor(()=>$('.chart-svg') && $('#app').getAttribute('aria-busy')==='false');
 $('.stock-nav[data-key="000002"]').click();
 await waitFor(()=>$('.stock-view').stockData.key==='000002' && $('#app').getAttribute('aria-busy')==='false');
 $('.stock-nav[data-key="000001"]').click();
 await waitFor(()=>$('.stock-view').stockData.key==='000001' && $('#app').getAttribute('aria-busy')==='false');
 $('[data-view="comparison"]').click();await waitFor(()=>$('#stock-comparison').dataset.drawn==='2');
 $('.stock-nav[data-key="000002"]').click();
 await waitFor(()=>$('[data-comparison-price]').textContent==='111.00');
 assert.ok(ui.requests.some(req=>req.route==='/api/stocks/000002' && new URL(req.url,'http://localhost').searchParams.get('reference')==='000001'));
 $('[data-cycle-basis]').value='low';$('[data-cycle-basis]').dispatchEvent(new window.Event('change',{bubbles:true}));
 await waitFor(()=>$('[data-comparison-price]').textContent==='311.00' && $('#app').getAttribute('aria-busy')==='false');
 assert.equal($('[data-view="comparison"]').getAttribute('aria-pressed'),'true');
 assert.equal($('#app').hidden,true);
 assert.equal($('.stock-view').stockData.key,'000001');
 assert.equal($('.stock-view').stockData.cycleContext.basis,'low');
 assert.deepEqual(ui.errors,[]);
});

test('neighbor low, high and open choices reach the API and restore basis-specific windows and schemes', async t => {
 const ui=setup(t,cycleFixture,null,saved()),{$,window}=ui;
 await waitFor(()=>$('.chart-svg') && $('#app').getAttribute('aria-busy')==='false');
 for(const basis of ['low','high','open']) {
  $('[data-cycle-basis]').value=basis;$('[data-cycle-basis]').dispatchEvent(new window.Event('change',{bubbles:true}));
  await waitFor(()=>$('.stock-view').stockData.cycleContext.basis===basis && $('#app').getAttribute('aria-busy')==='false');
  assert.ok(ui.requests.some(req=>req.route==='/api/stocks/000001' && new URL(req.url,'http://localhost').searchParams.get('basis')===basis));
  $('.stock-view').setDateWindow(1,1);
  const reopened=setup(t,cycleFixture,null,savedPreferences(ui));
  await waitFor(()=>reopened.$('.stock-view')?.getDateWindow().start===dates[0]+' 11:00');
  assert.equal(reopened.$('[data-cycle-basis]').value,basis);
  assert.deepEqual(reopened.errors,[]);
 }
 $('.scheme-name').value='相邻开盘';$('.scheme-save').click();
 const record=JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
 assert.equal(record.settings.chart.cycleBasis,'open');
 $('[data-cycle-toggle]').click();
 await waitFor(()=>$('.stock-view').stockData.meta.period==='30' && $('#app').getAttribute('aria-busy')==='false');
 $('.scheme-restore').click();
 await waitFor(()=>$('.scheme-status').textContent.includes('方案已恢复'));
 assert.equal($('[data-cycle-basis]').value,'open');
 assert.equal($('.stock-view').stockData.cycleContext.basis,'open');
 assert.deepEqual(ui.errors,[]);
});

test('same-day segments remain separate candles, cursor steps and window positions; basis and timestamps restore', async t => {
 const ui=setup(t,cycleFixture,null,saved()),{$,window}=ui;
 await waitFor(()=>$('.chart-svg') && $('#app').getAttribute('aria-busy')==='false');
 assert.equal($('.stock-view').getDateWindow().total,3);
 assert.equal($('.stock-view').getComparisonContext().timeline.length,3);
 assert.equal($('.cycle-controls').parentElement,$('.stock-view .range-toolbar'));
 assert.equal($('.cycle-controls').previousElementSibling,$('.stock-view .chart-period-options'));
 assert.deepEqual([...window.document.querySelectorAll('[data-cycle-candle-count-index]')].map(node=>node.textContent),['1','2','1']);
 const count=$('[data-cycle-candle-count-index="1"]'),body=$('[data-candle-body-index="1"]');
 assert.equal(Number(count.getAttribute('x')),Number(body.getAttribute('x'))+Number(body.getAttribute('width'))/2);
 assert.equal(count.getAttribute('pointer-events'),'none');
 $('.stock-view').focusBar(1);
 assert.match($('[data-cycle-reading]').textContent,/2根30分钟/);
 $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
 await waitFor(()=>$('[data-cursor-date]')?.dataset.cursorTime==='11:30');
 assert.match($('[data-cycle-reading]').textContent,/形成中/);
 const basis=$('[data-cycle-basis]');basis.value='body';basis.dispatchEvent(new window.Event('change',{bubbles:true}));
 await waitFor(()=>$('.stock-view').stockData.cycleContext.basis==='body');
 $('.stock-view').setDateWindow(1,1);
 await waitFor(()=>$('.stock-view').getDateWindow().start===dates[0]+' 11:00');
 const reopened=setup(t,cycleFixture,null,savedPreferences(ui));
 await waitFor(()=>reopened.$('.stock-view')?.getDateWindow().start===dates[0]+' 11:00');
 assert.equal(reopened.$('[data-cycle-basis]').value,'body');
 assert.deepEqual([...ui.errors,...reopened.errors],[]);
});

test('comparison keeps the reference intervals when highlighting another stock and uses cycle context in all requests', async t => {
 const ui=setup(t,cycleFixture,null,saved()),{$,window}=ui;
 window.HTMLCanvasElement.prototype.getContext=()=>new Proxy({}, {get:()=>()=>{}});
 await waitFor(()=>$('.chart-svg'));
 $('[data-view="comparison"]').click();
 await waitFor(()=>$('#stock-comparison').dataset.drawn==='2');
 assert.equal($('.cycle-controls').parentElement,$('.comparison-range-toolbar'));
 assert.equal($('.cycle-controls').previousElementSibling,$('.comparison-period-options'));
 $('.stock-nav[data-key="000002"]').click();
 await waitFor(()=>ui.requests.some(req=>req.route==='/api/stocks/000002' && req.url.includes('cycleSignature')));
 assert.equal($('.stock-view').stockData.key,'000001');
 const queries=ui.requests.filter(req=>req.route==='/api/stock-comparison/query');
 assert.ok(queries.every(req=>req.body.cycleContext.reference==='000001'));
 assert.equal(new URL(ui.requests.find(req=>req.route==='/api/stocks/000002' && req.url.includes('cycleSignature')).url,'http://localhost').searchParams.get('reference'),'000001');
 assert.deepEqual(ui.errors,[]);
});

test('weekly cycle backtest date controls include confirmation after the last observed stock price', async t => {
 const fixture = req => {
  if (!/^\/api\/stocks\/\d{6}$/.test(req.route) || !req.url.includes('period=cycle')) return allTimeframesFixture(req);
  const days=['2026-01-09','2026-01-16','2026-01-19'],closes=[100,110,105],cycles={};
  const bars=days.map((day,i)=>[day,'15:00',closes[i]-1,closes[i]+2,closes[i]-2,closes[i],100,1000]);
  days.forEach((day,i)=>{cycles[day+' 15:00']={start:day+' 15:00',end:day+' 15:00',sourceCount:1,observedCount:1,missingCount:0,
   direction:i===0?null:i===1?1:-1,confirmationIndex:i===2?null:i+1,confirmedAt:i===0?'2026-01-16 15:00':i===1?'2026-01-23 15:00':null,forming:i===2};});
  return jsonResponse({...stocks[0],bars,baseBars:bars,cycles,cycleContext:{reference:stocks[0].key,basePeriod:'week',basis:'close',adjust:'none',signature:'weekly-confirmation'},meta:{period:'cycle',basePeriod:'week'}});
 };
 const preferences={'kline30.page-preferences.v1':JSON.stringify({version:1,stock:'000001',period:'cycle',cycleBasePeriod:'week',cycleBasis:'close',adjustment:'none'})};
 const ui=setup(t,fixture,null,preferences),{$}=ui;
 await waitFor(()=>$('.chart-svg') && $('#app').getAttribute('aria-busy')==='false');
 assert.equal($('.trading-end').value,'2026-01-23');
 assert.equal($('.trading-end').max,'2026-01-23');
 assert.match($('.trading-coverage').textContent,/2026-01-09—2026-01-23/);
 assert.deepEqual(ui.errors,[]);
});

test('rise/fall is an independent switch that stays enabled across all eight base periods and comparison', async t => {
 const ui=setup(t,req=>req.route==='/api/stock-comparison/query'?cycleFixture(req):allTimeframesFixture(req)),{$,window}=ui;
 window.HTMLCanvasElement.prototype.getContext=()=>new Proxy({}, {get:()=>()=>{}});
 await waitFor(()=>$('.chart-svg') && $('#app').getAttribute('aria-busy')==='false');
 assert.equal($('.chart-period-button[aria-pressed="true"]').dataset.period,'30');
 assert.equal($('[data-cycle-toggle]').getAttribute('role'),'switch');
 assert.equal($('[data-cycle-toggle]').getAttribute('aria-checked'),'false');
 assert.equal($('[data-cycle-candle-count-index]'),null);
 assert.equal($('[data-cycle-basis]').closest('[data-cycle-options]').hidden,true);
 assert.equal($('[data-cycle-base]'),null);
 $('[data-cycle-toggle]').click();
 await waitFor(()=>$('.stock-view').stockData.cycleContext?.basePeriod==='30' && $('#app').getAttribute('aria-busy')==='false');
 for(const period of ['5','15','30','60','120','day','week','month']) {
  $(`.chart-period-button[data-period="${period}"]`).click();
  await waitFor(()=>$('.stock-view').stockData.cycleContext?.basePeriod===period && $('#app').getAttribute('aria-busy')==='false');
  assert.equal($('[data-cycle-toggle]').getAttribute('aria-checked'),'true');
  assert.equal($('.chart-period-button[aria-pressed="true"]').dataset.period,period);
  assert.equal($('[data-cycle-toggle]').closest('.cycle-controls').inert,false);
 }
 $('[data-view="comparison"]').click();
 await waitFor(()=>$('#stock-comparison').dataset.drawn==='2');
 assert.ok($('#stock-comparison .cycle-controls [data-cycle-toggle]'));
 $('[data-comparison-period="day"]').click();
 await waitFor(()=>$('.stock-view').stockData.cycleContext?.basePeriod==='day' && $('#app').getAttribute('aria-busy')==='false');
 assert.equal($('[data-comparison-period="day"]').getAttribute('aria-pressed'),'true');
 assert.equal($('[data-cycle-toggle]').getAttribute('aria-checked'),'true');
 await waitFor(()=>ui.requests.some(req=>req.route==='/api/stock-comparison/query' && req.body.period==='cycle' && req.body.cycleContext.basePeriod==='day'));
 $('[data-cycle-toggle]').click();
 await waitFor(()=>$('.stock-view').stockData.meta.period==='day' && $('#app').getAttribute('aria-busy')==='false');
 assert.equal($('[data-comparison-period="day"]').getAttribute('aria-pressed'),'true');
 assert.equal($('[data-cycle-toggle]').getAttribute('aria-checked'),'false');
 assert.ok(ui.requests.some(req=>req.route==='/api/stock-comparison/query' && req.body.period==='cycle' && req.body.cycleContext.basePeriod==='day'));
 assert.deepEqual(ui.errors,[]);
});

test('candle counts use the actual contained base bars when reference interval coverage is incomplete', async t => {
 const fixture=req=>{
  const response=cycleFixture(req);
  if(!response || !req.url.includes('period=cycle'))return response;
  return response.json().then(value=>{
   const interval=Object.values(value.cycles)[1];
   interval.sourceCount=3;interval.observedCount=2;interval.missingCount=1;
   return jsonResponse(value);
  });
 };
 const ui=setup(t,fixture,null,saved()),{$}=ui;
 await waitFor(()=>$('.chart-svg') && $('#app').getAttribute('aria-busy')==='false');
 assert.equal($('[data-cycle-candle-count-index="1"]').textContent,'2');
 assert.equal($('[data-cycle-candle-count-index="1"]').getAttribute('aria-label'),'包含2根原始K线');
 $('.stock-view').focusBar(1);
 assert.match($('[data-cycle-reading]').textContent,/实际覆盖 2\/3/);
 $('[data-cycle-toggle]').click();
 await waitFor(()=>$('.stock-view').stockData.meta.period==='30' && $('#app').getAttribute('aria-busy')==='false');
 assert.equal($('[data-cycle-candle-count-index]'),null);
 assert.deepEqual(ui.errors,[]);
});

test('failed combined periods restore the previous switch and retry the requested base without corrupting cached charts', async t => {
 let fail=true;
 const fixture=req=>{
  if(req.route==='/api/stocks/000001' && req.url.includes('period=cycle') && new URL(req.url,'http://localhost').searchParams.get('basePeriod')==='day' && fail)
   return new Response(JSON.stringify({error:'测试行情暂时不可用'}),{status:500});
  return allTimeframesFixture(req);
 };
 const ui=setup(t,fixture,null,saved()),{$}=ui;
 await waitFor(()=>$('.chart-svg') && $('#app').getAttribute('aria-busy')==='false');
 const retained=$('.stock-view');
 $('.chart-period-button[data-period="day"]').click();
 await waitFor(()=>$('.stock-load-toast').dataset.state==='error' && $('#app').getAttribute('aria-busy')==='false');
 assert.equal($('.stock-view'),retained);
 assert.equal($('.chart-period-button[aria-pressed="true"]').dataset.period,'30');
 assert.equal($('[data-cycle-toggle]').getAttribute('aria-checked'),'true');
 fail=false;$('.stock-load-toast .retry-stock').click();
 await waitFor(()=>$('.stock-view').stockData.cycleContext?.basePeriod==='day' && $('#app').getAttribute('aria-busy')==='false');
 const completed=$('.stock-view');
 $('[data-cycle-toggle]').click();
 await waitFor(()=>$('.stock-view').stockData.meta.period==='day' && $('#app').getAttribute('aria-busy')==='false');
 $('[data-cycle-toggle]').click();
 await waitFor(()=>$('.stock-view').stockData.cycleContext?.basePeriod==='day' && $('#app').getAttribute('aria-busy')==='false');
 assert.equal($('.stock-view'),completed);
 assert.equal($('.chart-period-button[aria-pressed="true"]').dataset.period,'day');
 assert.deepEqual(ui.errors,[]);
});

test('late combined-period responses cannot replace the latest selected base period', async t => {
 const pending=[];let delay=false;
 const fixture=req=>req.route==='/api/stocks/000001' && req.url.includes('period=cycle') && delay
  ?new Promise(resolve=>pending.push({req,resolve})):allTimeframesFixture(req);
 const ui=setup(t,fixture,null,saved()),{$}=ui;
 await waitFor(()=>$('.chart-svg') && $('#app').getAttribute('aria-busy')==='false');
 delay=true;$('.chart-period-button[data-period="5"]').click();
 await waitFor(()=>pending.length===1);
 $('.chart-period-button[data-period="15"]').click();
 await waitFor(()=>pending.length===2);
 assert.equal(pending[0].req.signal.aborted,true);
 pending[1].resolve(allTimeframesFixture(pending[1].req));
 await waitFor(()=>$('.stock-view').stockData.cycleContext?.basePeriod==='15' && $('#app').getAttribute('aria-busy')==='false');
 pending[0].resolve(allTimeframesFixture(pending[0].req));
 await new Promise(resolve=>setTimeout(resolve,30));
 assert.equal($('.stock-view').stockData.cycleContext.basePeriod,'15');
 assert.equal($('.chart-period-button[aria-pressed="true"]').dataset.period,'15');
 assert.equal($('[data-cycle-toggle]').getAttribute('aria-checked'),'true');
 assert.deepEqual(ui.errors,[]);
});

test('switch state and base period persist independently in browser preferences and current or legacy schemes', async t => {
 const ui=setup(t,allTimeframesFixture),{$,window}=ui;
 await waitFor(()=>$('.chart-svg') && $('#app').getAttribute('aria-busy')==='false');
 $('[data-cycle-toggle]').click();
 await waitFor(()=>$('.stock-view').stockData.cycleContext?.basePeriod==='30' && $('#app').getAttribute('aria-busy')==='false');
 $('[data-cycle-basis]').value='body';$('[data-cycle-basis]').dispatchEvent(new window.Event('change',{bubbles:true}));
 await waitFor(()=>$('.stock-view').stockData.cycleContext?.basis==='body' && $('#app').getAttribute('aria-busy')==='false');
 $('.scheme-name').value='周期与涨跌段';$('.scheme-save').click();
 const record=JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
 assert.equal(record.settings.chart.period,'30');assert.equal(record.settings.chart.cycleEnabled,true);
 const prefs=savedPreferences(ui),stored=JSON.parse(prefs['kline30.page-preferences.v1']);
 assert.equal(stored.period,'30');assert.equal(stored.cycleEnabled,true);
 const reopened=setup(t,allTimeframesFixture,null,prefs);
 await waitFor(()=>reopened.$('.stock-view')?.stockData.cycleContext?.basis==='body');
 assert.equal(reopened.$('.chart-period-button[aria-pressed="true"]').dataset.period,'30');
 assert.equal(reopened.$('[data-cycle-toggle]').getAttribute('aria-checked'),'true');
 $('[data-cycle-toggle]').click();
 await waitFor(()=>$('.stock-view').stockData.meta.period==='30' && $('#app').getAttribute('aria-busy')==='false');
 $('.chart-period-button[data-period="day"]').click();
 await waitFor(()=>$('.stock-view').stockData.meta.period==='day' && $('#app').getAttribute('aria-busy')==='false');
 $('.scheme-restore').click();
 await waitFor(()=>$('.scheme-status').textContent.includes('方案已恢复'));
 assert.equal($('.stock-view').stockData.cycleContext.basePeriod,'30');
 assert.equal($('[data-cycle-toggle]').getAttribute('aria-checked'),'true');
 record.settings.chart.period='cycle';delete record.settings.chart.cycleEnabled;
 const legacy=setup(t,allTimeframesFixture,null,{'kline30.research-schemes.v1':JSON.stringify([record])});
 await waitFor(()=>legacy.$('.chart-svg'));
 legacy.$('.scheme-list').value=record.id;legacy.$('.scheme-list').dispatchEvent(new legacy.window.Event('change',{bubbles:true}));legacy.$('.scheme-restore').click();
 await waitFor(()=>legacy.$('.scheme-status').textContent.includes('方案已恢复'));
 assert.equal(legacy.$('.stock-view').stockData.cycleContext.basePeriod,'30');
 assert.equal(legacy.$('[data-cycle-toggle]').getAttribute('aria-checked'),'true');
 assert.deepEqual([...ui.errors,...reopened.errors,...legacy.errors],[]);
});
