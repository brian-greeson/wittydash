const $=id=>document.getElementById(id); let hours=3,latest=null,offset=0,failure=null,loading=false,loaded=false;
const compass=d=>d==null?'—':['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'][Math.round(d/22.5)%16];
const fmt=v=>v==null?'—':Number(v).toFixed(1);
const clock=t=>new Date(t).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit'});
const chart=new Chart($('wind'),{type:'line',data:{datasets:[{label:'Wind speed',data:[],borderColor:'#52e0d0',backgroundColor:'#52e0d020',fill:true},{label:'Gust',data:[],borderColor:'#ffc47f',backgroundColor:'#ffc47f',fill:false}]},options:{responsive:true,maintainAspectRatio:false,animation:false,interaction:{mode:'nearest',axis:'x',intersect:false},elements:{point:{radius:1,hoverRadius:6},line:{borderWidth:2,tension:0}},plugins:{legend:{labels:{color:'#c1d3e4',usePointStyle:true}},tooltip:{callbacks:{title:items=>clock(items[0].parsed.x)+(items[0].raw.samples!=null?" · 5-minute interval":""),label:item=>`${item.dataset.label}: ${fmt(item.parsed.y)} mph`,afterBody:items=>{const d=items[0].raw.direction;return items[0].raw.samples!=null?`${items[0].raw.samples} readings`:d==null?'':`Direction: ${compass(d)} (${d}°)`}}}},scales:{x:{type:'linear',ticks:{color:'#9db4ca',maxTicksLimit:7,callback:v=>hours===168?new Date(v).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric'}):new Date(v).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})},grid:{color:'#24394b'}},y:{beginAtZero:true,ticks:{color:'#9db4ca'},grid:{color:'#24394b'},title:{display:true,text:'mph',color:'#9db4ca'}}}}});
function setStatus(message, state) {
  $('status').textContent = message;
  $('status').dataset.state = state;
}
function age(){if(!latest){setStatus(failure ?? (loaded?'No readings yet':'Connecting…'), failure?'error':'waiting');return}const s=Math.max(0,Math.floor((Date.now()+offset-Date.parse(latest.received_at))/1000));const elapsed=s<60?`${s}s`:s<3600?`${Math.floor(s/60)}m ${s%60}s`:`${Math.floor(s/3600)}h ${Math.floor(s%3600/60)}m`;$('updated').textContent=`Last reading ${clock(latest.received_at)} · ${elapsed} ago`;if (failure) setStatus(failure, 'error');
else if (s >= 5 * 60) setStatus('Station stale', 'stale');
else setStatus('Receiving data', 'live');}
async function refresh(){if(loading)return;loading=true;const range=hours;try{const r=await fetch(`/api/wind?hours=${range}`,{cache:'no-store',signal:AbortSignal.timeout(4500)});if (!r.ok) throw new Error();
const data = await r.json();
if (range !== hours) return;
if (data.storageAvailable === false) {
  failure = 'Wind data unavailable';
  if (!latest) $('empty').textContent = 'Readings will appear when storage is available.';
  return;
}
offset=Date.parse(data.serverTime)-Date.now();latest=data.latest;failure=null;loaded=true;$('speed').textContent=fmt(latest?.speed);$('gust').textContent=fmt(latest?.gust);$('direction').textContent=latest?.direction==null?'—':`${compass(latest.direction)} ${latest.direction}°`;chart.data.datasets.forEach((ds,i)=>{ds.data=data.rows.map(row=>({x:Date.parse(row.received_at),y:i?row.gust:row.speed,direction:row.direction,samples:row.samples}));});chart.data.datasets[0].label=data.bucketMinutes?'Average wind speed':'Wind speed';chart.data.datasets[1].label=data.bucketMinutes?'Peak gust':'Gust';const rangeStart = Date.parse(data.serverTime) - range * 3600000;
const bucketMs = data.bucketMinutes * 60000;
chart.options.spanGaps = bucketMs || 2 * 60000;
chart.options.scales.x.min = bucketMs ? Math.floor(rangeStart / bucketMs) * bucketMs : rangeStart;chart.options.scales.x.max=Date.parse(data.serverTime);chart.update('none');$('empty').textContent=data.rows.length?(data.bucketMinutes?'5-minute averages and peak gusts. Hover or tap to inspect an interval.':'Hover or tap the graph to inspect individual readings.'):'No readings in this time range.';}catch{failure='Connection lost';}finally{loading=false;age();if(range!==hours)refresh();}}
$('ranges').addEventListener('click',e=>{if(!e.target.dataset.hours)return;hours=Number(e.target.dataset.hours);document.querySelectorAll('#ranges button').forEach(b => {
  b.classList.toggle('active', b === e.target);
  b.setAttribute('aria-pressed', String(b === e.target));
});refresh()});setInterval(age,1000);setInterval(refresh,5000);refresh();
